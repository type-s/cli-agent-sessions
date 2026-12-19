import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { t } from './i18n';
import { AgentOptions, SessionInfo } from './types';
import {
  atomicWriteFile,
  encodeClaudeProjectDir,
  normalizePathKey,
  parseJsonLine,
  pathExists,
  statSafe,
} from './util';

/** Export archive format identifier; bump the version whenever the layout changes */
export const ARCHIVE_FORMAT = 'cli-agent-sessions/project-export';
export const ARCHIVE_VERSION = 1;

const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
const MAX_DIRECTORY_DEPTH = 8;

export type TransferMode = 'move' | 'copy';
export type ImportConflictStrategy = 'newId' | 'skip';

export interface SessionTransferResult {
  mode: TransferMode;
  sessionId: string;
  targetProject: string;
  filePath: string;
  files: number;
  rewrittenEvents: number;
  historyEntries: number;
  /** Whether the source files were removed successfully in move mode */
  sourceRemoved: boolean;
  /** Non-fatal warning, such as a failed history index write */
  warning?: string;
}

export interface ArchiveManifestSession {
  id: string;
  title: string;
  lastActive?: number;
  subagents?: number;
}

export interface ProjectArchiveManifest {
  format: typeof ARCHIVE_FORMAT;
  version: number;
  agent: 'claude';
  sourceProject: string;
  exportedAt: string;
  sessions: ArchiveManifestSession[];
  indexEntries: number;
}

export interface ProjectExportResult {
  file: string;
  sessions: number;
  files: number;
  bytes: number;
}

export interface ProjectImportResult {
  imported: number;
  skipped: number;
  files: number;
  targetProject: string;
  newSessionIds: string[];
  historyEntries: number;
  /** Non-fatal warning, such as a locked history index */
  warning?: string;
}

interface RewriteChanges {
  cwd?: string;
  sessionId?: string;
}

interface TransferSegment {
  sourceId: string;
  targetId: string;
  sourceFile: string;
  sourceSessionDir: string;
  targetFile: string;
  targetSessionDir: string;
  changes: RewriteChanges;
}

interface CollectedFile {
  relative: string;
  absolute: string;
  size: number;
}

interface ArchiveData {
  manifest: ProjectArchiveManifest;
  entries: Map<string, Uint8Array>;
}

function claudeHome(opts: AgentOptions): string {
  return path.join(opts.homeDir, '.claude');
}

function claudeProjectsDir(opts: AgentOptions): string {
  return opts.dataDirOverride || path.join(claudeHome(opts), 'projects');
}

function claudeHistoryFile(opts: AgentOptions): string {
  return path.join(claudeHome(opts), 'history.jsonl');
}

function isSafeSessionId(id: string): boolean {
  return Boolean(id) && id !== '.' && id !== '..' && /^[A-Za-z0-9._-]+$/.test(id);
}

function assertAbsoluteProject(target: string): void {
  if (!target || !path.isAbsolute(target)) {
    throw new Error(t('The target project path must be an absolute path.'));
  }
}

/**
 * A project may already have its own encoded directory (for example, a path with spaces or non-ASCII characters);
 * reuse the directory of an existing session instead of creating a duplicate.
 */
function resolveClaudeProjectDir(
  opts: AgentOptions,
  targetProject: string,
  knownSessions: SessionInfo[] = []
): string {
  const targetKey = normalizePathKey(targetProject, opts.platform);
  for (const session of knownSessions) {
    if (
      session.agent === 'claude' &&
      session.filePath &&
      session.projectPath &&
      normalizePathKey(session.projectPath, opts.platform) === targetKey
    ) {
      return path.dirname(session.filePath);
    }
  }
  return path.join(
    claudeProjectsDir(opts),
    encodeClaudeProjectDir(targetProject, opts.platform)
  );
}

/**
 * Rewrite Claude JSONL line by line: change only top-level cwd and sessionId, and keep unparsable lines.
 */
function rewriteJsonlSession(
  text: string,
  changes: RewriteChanges
): { text: string; changed: number } {
  const endsWithNewline = text.endsWith('\n');
  const lines = text.split(/\r?\n/);
  if (endsWithNewline) lines.pop();
  let changed = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    const entry = parseJsonLine(line);
    if (!entry) continue;
    const before = JSON.stringify(entry);
    if (changes.cwd) {
      if (typeof entry.cwd === 'string') {
        entry.cwd = changes.cwd;
      }
      const attachment = entry.attachment;
      if (
        attachment &&
        typeof attachment === 'object' &&
        attachment.snapshot &&
        typeof attachment.snapshot === 'object' &&
        typeof attachment.snapshot.workingDirectory === 'string'
      ) {
        attachment.snapshot.workingDirectory = changes.cwd;
      }
    }
    if (changes.sessionId && typeof entry.sessionId === 'string') {
      entry.sessionId = changes.sessionId;
    }
    const after = JSON.stringify(entry);
    if (after !== before) {
      lines[index] = after;
      changed += 1;
    }
  }
  return {
    text: lines.join('\n') + (endsWithNewline ? '\n' : ''),
    changed,
  };
}

async function readTextFile(file: string): Promise<string | undefined> {
  try {
    return await fs.promises.readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * In move mode, rewrite the project field in history.jsonl; in copy mode, keep the original entry and append one with the new ID.
 */
async function patchHistory(
  opts: AgentOptions,
  sessionId: string,
  targetProject: string,
  newSessionId?: string
): Promise<number> {
  const file = claudeHistoryFile(opts);
  const text = await readTextFile(file);
  if (text === undefined) return 0;

  const endsWithNewline = text.endsWith('\n');
  const lines = text.split(/\r?\n/);
  if (endsWithNewline) lines.pop();

  const out: string[] = [];
  let touched = 0;
  for (const line of lines) {
    if (!line.trim()) {
      out.push(line);
      continue;
    }
    const entry = parseJsonLine(line);
    if (!entry || entry.sessionId !== sessionId) {
      out.push(line);
      continue;
    }
    if (!newSessionId) {
      entry.project = targetProject;
      out.push(JSON.stringify(entry));
      touched += 1;
      continue;
    }
    out.push(line);
    const copy: Record<string, any> = { ...entry };
    copy.sessionId = newSessionId;
    copy.project = targetProject;
    out.push(JSON.stringify(copy));
    touched += 1;
  }

  if (touched === 0) return 0;
  const next = out.join('\n') + (out.length > 0 ? '\n' : '');
  await atomicWriteFile(file, next);
  return touched;
}

async function collectDirectoryFiles(root: string): Promise<CollectedFile[]> {
  const out: CollectedFile[] = [];
  const walk = async (
    dir: string,
    relative: string,
    depth: number
  ): Promise<void> => {
    if (depth > MAX_DIRECTORY_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(dir, entry.name);
      const relativePath = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absolute, relativePath, depth + 1);
      } else if (entry.isFile()) {
        const stat = await statSafe(absolute);
        if (stat) {
          out.push({
            relative: relativePath,
            absolute,
            size: stat.size,
          });
        }
      }
    }
  };
  await walk(root, '', 0);
  out.sort((a, b) => a.relative.localeCompare(b.relative));
  return out;
}

async function copySessionDirectory(
  sourceDir: string,
  targetDir: string,
  changes: RewriteChanges
): Promise<number> {
  let files = 0;
  const walk = async (
    source: string,
    target: string,
    depth: number
  ): Promise<void> => {
    if (depth > MAX_DIRECTORY_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(source, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const sourcePath = path.join(source, entry.name);
      const targetPath = path.join(target, entry.name);
      if (entry.isDirectory()) {
        await fs.promises.mkdir(targetPath, { recursive: true });
        await walk(sourcePath, targetPath, depth + 1);
      } else if (entry.isFile()) {
        const data = await fs.promises.readFile(sourcePath);
        if (entry.name.toLowerCase().endsWith('.jsonl')) {
          const rewritten = rewriteJsonlSession(data.toString('utf8'), changes);
          await atomicWriteFile(targetPath, rewritten.text);
        } else {
          await fs.promises.writeFile(targetPath, data);
        }
        files += 1;
      }
    }
  };
  await fs.promises.mkdir(targetDir, { recursive: true });
  await walk(sourceDir, targetDir, 0);
  return files;
}

/**
 * Move or copy a Claude Code session to another project directory.
 * The target directory follows Claude's encoding rules; copy mode generates a new session ID.
 */
export async function transferClaudeSession(
  session: SessionInfo,
  opts: AgentOptions,
  targetProject: string,
  mode: TransferMode,
  knownSessions: SessionInfo[] = []
): Promise<SessionTransferResult> {
  if (session.agent !== 'claude') {
    throw new Error(
      t('Moving or copying sessions between projects is supported for Claude Code only.')
    );
  }
  assertAbsoluteProject(targetProject);
  targetProject = path.resolve(targetProject);
  if (!isSafeSessionId(session.id)) {
    throw new Error(
      t('The session ID contains unsupported characters and cannot be transferred.')
    );
  }
  if (!session.filePath || !pathExists(session.filePath)) {
    throw new Error(t('This session has no transcript file to transfer.'));
  }
  if (
    mode === 'move' &&
    session.projectPath &&
    normalizePathKey(targetProject, opts.platform) ===
      normalizePathKey(session.projectPath, opts.platform)
  ) {
    throw new Error(t('The target project folder is the same as the current one.'));
  }

  const sourceFile = session.filePath;
  const sourceDir = path.dirname(sourceFile);
  const targetDir = resolveClaudeProjectDir(opts, targetProject, knownSessions);
  const targetId = mode === 'copy' ? crypto.randomUUID() : session.id;
  const targetFile = path.join(targetDir, `${targetId}.jsonl`);

  // A moved merged session must take its earlier continued segments too; otherwise the old files in the
  // source project would point at a missing target and reappear as separate sessions.
  const segments: TransferSegment[] = [];
  if (mode === 'move') {
    const seenIds = new Set<string>();
    for (const id of session.continuedFrom ?? []) {
      if (id === session.id || !isSafeSessionId(id) || seenIds.has(id)) {
        continue;
      }
      seenIds.add(id);
      const segmentFile = path.join(sourceDir, `${id}.jsonl`);
      if (!pathExists(segmentFile)) continue;
      segments.push({
        sourceId: id,
        targetId: id,
        sourceFile: segmentFile,
        sourceSessionDir: path.join(sourceDir, id),
        targetFile: path.join(targetDir, `${id}.jsonl`),
        targetSessionDir: path.join(targetDir, id),
        changes: { cwd: targetProject },
      });
    }
  }
  segments.push({
    sourceId: session.id,
    targetId,
    sourceFile,
    sourceSessionDir: path.join(sourceDir, session.id),
    targetFile,
    targetSessionDir: path.join(targetDir, targetId),
    changes: {
      cwd: targetProject,
      sessionId: mode === 'copy' ? targetId : undefined,
    },
  });

  for (const segment of segments) {
    if (
      path.resolve(segment.targetFile) === path.resolve(segment.sourceFile)
    ) {
      throw new Error(
        t('The target project folder is the same as the current one.')
      );
    }
    if (pathExists(segment.targetFile)) {
      throw new Error(
        t(
          'A transcript with the same session ID already exists in the target project: {0}',
          segment.targetFile
        )
      );
    }
    if (pathExists(segment.targetSessionDir)) {
      throw new Error(
        t(
          'A session folder with the same ID already exists in the target project: {0}',
          segment.targetSessionDir
        )
      );
    }
  }

  const createdFiles: string[] = [];
  const createdSessionDirs: string[] = [];
  let files = 0;
  let rewrittenEvents = 0;
  try {
    await fs.promises.mkdir(targetDir, { recursive: true });
    for (const segment of segments) {
      const sourceText = await fs.promises.readFile(
        segment.sourceFile,
        'utf8'
      );
      const rewritten = rewriteJsonlSession(sourceText, segment.changes);
      await atomicWriteFile(segment.targetFile, rewritten.text);
      createdFiles.push(segment.targetFile);
      files += 1;
      rewrittenEvents += rewritten.changed;
      if (pathExists(segment.sourceSessionDir)) {
        createdSessionDirs.push(segment.targetSessionDir);
        files += await copySessionDirectory(
          segment.sourceSessionDir,
          segment.targetSessionDir,
          segment.changes
        );
      }
    }

    let sourceRemoved = true;
    if (mode === 'move') {
      for (const segment of segments) {
        try {
          await fs.promises.rm(segment.sourceFile, { force: true });
          if (pathExists(segment.sourceSessionDir)) {
            await fs.promises.rm(segment.sourceSessionDir, {
              recursive: true,
              force: true,
            });
          }
        } catch {
          // The target copies are complete; keep any undeleted source files to avoid data loss
          sourceRemoved = false;
        }
      }
    }

    let historyEntries = 0;
    let warning: string | undefined;
    try {
      if (mode === 'move') {
        for (const segment of segments) {
          historyEntries += await patchHistory(
            opts,
            segment.sourceId,
            targetProject
          );
        }
      } else {
        historyEntries = await patchHistory(
          opts,
          session.id,
          targetProject,
          targetId
        );
      }
    } catch (error) {
      warning = error instanceof Error ? error.message : String(error);
    }

    return {
      mode,
      sessionId: targetId,
      targetProject,
      filePath: targetFile,
      files,
      rewrittenEvents,
      historyEntries,
      sourceRemoved,
      warning,
    };
  } catch (error) {
    for (const file of createdFiles) {
      await fs.promises.rm(file, { force: true }).catch(() => undefined);
    }
    for (const dir of createdSessionDirs) {
      if (pathExists(dir)) {
        await fs.promises
          .rm(dir, { recursive: true, force: true })
          .catch(() => undefined);
      }
    }
    throw error;
  }
}

function archiveTooLarge(): Error {
  return new Error(
    t(
      'The project history is too large to export (maximum {0} MB).',
      Math.round(MAX_ARCHIVE_BYTES / 1024 / 1024)
    )
  );
}

function archiveImportTooLarge(): Error {
  return new Error(
    t(
      'The archive is too large to import (maximum {0} MB).',
      Math.round(MAX_ARCHIVE_BYTES / 1024 / 1024)
    )
  );
}

function archiveExpandsTooMuch(): Error {
  return new Error(
    t(
      'The archive expands to more than {0} MB and cannot be imported safely.',
      Math.round(MAX_ARCHIVE_UNCOMPRESSED_BYTES / 1024 / 1024)
    )
  );
}

function invalidZip(): Error {
  return new Error(t('The archive is not a valid ZIP file.'));
}

/**
 * Read the ZIP central directory and cap the uncompressed size to prevent ZIP bombs from exhausting memory.
 * Only standard ZIP files are supported (no ZIP64 or multi-volume archives; archives produced here stay below 4 GB).
 */
function assertZipSize(buffer: Buffer): void {
  if (buffer.length < 22) throw invalidZip();
  let eocd = -1;
  const minOffset = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw invalidZip();

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (
    totalEntries === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff ||
    centralOffset + centralSize > buffer.length
  ) {
    throw invalidZip();
  }

  let offset = centralOffset;
  let total = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw invalidZip();
    }
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    total += uncompressedSize;
    if (total > MAX_ARCHIVE_UNCOMPRESSED_BYTES) throw archiveExpandsTooMuch();
    offset += 46 + nameLength + extraLength + commentLength;
    if (offset > buffer.length) throw invalidZip();
  }
}

function normalizeEntryName(raw: string): string | undefined {
  const value = (raw || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '');
  const segments = value
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.length === 0 || segments.some((segment) => segment === '..')) {
    return undefined;
  }
  return segments.join('/');
}

function validateManifest(value: unknown): ProjectArchiveManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(t('The archive manifest is invalid.'));
  }
  const raw = value as Record<string, any>;
  if (raw.format !== ARCHIVE_FORMAT) {
    throw new Error(t('This is not a CLI Agent Sessions project archive.'));
  }
  if (Number(raw.version) !== ARCHIVE_VERSION) {
    throw new Error(
      t('Unsupported archive version: {0}', String(raw.version ?? ''))
    );
  }
  if (raw.agent !== 'claude') {
    throw new Error(t('Only Claude Code project archives can be imported.'));
  }
  if (typeof raw.sourceProject !== 'string' || !Array.isArray(raw.sessions)) {
    throw new Error(t('The archive manifest is invalid.'));
  }

  const sessions: ArchiveManifestSession[] = [];
  const seen = new Set<string>();
  for (const item of raw.sessions) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id : '';
    if (!isSafeSessionId(id) || seen.has(id)) continue;
    seen.add(id);
    sessions.push({
      id,
      title: typeof item.title === 'string' ? item.title : id,
      lastActive:
        typeof item.lastActive === 'number' ? item.lastActive : undefined,
      subagents:
        typeof item.subagents === 'number' ? item.subagents : undefined,
    });
  }
  if (sessions.length === 0) {
    throw new Error(t('The archive contains no session records.'));
  }

  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    agent: 'claude',
    sourceProject: raw.sourceProject,
    exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
    sessions,
    indexEntries:
      typeof raw.indexEntries === 'number' ? raw.indexEntries : 0,
  };
}

async function readArchive(file: string): Promise<ArchiveData> {
  const stat = await statSafe(file);
  if (!stat || !stat.isFile()) {
    throw new Error(t('The archive file does not exist: {0}', file));
  }
  if (stat.size > MAX_ARCHIVE_BYTES) throw archiveImportTooLarge();

  const buffer = await fs.promises.readFile(file);
  assertZipSize(buffer);

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(new Uint8Array(buffer));
  } catch {
    throw invalidZip();
  }

  const entries = new Map<string, Uint8Array>();
  for (const [rawName, data] of Object.entries(unzipped)) {
    const name = normalizeEntryName(rawName);
    if (name) entries.set(name, data);
  }

  const manifestData = entries.get('manifest.json');
  if (!manifestData) {
    throw new Error(t('The archive is missing manifest.json.'));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(manifestData).toString('utf8'));
  } catch {
    throw new Error(t('The archive manifest is invalid.'));
  }
  return {
    manifest: validateManifest(parsed),
    entries,
  };
}

/**
 * Export all Claude Code sessions in a project (transcripts, subagent files and history index) as a ZIP.
 */
export async function exportClaudeProject(
  opts: AgentOptions,
  projectPath: string,
  sessions: SessionInfo[],
  destination: string
): Promise<ProjectExportResult> {
  assertAbsoluteProject(projectPath);
  projectPath = path.resolve(projectPath);
  const projectKey = normalizePathKey(projectPath, opts.platform);
  const unique = new Map<string, SessionInfo>();
  for (const session of sessions) {
    if (
      session.agent !== 'claude' ||
      !session.filePath ||
      !isSafeSessionId(session.id)
    ) {
      continue;
    }
    if (
      !session.projectPath ||
      normalizePathKey(session.projectPath, opts.platform) !== projectKey
    ) {
      continue;
    }
    if (!pathExists(session.filePath)) continue;
    if (!unique.has(session.id)) unique.set(session.id, session);
  }
  if (unique.size === 0) {
    throw new Error(
      t('No Claude Code sessions with transcripts can be exported from this project.')
    );
  }

  const selected = [...unique.values()].sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const entries: Record<string, Uint8Array> = {};
  const manifestSessions: ArchiveManifestSession[] = [];
  let totalBytes = 0;
  let fileCount = 0;

  for (const session of selected) {
    const mainStat = await statSafe(session.filePath);
    if (!mainStat || !mainStat.isFile()) continue;
    totalBytes += mainStat.size;
    if (totalBytes > MAX_ARCHIVE_BYTES) throw archiveTooLarge();

    const mainData = await fs.promises.readFile(session.filePath);
    entries[`transcripts/${session.id}.jsonl`] = new Uint8Array(mainData);
    fileCount += 1;

    const sessionDir = path.join(path.dirname(session.filePath), session.id);
    const sessionFiles = pathExists(sessionDir)
      ? await collectDirectoryFiles(sessionDir)
      : [];
    for (const file of sessionFiles) {
      totalBytes += file.size;
      if (totalBytes > MAX_ARCHIVE_BYTES) throw archiveTooLarge();
      const data = await fs.promises.readFile(file.absolute);
      entries[`transcripts/${session.id}/${file.relative}`] = new Uint8Array(
        data
      );
      fileCount += 1;
    }

    manifestSessions.push({
      id: session.id,
      title: session.title,
      lastActive: session.lastActive,
      subagents: sessionFiles.filter(
        (file) =>
          file.relative.endsWith('.jsonl') &&
          file.relative.split('/').includes('subagents')
      ).length,
    });
  }

  if (manifestSessions.length === 0) {
    throw new Error(
      t('No Claude Code sessions with transcripts can be exported from this project.')
    );
  }

  const exportedIds = new Set(manifestSessions.map((session) => session.id));
  const historyLines: string[] = [];
  const historyText = await readTextFile(claudeHistoryFile(opts));
  if (historyText) {
    for (const line of historyText.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const entry = parseJsonLine(line);
      if (
        entry &&
        typeof entry.sessionId === 'string' &&
        exportedIds.has(entry.sessionId)
      ) {
        historyLines.push(line);
      }
    }
  }

  const manifest: ProjectArchiveManifest = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    agent: 'claude',
    sourceProject: path.resolve(projectPath),
    exportedAt: new Date().toISOString(),
    sessions: manifestSessions,
    indexEntries: historyLines.length,
  };
  entries['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
  if (historyLines.length > 0) {
    entries['index/history.jsonl'] = strToU8(
      `${historyLines.join('\n')}\n`
    );
  }

  const zipped = zipSync(entries, { level: 6 });
  if (zipped.byteLength > MAX_ARCHIVE_BYTES) throw archiveTooLarge();
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  await fs.promises.writeFile(destination, zipped);

  return {
    file: destination,
    sessions: manifestSessions.length,
    files: fileCount,
    bytes: zipped.byteLength,
  };
}

/** Read only the manifest to show source information before import */
export async function inspectProjectArchive(
  file: string
): Promise<ProjectArchiveManifest> {
  const archive = await readArchive(file);
  return archive.manifest;
}

/**
 * Import a project archive. Rewrite cwd, sessionId and history project entries to the local target path;
 * on conflicts, generate new IDs or skip existing sessions.
 */
export async function importProjectArchive(
  opts: AgentOptions,
  archivePath: string,
  targetProject: string,
  conflict: ImportConflictStrategy,
  knownSessions: SessionInfo[] = []
): Promise<ProjectImportResult> {
  assertAbsoluteProject(targetProject);
  targetProject = path.resolve(targetProject);
  const archive = await readArchive(archivePath);
  const targetDir = resolveClaudeProjectDir(
    opts,
    targetProject,
    knownSessions
  );

  const existingIds = new Set<string>();
  for (const session of knownSessions) {
    if (session.agent === 'claude') existingIds.add(session.id);
  }
  const historyFile = claudeHistoryFile(opts);
  const historyText = (await readTextFile(historyFile)) ?? '';
  for (const line of historyText.split(/\r?\n/)) {
    const entry = parseJsonLine(line);
    if (entry && typeof entry.sessionId === 'string' && entry.sessionId) {
      existingIds.add(entry.sessionId);
    }
  }

  const declaredIds = new Set(
    archive.manifest.sessions.map((session) => session.id)
  );
  const mainEntries = new Map<string, Uint8Array>();
  const subEntries = new Map<
    string,
    Array<{ relative: string; data: Uint8Array }>
  >();
  for (const [name, data] of archive.entries) {
    if (!name.startsWith('transcripts/')) continue;
    const rest = name.slice('transcripts/'.length);
    if (!rest) continue;
    const slash = rest.indexOf('/');
    if (slash < 0) {
      if (!rest.endsWith('.jsonl')) continue;
      const id = rest.slice(0, -'.jsonl'.length);
      if (!isSafeSessionId(id) || !declaredIds.has(id)) continue;
      mainEntries.set(id, data);
      continue;
    }
    const id = rest.slice(0, slash);
    if (!isSafeSessionId(id) || !declaredIds.has(id)) continue;
    const relative = rest.slice(slash + 1);
    if (!relative || relative.endsWith('/')) continue;
    const list = subEntries.get(id) ?? [];
    list.push({ relative, data });
    subEntries.set(id, list);
  }
  if (mainEntries.size === 0) {
    throw new Error(t('The archive contains no session transcripts.'));
  }
  await fs.promises.mkdir(targetDir, { recursive: true });

  const createdFiles: string[] = [];
  const createdDirs: string[] = [];
  const idMap = new Map<string, string>();
  const newSessionIds: string[] = [];
  let imported = 0;
  let skipped = 0;
  let files = 0;

  try {
    for (const oldId of [...mainEntries.keys()].sort()) {
      const data = mainEntries.get(oldId);
      if (!data) continue;

      const oldFile = path.join(targetDir, `${oldId}.jsonl`);
      const conflictFound = existingIds.has(oldId) || pathExists(oldFile);
      if (conflictFound && conflict === 'skip') {
        skipped += 1;
        continue;
      }

      let newId = conflictFound ? crypto.randomUUID() : oldId;
      while (
        existingIds.has(newId) ||
        pathExists(path.join(targetDir, `${newId}.jsonl`))
      ) {
        newId = crypto.randomUUID();
      }

      const targetFile = path.join(targetDir, `${newId}.jsonl`);
      const rewritten = rewriteJsonlSession(
        Buffer.from(data).toString('utf8'),
        { cwd: targetProject, sessionId: newId }
      );
      await atomicWriteFile(targetFile, rewritten.text);
      createdFiles.push(targetFile);
      files += 1;
      imported += 1;
      existingIds.add(newId);
      idMap.set(oldId, newId);
      if (newId !== oldId) newSessionIds.push(newId);

      const subs = subEntries.get(oldId) ?? [];
      if (subs.length > 0) {
        const sessionDir = path.join(targetDir, newId);
        if (pathExists(sessionDir)) {
          throw new Error(
            t('The target session folder already exists: {0}', sessionDir)
          );
        }
        await fs.promises.mkdir(sessionDir, { recursive: true });
        createdDirs.push(sessionDir);
        const sessionRoot = path.resolve(sessionDir);

        for (const sub of subs) {
          const segments = sub.relative.split('/');
          if (
            segments.length === 0 ||
            segments.some(
              (segment) =>
                !segment || segment === '.' || segment === '..'
            )
          ) {
            continue;
          }
          const target = path.join(sessionDir, ...segments);
          const resolved = path.resolve(target);
          if (!resolved.startsWith(`${sessionRoot}${path.sep}`)) continue;

          await fs.promises.mkdir(path.dirname(target), {
            recursive: true,
          });
          if (sub.relative.toLowerCase().endsWith('.jsonl')) {
            const subRewritten = rewriteJsonlSession(
              Buffer.from(sub.data).toString('utf8'),
              { cwd: targetProject, sessionId: newId }
            );
            await atomicWriteFile(target, subRewritten.text);
          } else {
            await fs.promises.writeFile(target, sub.data);
          }
          createdFiles.push(target);
          files += 1;
        }
      }
    }

    let historyEntries = 0;
    let historyWarning: string | undefined;
    const indexData = archive.entries.get('index/history.jsonl');
    if (indexData) {
      try {
        const appended: string[] = [];
        for (const line of Buffer.from(indexData)
          .toString('utf8')
          .split(/\r?\n/)) {
          if (!line.trim()) continue;
          const entry = parseJsonLine(line);
          if (!entry) continue;
          const oldId =
            typeof entry.sessionId === 'string' ? entry.sessionId : '';
          if (!oldId) continue;
          const mapped = idMap.get(oldId);
          if (!mapped) continue;
          entry.sessionId = mapped;
          entry.project = targetProject;
          appended.push(JSON.stringify(entry));
        }
        if (appended.length > 0) {
          const separator =
            historyText && !historyText.endsWith('\n') ? '\n' : '';
          await atomicWriteFile(
            historyFile,
            `${historyText}${separator}${appended.join('\n')}\n`
          );
          historyEntries = appended.length;
        }
      } catch (error) {
        historyWarning =
          error instanceof Error ? error.message : String(error);
      }
    }

    return {
      imported,
      skipped,
      files,
      targetProject,
      newSessionIds,
      historyEntries,
      warning: historyWarning,
    };
  } catch (error) {
    for (const file of createdFiles.reverse()) {
      await fs.promises.rm(file, { force: true }).catch(() => undefined);
    }
    for (const dir of createdDirs.reverse()) {
      await fs.promises
        .rm(dir, { recursive: true, force: true })
        .catch(() => undefined);
    }
    throw error;
  }
}
