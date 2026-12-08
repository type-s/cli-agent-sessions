import * as fs from 'fs';
import * as path from 'path';
import {
  AgentAdapter,
  AgentOptions,
  AgentStatus,
  ConfigFileInfo,
  SessionInfo,
  TranscriptEvent,
  TranscriptResult,
} from '../core/types';
import { findExecutable } from '../core/executable';
import { t } from '../core/i18n';
import {
  collapseWhitespace,
  expandHome,
  isControlText,
  isMeaningfulPrompt,
  parseJsonLine,
  pathExists,
  readHeadLines,
  readJsonlLines,
  readTailLines,
  shortId,
  statSafe,
  stripAnsi,
  toMillis,
  truncate,
} from '../core/util';

const HEAD_BYTES = 128 * 1024;
const TAIL_BYTES = 96 * 1024;
const TITLE_MAX = 120;
const TOOL_TEXT_MAX = 8000;
const TOOL_INPUT_MAX = 4000;
const MAX_JSON_BYTES = 64 * 1024 * 1024;

interface GeminiSessionHeader {
  sessionId?: string;
  summary?: string;
  startTime?: string;
  lastUpdated?: string;
}

interface GeminiMeta {
  header: GeminiSessionHeader;
  firstUserText: string;
  lastTimestamp?: number;
  userMessages: number;
}

interface GeminiRecord {
  id?: string;
  timestamp?: string;
  type?: string;
  content?: unknown;
  thoughts?: unknown;
  toolCalls?: unknown;
  [key: string]: unknown;
}

function cleanTitle(text: string | undefined): string {
  return truncate(collapseWhitespace(text || ''), TITLE_MAX);
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    if (typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.functionResponse) {
      const output = block.functionResponse.response;
      if (typeof output === 'string') parts.push(output);
      else if (output !== undefined) {
        try {
          parts.push(JSON.stringify(output));
        } catch {
          // ignore
        }
      }
    }
  }
  return parts.join('\n\n');
}

function jsonText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return truncate(value, TOOL_INPUT_MAX);
  try {
    return truncate(JSON.stringify(value, null, 2), TOOL_INPUT_MAX);
  } catch {
    return truncate(String(value), TOOL_INPUT_MAX);
  }
}

function responseText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const block = item as Record<string, any>;
      if (typeof block.text === 'string') parts.push(block.text);
      else if (block.functionResponse) {
        parts.push(responseText(block.functionResponse.response));
      }
    }
    return parts.join('\n');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, any>;
    if (typeof record.output === 'string') return record.output;
    if (typeof record.text === 'string') return record.text;
    if (record.functionResponse) return responseText(record.functionResponse.response);
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function isHumanText(text: string): boolean {
  const value = (text || '').trim();
  return Boolean(value) && !isControlText(value);
}

function convertGeminiRecord(record: GeminiRecord): TranscriptEvent[] {
  const timestamp = toMillis(record.timestamp);
  const type = typeof record.type === 'string' ? record.type : '';
  const out: TranscriptEvent[] = [];

  if (type === 'user') {
    const content = record.content;
    if (Array.isArray(content)) {
      let userText = '';
      for (const item of content) {
        if (!item || typeof item !== 'object') continue;
        const block = item as Record<string, any>;
        if (typeof block.text === 'string') {
          userText += (userText ? '\n\n' : '') + block.text;
        } else if (block.functionResponse) {
          const text = responseText(block.functionResponse.response);
          out.push({
            kind: 'tool-result',
            text: truncate(stripAnsi(text), TOOL_TEXT_MAX),
            timestamp,
            toolName:
              typeof block.functionResponse.name === 'string'
                ? block.functionResponse.name
                : undefined,
          });
        }
      }
      if (isHumanText(userText)) {
        out.push({ kind: 'user', text: stripAnsi(userText).trim(), timestamp });
      }
    } else {
      const text = textFromContent(content);
      if (isHumanText(text)) {
        out.push({ kind: 'user', text: stripAnsi(text).trim(), timestamp });
      }
    }
    return out;
  }

  if (type === 'gemini' || type === 'model') {
    const text = textFromContent(record.content).trim();
    if (text) {
      out.push({ kind: 'assistant', text, timestamp });
    }
    const thoughts = Array.isArray(record.thoughts) ? record.thoughts : [];
    for (const thought of thoughts) {
      const item =
        thought && typeof thought === 'object'
          ? (thought as Record<string, any>)
          : undefined;
      const thoughtText =
        typeof thought === 'string'
          ? thought
          : typeof item?.description === 'string'
            ? item.description
            : typeof item?.text === 'string'
              ? item.text
              : typeof item?.subject === 'string'
                ? item.subject
                : '';
      if (thoughtText.trim()) {
        out.push({ kind: 'thinking', text: thoughtText, timestamp });
      }
    }
    const toolCalls = Array.isArray(record.toolCalls) ? record.toolCalls : [];
    for (const call of toolCalls) {
      if (!call || typeof call !== 'object') continue;
      const block = call as Record<string, any>;
      out.push({
        kind: 'tool',
        toolName:
          typeof block.name === 'string' ? block.name : 'tool',
        text: jsonText(block.args ?? block.arguments ?? block.input),
        timestamp: toMillis(block.timestamp) ?? timestamp,
      });
      const results = Array.isArray(block.result)
        ? block.result
        : block.result !== undefined
          ? [block.result]
          : [];
      for (const result of results) {
        const resultText = responseText(result);
        if (resultText) {
          out.push({
            kind: 'tool-result',
            text: truncate(stripAnsi(resultText), TOOL_TEXT_MAX),
            timestamp,
            toolName:
              typeof block.name === 'string' ? block.name : undefined,
          });
        }
      }
      if (results.length === 0 && block.status === 'error') {
        out.push({
          kind: 'tool-result',
          text: t('Error: {0}', String(block.error ?? '')),
          timestamp,
          toolName:
            typeof block.name === 'string' ? block.name : undefined,
        });
      }
    }
    return out;
  }

  if (type === 'error') {
    const text = textFromContent(record.content);
    return text
      ? [{ kind: 'system', text: t('Error: {0}', text), timestamp }]
      : [];
  }
  return out;
}

class GeminiAdapter implements AgentAdapter {
  readonly id = 'gemini' as const;
  readonly displayName = 'Gemini CLI';
  readonly icon = 'sparkle';

  private rootDir(opts: AgentOptions): string {
    if (opts.dataDirOverride) return opts.dataDirOverride;
    const envRoot = (process.env.GEMINI_CLI_HOME || '').trim();
    if (envRoot) return path.join(expandHome(envRoot, opts.homeDir), '.gemini');
    return path.join(opts.homeDir, '.gemini');
  }

  dataDir(opts: AgentOptions): string {
    return this.rootDir(opts);
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const resolved = findExecutable(opts.binaryPath, opts.platform);
    const dir = this.dataDir(opts);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: dir,
      dataExists: pathExists(dir),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const root = this.rootDir(opts);
    const files: ConfigFileInfo[] = [
      {
        label: 'settings.json',
        description: t('User settings'),
        path: path.join(root, 'settings.json'),
        scope: 'user',
        exists: false,
      },
      {
        label: '.env',
        description: t('User settings'),
        path: path.join(root, '.env'),
        scope: 'user',
        exists: false,
      },
    ];
    if (projectPath) {
      files.push(
        {
          label: '.gemini/settings.json',
          description: t('Project settings'),
          path: path.join(projectPath, '.gemini', 'settings.json'),
          scope: 'project',
          exists: false,
        },
        {
          label: '.gemini/.env',
          description: t('Project local settings'),
          path: path.join(projectPath, '.gemini', '.env'),
          scope: 'project',
          exists: false,
        }
      );
    }
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private async loadProjectMap(
    root: string
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const projectsFile = path.join(root, 'projects.json');
    const stat = await statSafe(projectsFile);
    if (stat && stat.size <= 16 * 1024 * 1024) {
      try {
        const data = JSON.parse(
          (await fs.promises.readFile(projectsFile, 'utf8')).replace(
            /^﻿/,
            ''
          )
        );
        const projects = data?.projects;
        if (projects && typeof projects === 'object') {
          for (const [projectPath, dirName] of Object.entries<any>(projects)) {
            if (typeof dirName === 'string' && dirName) {
              map.set(dirName, projectPath);
            }
          }
        }
      } catch {
        // ignore malformed registry
      }
    }
    return map;
  }

  private async projectPathFor(
    projectDir: string,
    map: Map<string, string>
  ): Promise<string> {
    const direct = map.get(path.basename(projectDir));
    if (direct) return direct;
    const marker = path.join(projectDir, '.project_root');
    try {
      const text = (await fs.promises.readFile(marker, 'utf8'))
        .replace(/^﻿/, '')
        .trim();
      if (text) return text;
    } catch {
      // marker is optional
    }
    return '';
  }

  private async readMeta(
    file: string,
    stat: fs.Stats
  ): Promise<GeminiMeta> {
    const meta: GeminiMeta = { header: {}, firstUserText: '', userMessages: 0 };
    const apply = (record: GeminiRecord, fromHead: boolean): void => {
      if (
        record &&
        typeof record === 'object' &&
        typeof record.sessionId === 'string' &&
        !record.type &&
        !record.$set
      ) {
        meta.header = {
          sessionId: record.sessionId,
          summary:
            typeof record.summary === 'string' ? record.summary : undefined,
          startTime:
            typeof record.startTime === 'string'
              ? record.startTime
              : undefined,
          lastUpdated:
            typeof record.lastUpdated === 'string'
              ? record.lastUpdated
              : undefined,
        };
      }
      const ts = toMillis(record.timestamp);
      if (ts) {
        meta.lastTimestamp =
          meta.lastTimestamp === undefined
            ? ts
            : Math.max(meta.lastTimestamp, ts);
      }
      if (record.type === 'user') {
        const text = textFromContent(record.content);
        if (isHumanText(text)) {
          meta.userMessages += 1;
          if (fromHead && !meta.firstUserText) {
            const clean = collapseWhitespace(text);
            if (isMeaningfulPrompt(clean)) meta.firstUserText = text;
          }
        }
      }
    };

    if (file.endsWith('.json')) {
      if (stat.size > MAX_JSON_BYTES) return meta;
      try {
        const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        const session = data?.session ?? data;
        if (session && typeof session === 'object') {
          if (typeof session.sessionId === 'string') {
            meta.header = {
              sessionId: session.sessionId,
              summary:
                typeof session.summary === 'string'
                  ? session.summary
                  : undefined,
              startTime:
                typeof session.startTime === 'string'
                  ? session.startTime
                  : undefined,
              lastUpdated:
                typeof session.lastUpdated === 'string'
                  ? session.lastUpdated
                  : undefined,
            };
          }
          const messages = Array.isArray(session.messages)
            ? session.messages
            : [];
          for (const message of messages) apply(message, true);
        }
      } catch {
        // ignore
      }
      return meta;
    }

    const head = await readHeadLines(file, HEAD_BYTES);
    const tailBytes = Math.min(
      TAIL_BYTES,
      Math.max(0, stat.size - HEAD_BYTES)
    );
    const tail = tailBytes > 0 ? await readTailLines(file, tailBytes) : [];
    for (const line of head) {
      const record = parseJsonLine(line);
      if (record) apply(record, true);
    }
    for (const line of tail) {
      const record = parseJsonLine(line);
      if (record) apply(record, false);
    }
    const headerTs =
      toMillis(meta.header.lastUpdated) || toMillis(meta.header.startTime);
    if (headerTs) meta.lastTimestamp = Math.max(meta.lastTimestamp ?? 0, headerTs);
    return meta;
  }

  private async collectSessionFiles(
    root: string
  ): Promise<Array<{ file: string; projectDir: string }>> {
    const tmp = path.join(root, 'tmp');
    let dirs: fs.Dirent[];
    try {
      dirs = await fs.promises.readdir(tmp, { withFileTypes: true });
    } catch {
      return [];
    }
    const files: Array<{ file: string; projectDir: string }> = [];
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const projectDir = path.join(tmp, dir.name);
      const chats = path.join(projectDir, 'chats');
      if (!pathExists(chats)) continue;
      const found = await this.walkChats(chats, 4);
      for (const file of found) files.push({ file, projectDir });
    }
    return files;
  }

  private async walkChats(dir: string, depth: number): Promise<string[]> {
    if (depth < 0) return [];
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(await this.walkChats(full, depth - 1)));
      } else if (
        entry.isFile() &&
        (entry.name.endsWith('.json') || entry.name.endsWith('.jsonl'))
      ) {
        out.push(full);
      }
    }
    return out;
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const root = this.rootDir(opts);
    const projectMap = await this.loadProjectMap(root);
    const files = await this.collectSessionFiles(root);
    const byId = new Map<string, SessionInfo>();

    for (const { file, projectDir } of files) {
      const stat = await statSafe(file);
      if (!stat) continue;
      let meta: GeminiMeta;
      try {
        meta = await this.readMeta(file, stat);
      } catch {
        continue;
      }
      const baseName = path.basename(file);
      const fallbackId = baseName
        .replace(/\.jsonl?$/i, '')
        .replace(/^session-/, '');
      // chats/ 下还可能有 checkpoint 等非会话 JSON，只接受有会话头或标准文件名的文件
      const id = meta.header.sessionId || (/^session-/i.test(baseName) ? fallbackId : '');
      if (!id) continue;
      // 同一会话可能同时存在旧 .json 和新 .jsonl，优先新格式
      const existing = byId.get(id);
      if (existing) {
        const existingIsJsonl = existing.filePath.endsWith('.jsonl');
        const nextIsJsonl = file.endsWith('.jsonl');
        if (existingIsJsonl && !nextIsJsonl) continue;
        if (
          existingIsJsonl === nextIsJsonl &&
          existing.lastActive >= Math.max(stat.mtimeMs, meta.lastTimestamp ?? 0)
        ) {
          continue;
        }
      }
      const projectPath = await this.projectPathFor(projectDir, projectMap);
      const title =
        cleanTitle(meta.header.summary) ||
        cleanTitle(meta.firstUserText) ||
        shortId(id);
      byId.set(id, {
        agent: 'gemini',
        id,
        title,
        titleSource: meta.header.summary
          ? 'summary'
          : meta.firstUserText
            ? 'prompt'
            : 'id',
        projectPath,
        filePath: file,
        lastActive: Math.max(stat.mtimeMs, meta.lastTimestamp ?? 0),
        size: stat.size,
        promptCount: meta.userMessages,
      });
    }

    const sessions = [...byId.values()];
    sessions.sort((a, b) => b.lastActive - a.lastActive);
    return sessions;
  }

  private async readRecords(
    file: string
  ): Promise<{ header: GeminiSessionHeader; records: GeminiRecord[] }> {
    const header: GeminiSessionHeader = {};
    let records: GeminiRecord[] = [];
    if (file.endsWith('.json')) {
      const stat = await statSafe(file);
      if (!stat || stat.size > MAX_JSON_BYTES) {
        throw new Error(t('The transcript file could not be found.'));
      }
      const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      const session = data?.session ?? data;
      if (session && typeof session === 'object') {
        if (typeof session.sessionId === 'string') {
          header.sessionId = session.sessionId;
        }
        if (typeof session.summary === 'string') {
          header.summary = session.summary;
        }
        if (typeof session.lastUpdated === 'string') {
          header.lastUpdated = session.lastUpdated;
        }
        records = Array.isArray(session.messages)
          ? (session.messages as GeminiRecord[])
          : [];
      }
      return { header, records };
    }

    const order: string[] = [];
    const byId = new Map<string, GeminiRecord>();
    await readJsonlLines(file, (line) => {
      const record = parseJsonLine(line);
      if (!record) return;
      if (record.$set && typeof record.$set === 'object') {
        const set = record.$set as Record<string, any>;
        if (typeof set.sessionId === 'string') {
          header.sessionId = set.sessionId;
        }
        if (typeof set.summary === 'string') header.summary = set.summary;
        if (typeof set.lastUpdated === 'string') {
          header.lastUpdated = set.lastUpdated;
        }
        if (Array.isArray(set.messages)) {
          records = set.messages as GeminiRecord[];
          byId.clear();
          order.length = 0;
          for (const message of records) {
            if (message && typeof message.id === 'string') {
              byId.set(message.id, message);
              order.push(message.id);
            }
          }
        }
        return;
      }
      if (typeof record.$rewindTo === 'string') {
        const index = order.indexOf(record.$rewindTo);
        if (index >= 0) {
          for (const id of order.splice(index)) byId.delete(id);
          records = order
            .map((id) => byId.get(id))
            .filter((item): item is GeminiRecord => Boolean(item));
        }
        return;
      }
      if (
        typeof record.sessionId === 'string' &&
        !record.type &&
        !record.id
      ) {
        header.sessionId = record.sessionId;
        if (typeof record.summary === 'string') header.summary = record.summary;
        if (typeof record.lastUpdated === 'string') {
          header.lastUpdated = record.lastUpdated;
        }
        return;
      }
      if (!record.type) return;
      const id =
        typeof record.id === 'string'
          ? record.id
          : `${record.type}:${order.length}`;
      if (!byId.has(id)) order.push(id);
      byId.set(id, record);
    });
    records = order
      .map((id) => byId.get(id))
      .filter((item): item is GeminiRecord => Boolean(item));
    return { header, records };
  }

  async readTranscript(
    session: SessionInfo,
    _opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult> {
    if (!session.filePath || !pathExists(session.filePath)) {
      throw new Error(
        t(
          'The transcript file for this session could not be found. It may have been deleted.'
        )
      );
    }
    const { header, records } = await this.readRecords(session.filePath);
    const events: TranscriptEvent[] = [];
    let total = 0;
    for (const record of records) {
      for (const event of convertGeminiRecord(record)) {
        if (!event.text && !event.toolName) continue;
        events.push(event);
        total += 1;
      }
    }
    let truncated = false;
    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
      truncated = true;
    }
    return {
      title:
        cleanTitle(header.summary) ||
        cleanTitle(
          records
            .filter((record) => record.type === 'user')
            .map((record) => textFromContent(record.content))
            .find((text) => isHumanText(text))
        ) ||
        session.title,
      events,
      total,
      truncated,
    };
  }

  async deleteSession(
    session: SessionInfo,
    _opts: AgentOptions
  ): Promise<void> {
    if (session.filePath) {
      await fs.promises.rm(session.filePath, { force: true });
    }
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'gemini').trim() || 'gemini';
    return {
      command,
      args: ['--resume', session.id, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'gemini').trim() || 'gemini';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt);
    return { command, args };
  }

  invalidateCaches(): void {
    // 无内存缓存
  }
}

export const geminiAdapter: AgentAdapter = new GeminiAdapter();
