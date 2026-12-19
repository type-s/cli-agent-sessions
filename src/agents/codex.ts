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
import { FileCache } from '../core/cache';
import { findExecutable } from '../core/executable';
import { t } from '../core/i18n';
import {
  collapseWhitespace,
  expandHome,
  isControlText,
  listFilesRecursive,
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

const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 96 * 1024;
const TITLE_MAX = 120;
const TOOL_TEXT_MAX = 8000;
const TOOL_INPUT_MAX = 4000;
const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const STATE_DB_RE = /^state[_-]?\d*\.sqlite$/i;

interface CodexFileMeta {
  sessionId?: string;
  cwd?: string;
  firstUserText?: string;
  lastTimestamp?: number;
  forkedFromId?: string;
  historyBase?: boolean;
}

interface CodexForkMeta {
  forkedFromId?: string;
  historyBase?: boolean;
}

export interface ForkedSessionEntry {
  session: SessionInfo;
  forkedFromId?: string;
  /** True when the fork references parent history instead of copying it */
  referencedHistory?: boolean;
}

interface CodexThreadRow {
  [column: string]: unknown;
}

function readForkFields(payload: Record<string, any>): CodexForkMeta {
  const forkedFromId =
    typeof payload.forked_from_id === 'string' &&
    payload.forked_from_id.trim()
      ? payload.forked_from_id.trim()
      : undefined;
  const historyBase = Boolean(
    payload.history_base && typeof payload.history_base === 'object'
  );
  return { forkedFromId, historyBase };
}

/**
 * Merge Codex/TRAE sessions whose child rollout points to a parent through `forked_from_id`.
 * Copied-history forks form a linear succession: hide superseded parents and expose the latest session.
 * Referenced-history forks are left separate because their transcript lives in the parent rollout.
 */
export function mergeForkedSessions(entries: ForkedSessionEntry[]): SessionInfo[] {
  const byId = new Map<string, ForkedSessionEntry>();
  for (const entry of entries) {
    if (!byId.has(entry.session.id)) byId.set(entry.session.id, entry);
  }
  const parentOf = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const entry of entries) {
    if (byId.get(entry.session.id) !== entry) continue;
    const parentId = entry.forkedFromId;
    if (!parentId || parentId === entry.session.id) continue;
    if (entry.referencedHistory || !byId.has(parentId)) continue;
    parentOf.set(entry.session.id, parentId);
    const list = children.get(parentId) ?? [];
    list.push(entry.session.id);
    children.set(parentId, list);
  }

  const ancestorsByTerminal = new Map<string, ForkedSessionEntry[]>();
  const hidden = new Set<string>();
  for (const entry of entries) {
    if (byId.get(entry.session.id) !== entry) continue;
    const id = entry.session.id;
    if ((children.get(id)?.length ?? 0) === 1) continue;
    const ancestors: ForkedSessionEntry[] = [];
    const seen = new Set<string>([id]);
    let currentId = id;
    for (;;) {
      const parentId = parentOf.get(currentId);
      if (!parentId || seen.has(parentId)) break;
      if ((children.get(parentId)?.length ?? 0) !== 1) break;
      const parentEntry = byId.get(parentId);
      if (!parentEntry) break;
      seen.add(parentId);
      ancestors.push(parentEntry);
      currentId = parentId;
    }
    if (ancestors.length > 0) {
      ancestors.reverse();
      ancestorsByTerminal.set(id, ancestors);
      for (const ancestor of ancestors) hidden.add(ancestor.session.id);
    }
  }

  const result: SessionInfo[] = [];
  for (const entry of entries) {
    if (byId.get(entry.session.id) !== entry) continue;
    if (hidden.has(entry.session.id)) continue;
    const ancestors = ancestorsByTerminal.get(entry.session.id);
    const session: SessionInfo = { ...entry.session };
    if (ancestors && ancestors.length > 0) {
      session.continuedFrom = ancestors.map((ancestor) => ancestor.session.id);
      session.promptCount += ancestors.reduce(
        (sum, ancestor) => sum + ancestor.session.promptCount,
        0
      );
      session.size += ancestors.reduce(
        (sum, ancestor) => sum + ancestor.session.size,
        0
      );
      session.lastActive = Math.max(
        session.lastActive,
        ...ancestors.map((ancestor) => ancestor.session.lastActive)
      );
      if (!session.projectPath) {
        session.projectPath =
          ancestors.find((ancestor) => ancestor.session.projectPath)?.session
            .projectPath ?? '';
      }
      if (session.titleSource === 'id') {
        const titled = ancestors.find(
          (ancestor) => ancestor.session.titleSource !== 'id'
        );
        if (titled) {
          session.title = titled.session.title;
          session.titleSource = titled.session.titleSource;
        }
      }
    }
    result.push(session);
  }
  return result;
}

function getNodeSqlite(): any | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('node:sqlite');
    if (mod && typeof mod.DatabaseSync === 'function') return mod;
  } catch {
    // node:sqlite is not available in this VS Code runtime
  }
  return undefined;
}

export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    if (block.type === 'input_image' || block.type === 'image') {
      parts.push(t('[Image]'));
    } else if (typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n\n');
}

export function jsonText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return truncate(value, TOOL_INPUT_MAX);
  try {
    return truncate(JSON.stringify(value, null, 2), TOOL_INPUT_MAX);
  } catch {
    return truncate(String(value), TOOL_INPUT_MAX);
  }
}

function commandText(command: unknown): string {
  if (Array.isArray(command)) return command.map(String).join(' ');
  if (typeof command === 'string') return command;
  return jsonText(command);
}

function isUserMessageText(text: string): boolean {
  return Boolean(text) && !isControlText(text);
}

function pickThreadTitle(row: CodexThreadRow): string {
  const candidates = [
    row.name,
    row.title,
    row.first_user_message,
    row.preview,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return truncate(collapseWhitespace(candidate), TITLE_MAX);
    }
  }
  return '';
}

export function sessionIdFromFileName(fileName: string): string {
  const match = UUID_RE.exec(fileName);
  if (match) return match[0];
  return path.basename(fileName, path.extname(fileName));
}

export function codexConvertLine(obj: Record<string, any>): TranscriptEvent[] {
  const timestamp = toMillis(obj.timestamp);
  const type = typeof obj.type === 'string' ? obj.type : '';
  const payload =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, any>)
      : obj;

  if (type === 'session_meta' || type === 'turn_context') return [];

  if (type === 'compacted' || type === 'context_compacted') {
    return [
      { kind: 'system', text: t('— Context compacted —'), timestamp },
    ];
  }

  if (type === 'event_msg') {
    switch (payload.type) {
      case 'user_message': {
        const text = contentText(payload.message);
        return isUserMessageText(text)
          ? [{ kind: 'user', text, timestamp }]
          : [];
      }
      case 'agent_message': {
        const text = contentText(payload.message);
        return text ? [{ kind: 'assistant', text, timestamp }] : [];
      }
      case 'agent_reasoning':
      case 'reasoning': {
        const text =
          typeof payload.text === 'string'
            ? payload.text
            : contentText(payload.summary);
        return text ? [{ kind: 'thinking', text, timestamp }] : [];
      }
      case 'exec_command_begin':
        return [
          {
            kind: 'tool',
            toolName: 'shell',
            text: commandText(payload.command),
            timestamp,
          },
        ];
      case 'exec_command_end': {
        const output = [
          typeof payload.stdout === 'string' ? payload.stdout : '',
          typeof payload.stderr === 'string' ? payload.stderr : '',
          typeof payload.output === 'string' ? payload.output : '',
        ]
          .filter(Boolean)
          .join('\n')
          .trim();
        const exitCode =
          payload.exit_code ?? payload.exitCode ?? payload.status;
        return [
          {
            kind: 'tool-result',
            text: truncate(
              stripAnsi(
                (exitCode !== undefined && exitCode !== null
                  ? `${t('[exit {0}]', String(exitCode))}\n`
                  : '') + output
              ).trim(),
              TOOL_TEXT_MAX
            ),
            timestamp,
          },
        ];
      }
      case 'patch_apply_begin':
        return [
          {
            kind: 'tool',
            toolName: 'apply_patch',
            text: jsonText(payload.changes ?? payload.patch ?? payload),
            timestamp,
          },
        ];
      case 'patch_apply_end':
        return [
          {
            kind: 'tool-result',
            text: truncate(
              stripAnsi(
                String(
                  payload.stdout ??
                    payload.stderr ??
                    (payload.success ? t('patch applied') : '')
                )
              ),
              TOOL_TEXT_MAX
            ),
            timestamp,
          },
        ];
      case 'turn_aborted':
        return [
          {
            kind: 'system',
            text: t('— This turn was aborted —'),
            timestamp,
          },
        ];
      case 'error':
        return [
          {
            kind: 'system',
            text: t('Error: {0}', String(payload.message ?? '')),
            timestamp,
          },
        ];
      default:
        return [];
    }
  }

  if (type === 'response_item') {
    switch (payload.type) {
      case 'message': {
        const role = payload.role;
        const text = contentText(payload.content);
        if (!text) return [];
        if (role === 'user') {
          return isUserMessageText(text)
            ? [{ kind: 'user', text, timestamp }]
            : [];
        }
        if (role === 'assistant') {
          return [{ kind: 'assistant', text, timestamp }];
        }
        return [];
      }
      case 'function_call':
      case 'custom_tool_call':
        return [
          {
            kind: 'tool',
            toolName:
              typeof payload.name === 'string' ? payload.name : 'tool',
            text: jsonText(payload.arguments ?? payload.input),
            timestamp,
          },
        ];
      case 'function_call_output':
      case 'custom_tool_call_output':
        return [
          {
            kind: 'tool-result',
            text: truncate(
              stripAnsi(contentText(payload.output) || jsonText(payload.output)),
              TOOL_TEXT_MAX
            ),
            timestamp,
          },
        ];
      case 'local_shell_call': {
        const command =
          payload.action?.command ?? payload.command ?? payload.action;
        return [
          {
            kind: 'tool',
            toolName: 'shell',
            text: commandText(command),
            timestamp,
          },
        ];
      }
      case 'web_search_call':
        return [
          {
            kind: 'tool',
            toolName: 'web_search',
            text: jsonText(payload.action ?? payload.query ?? payload),
            timestamp,
          },
        ];
      case 'reasoning': {
        const summary = Array.isArray(payload.summary)
          ? payload.summary
              .map((item: any) =>
                typeof item === 'string' ? item : item?.text ?? ''
              )
              .filter(Boolean)
              .join('\n')
          : '';
        const text = summary || contentText(payload.content);
        return text ? [{ kind: 'thinking', text, timestamp }] : [];
      }
      default:
        return [];
    }
  }

  // legacy rollout format
  if (type === 'prompt' && typeof obj.prompt === 'string') {
    return isUserMessageText(obj.prompt)
      ? [{ kind: 'user', text: obj.prompt, timestamp }]
      : [];
  }
  if (
    (obj.role === 'user' || obj.role === 'assistant') &&
    obj.content !== undefined
  ) {
    const text = contentText(obj.content);
    if (!text) return [];
    if (obj.role === 'user') {
      return isUserMessageText(text) ? [{ kind: 'user', text, timestamp }] : [];
    }
    return [{ kind: 'assistant', text, timestamp }];
  }
  if (type === 'function_call') {
    return [
      {
        kind: 'tool',
        toolName: typeof obj.name === 'string' ? obj.name : 'tool',
        text: jsonText(obj.arguments),
        timestamp,
      },
    ];
  }
  if (type === 'local_shell_call') {
    return [
      {
        kind: 'tool',
        toolName: 'shell',
        text: commandText(obj.command),
        timestamp,
      },
    ];
  }
  if (type === 'reasoning') {
    const text =
      typeof obj.summary === 'string' ? obj.summary : contentText(obj.summary);
    return text ? [{ kind: 'thinking', text, timestamp }] : [];
  }
  if (
    (type === 'user' || type === 'input_text') &&
    typeof obj.content === 'string'
  ) {
    return isUserMessageText(obj.content)
      ? [{ kind: 'user', text: obj.content, timestamp }]
      : [];
  }
  if (
    (type === 'assistant' || type === 'output_text') &&
    typeof obj.content === 'string'
  ) {
    return [{ kind: 'assistant', text: obj.content, timestamp }];
  }
  return [];
}

class CodexAdapter implements AgentAdapter {
  readonly id = 'codex' as const;
  readonly displayName = 'Codex CLI';
  readonly icon = 'terminal';

  private readonly metaCache = new FileCache<CodexFileMeta>();
  private readonly forkMetaCache = new FileCache<CodexForkMeta>();

  dataDir(opts: AgentOptions): string {
    return (
      opts.dataDirOverride || path.join(opts.homeDir, '.codex', 'sessions')
    );
  }

  private codexHome(opts: AgentOptions): string {
    return path.join(opts.homeDir, '.codex');
  }

  private async findStateDb(opts: AgentOptions): Promise<string | undefined> {
    const dir = this.codexHome(opts);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    let best: { mtime: number; file: string } | undefined;
    for (const entry of entries) {
      if (!entry.isFile() || !STATE_DB_RE.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      const stat = await statSafe(file);
      if (!stat) continue;
      if (!best || stat.mtimeMs > best.mtime) {
        best = { mtime: stat.mtimeMs, file };
      }
    }
    return best?.file;
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const resolved = findExecutable(opts.binaryPath, opts.platform);
    const dir = this.dataDir(opts);
    const db = await this.findStateDb(opts);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: dir,
      dataExists: pathExists(dir) || Boolean(db),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const codexDir = this.codexHome(opts);
    const files: ConfigFileInfo[] = [
      {
        label: 'config.toml',
        description: t('User settings'),
        path: path.join(codexDir, 'config.toml'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'config.json',
        description: t('User settings (legacy)'),
        path: path.join(codexDir, 'config.json'),
        scope: 'user',
        exists: false,
      },
    ];
    if (projectPath) {
      files.push(
        {
          label: '.codex/config.toml',
          description: t('Project settings'),
          path: path.join(projectPath, '.codex', 'config.toml'),
          scope: 'project',
          exists: false,
        },
        {
          label: '.codex/config.json',
          description: t('Project settings (legacy)'),
          path: path.join(projectPath, '.codex', 'config.json'),
          scope: 'project',
          exists: false,
        }
      );
    }
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private threadsFromSqlite(
    file: string,
    opts: AgentOptions
  ): SessionInfo[] | undefined {
    const sqlite = getNodeSqlite();
    if (!sqlite) return undefined;
    let db: any;
    try {
      try {
        db = new sqlite.DatabaseSync(file, { readOnly: true });
      } catch {
        db = new sqlite.DatabaseSync(file);
        try {
          db.exec('PRAGMA query_only = ON');
        } catch {
          // ignore
        }
      }
      const rows = db.prepare('SELECT * FROM threads').all() as CodexThreadRow[];
      const sessions: SessionInfo[] = [];
      const seen = new Set<string>();
      for (const row of rows) {
        const idRaw = row.id;
        if (idRaw === undefined || idRaw === null) continue;
        const id = String(idRaw);
        if (!id || seen.has(id)) continue;
        const archived = Number(row.archived ?? 0);
        if (Number.isFinite(archived) && archived !== 0) continue;
        seen.add(id);
        const rolloutRaw =
          typeof row.rollout_path === 'string' ? row.rollout_path : '';
        const filePath = rolloutRaw
          ? expandHome(rolloutRaw, opts.homeDir)
          : '';
        const title = pickThreadTitle(row) || shortId(id);
        const updated =
          toMillis(row.updated_at_ms) ??
          toMillis(row.updated_at) ??
          toMillis(row.created_at_ms) ??
          toMillis(row.created_at) ??
          0;
        const cwd = typeof row.cwd === 'string' ? row.cwd : '';
        sessions.push({
          agent: 'codex',
          id,
          title,
          titleSource: title === shortId(id) ? 'id' : 'history',
          projectPath: cwd,
          filePath,
          lastActive: updated,
          size: 0,
          promptCount: 0,
        });
      }
      return sessions;
    } catch {
      return undefined;
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  private async readFileMeta(
    file: string,
    stat: fs.Stats
  ): Promise<CodexFileMeta> {
    return this.metaCache.get(file, stat, async () => {
      const head = await readHeadLines(file, HEAD_BYTES);
      const tailBytes = Math.min(TAIL_BYTES, Math.max(0, stat.size - HEAD_BYTES));
      const tail = tailBytes > 0 ? await readTailLines(file, tailBytes) : [];
      const meta: CodexFileMeta = {};
      let sessionMetaSeen = false;

      for (const line of head) {
        const obj = parseJsonLine(line);
        if (!obj) continue;
        const ts = toMillis(obj.timestamp);
        if (ts) {
          meta.lastTimestamp =
            meta.lastTimestamp === undefined
              ? ts
              : Math.max(meta.lastTimestamp, ts);
        }
        const payload =
          obj.payload && typeof obj.payload === 'object' ? obj.payload : obj;
        if (obj.type === 'session_meta') {
          // Forks may replay the parent's session_meta later in the file; only the first one is canonical
          if (sessionMetaSeen) continue;
          sessionMetaSeen = true;
          if (typeof payload.id === 'string' && payload.id) {
            meta.sessionId = payload.id;
          }
          if (typeof payload.cwd === 'string' && payload.cwd) {
            meta.cwd = payload.cwd;
          }
          const fork = readForkFields(payload);
          if (fork.forkedFromId) meta.forkedFromId = fork.forkedFromId;
          if (fork.historyBase) meta.historyBase = true;
        } else if (obj.type === 'turn_context') {
          if (typeof payload.cwd === 'string' && payload.cwd) {
            meta.cwd = payload.cwd;
          }
        } else if (!meta.firstUserText) {
          let text = '';
          if (obj.type === 'response_item' && payload.type === 'message') {
            if (payload.role === 'user') text = contentText(payload.content);
          } else if (obj.type === 'event_msg' && payload.type === 'user_message') {
            text = contentText(payload.message);
          } else if (obj.type === 'prompt' && typeof obj.prompt === 'string') {
            text = obj.prompt;
          } else if (obj.role === 'user') {
            text = contentText(obj.content);
          } else if (obj.type === 'user' && typeof obj.content === 'string') {
            text = obj.content;
          }
          if (text && isUserMessageText(text)) {
            meta.firstUserText = text;
          }
        }
      }

      for (const line of tail) {
        const obj = parseJsonLine(line);
        if (!obj) continue;
        const ts = toMillis(obj.timestamp);
        if (ts) {
          meta.lastTimestamp =
            meta.lastTimestamp === undefined
              ? ts
              : Math.max(meta.lastTimestamp, ts);
        }
        const payload =
          obj.payload && typeof obj.payload === 'object' ? obj.payload : obj;
        if (
          obj.type === 'turn_context' &&
          typeof payload.cwd === 'string' &&
          payload.cwd
        ) {
          meta.cwd = payload.cwd;
        }
      }
      return meta;
    });
  }

  private async readForkMeta(file: string): Promise<CodexForkMeta> {
    if (!file) return {};
    const stat = await statSafe(file);
    if (!stat) return {};
    try {
      return await this.forkMetaCache.get(file, stat, async () => {
        const head = await readHeadLines(file, 64 * 1024);
        for (const line of head) {
          const obj = parseJsonLine(line);
          if (!obj || obj.type !== 'session_meta') continue;
          const payload =
            obj.payload && typeof obj.payload === 'object'
              ? (obj.payload as Record<string, any>)
              : obj;
          return readForkFields(payload);
        }
        return {};
      });
    } catch {
      return {};
    }
  }

  private async mergeForkedDbSessions(
    sessions: SessionInfo[]
  ): Promise<SessionInfo[]> {
    const entries: ForkedSessionEntry[] = [];
    for (const session of sessions) {
      const forkMeta = session.filePath
        ? await this.readForkMeta(session.filePath)
        : {};
      entries.push({
        session,
        forkedFromId: forkMeta.forkedFromId,
        referencedHistory: forkMeta.historyBase,
      });
    }
    return mergeForkedSessions(entries);
  }

  private async scanRolloutSessions(
    opts: AgentOptions
  ): Promise<SessionInfo[]> {
    const root = this.dataDir(opts);
    const files = await listFilesRecursive(
      root,
      6,
      (name) => name.endsWith('.jsonl')
    );
    const entries: ForkedSessionEntry[] = [];
    const validKeys = new Set<string>();
    for (const file of files) {
      const stat = await statSafe(file);
      if (!stat) continue;
      validKeys.add(file);
      let meta: CodexFileMeta;
      try {
        meta = await this.readFileMeta(file, stat);
      } catch {
        meta = {};
      }
      const id = meta.sessionId || sessionIdFromFileName(file);
      if (!id) continue;
      const title = meta.firstUserText
        ? truncate(collapseWhitespace(meta.firstUserText), TITLE_MAX)
        : shortId(id);
      entries.push({
        session: {
          agent: 'codex',
          id,
          title,
          titleSource: meta.firstUserText ? 'prompt' : 'id',
          projectPath: meta.cwd || '',
          filePath: file,
          lastActive: Math.max(stat.mtimeMs, meta.lastTimestamp ?? 0),
          size: stat.size,
          promptCount: 0,
        },
        forkedFromId: meta.forkedFromId,
        referencedHistory: meta.historyBase,
      });
    }
    this.metaCache.prune(validKeys);

    // keep the newest rollout when the same session has multiple physical copies
    const byId = new Map<string, ForkedSessionEntry>();
    for (const entry of entries) {
      const id = entry.session.id;
      const existing = byId.get(id);
      if (!existing || entry.session.lastActive > existing.session.lastActive) {
        byId.set(id, entry);
      }
    }
    return mergeForkedSessions([...byId.values()]);
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const db = await this.findStateDb(opts);
    if (db) {
      const fromDb = this.threadsFromSqlite(db, opts);
      if (fromDb && fromDb.length > 0) {
        const merged = await this.mergeForkedDbSessions(fromDb);
        merged.sort((a, b) => b.lastActive - a.lastActive);
        return merged;
      }
    }
    const sessions = await this.scanRolloutSessions(opts);
    sessions.sort((a, b) => b.lastActive - a.lastActive);
    return sessions;
  }

  private async resolveRolloutPath(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<string> {
    if (session.filePath && pathExists(session.filePath)) {
      return session.filePath;
    }
    const root = this.dataDir(opts);
    const files = await listFilesRecursive(
      root,
      6,
      (name) => name.endsWith('.jsonl') && name.includes(session.id)
    );
    return files[0] || '';
  }

  async readTranscript(
    session: SessionInfo,
    opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult> {
    const file = await this.resolveRolloutPath(session, opts);
    if (!file) {
      throw new Error(
        t(
          'Could not find the rollout file for this Codex session. It may have been cleaned up; you can still resume the session in a terminal.'
        )
      );
    }
    const events: TranscriptEvent[] = [];
    let total = 0;
    let truncated = false;

    const push = (event: TranscriptEvent): void => {
      if (!event.text && !event.toolName) return;
      const last = events[events.length - 1];
      if (
        last &&
        last.kind === event.kind &&
        last.text === event.text &&
        Math.abs((last.timestamp ?? 0) - (event.timestamp ?? 0)) <= 10_000
      ) {
        // Codex writes both event_msg and response_item; skip adjacent duplicates
        return;
      }
      events.push(event);
      total += 1;
      if (events.length > maxEvents * 2) {
        events.splice(0, events.length - maxEvents);
        truncated = true;
      }
    };

    await readJsonlLines(file, (line) => {
      const obj = parseJsonLine(line);
      if (!obj) return;
      for (const event of codexConvertLine(obj)) push(event);
    });

    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
      truncated = true;
    }

    return {
      title: session.title,
      events,
      total,
      truncated,
    };
  }

  async deleteSession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    const ids = new Set<string>([
      session.id,
      ...(session.continuedFrom ?? []),
    ]);
    const root = path.resolve(this.dataDir(opts));
    const removedFiles = new Set<string>();
    for (const id of ids) {
      if (!/^[A-Za-z0-9._-]+$/.test(id)) continue;
      const files: string[] = [];
      if (id === session.id && session.filePath && pathExists(session.filePath)) {
        files.push(session.filePath);
      }
      const found = await listFilesRecursive(
        root,
        6,
        (name) => name.endsWith('.jsonl') && name.includes(id)
      );
      for (const file of found) {
        if (!files.includes(file)) files.push(file);
      }
      for (const file of files) {
        await fs.promises.rm(file, { force: true });
        this.metaCache.delete(file);
        this.forkMetaCache.delete(file);
        removedFiles.add(file);
      }
    }
    for (const file of removedFiles) {
      // clean up empty date directories
      let dir = path.dirname(file);
      for (let i = 0; i < 6; i += 1) {
        try {
          const entries = await fs.promises.readdir(dir);
          if (entries.length > 0) break;
          if (path.resolve(dir) === root) break;
          await fs.promises.rmdir(dir);
          dir = path.dirname(dir);
        } catch {
          break;
        }
      }
    }
    await this.removeThreadRows(ids, opts);
  }

  private async removeThreadRows(
    ids: ReadonlySet<string>,
    opts: AgentOptions
  ): Promise<void> {
    const dbPath = await this.findStateDb(opts);
    if (!dbPath) return;
    const sqlite = getNodeSqlite();
    if (!sqlite) return;
    let db: any;
    try {
      db = new sqlite.DatabaseSync(dbPath);
      const statement = db.prepare('DELETE FROM threads WHERE id = ?');
      for (const id of ids) {
        statement.run(id);
      }
    } catch {
      // ignore a locked or incompatible database; the rollout file has already been removed
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'codex').trim() || 'codex';
    return {
      command,
      args: ['resume', ...opts.extraArgs, session.id],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'codex').trim() || 'codex';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt);
    return { command, args };
  }

  invalidateCaches(): void {
    this.metaCache.clear();
    this.forkMetaCache.clear();
  }
}

export const codexAdapter: AgentAdapter = new CodexAdapter();
