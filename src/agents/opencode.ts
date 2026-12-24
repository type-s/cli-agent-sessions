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
  listFilesRecursive,
  pathExists,
  shortId,
  statSafe,
  stripAnsi,
  toMillis,
  truncate,
} from '../core/util';

const TITLE_MAX = 120;
const TOOL_TEXT_MAX = 8000;
const TOOL_INPUT_MAX = 4000;
const DEFAULT_DB_NAME = 'opencode.db';

export interface OpenCodeRoots {
  dataRoot: string;
  storageRoot: string;
  configRoot: string;
  dbPath: string;
}

export function resolveOpenCodeRoots(opts: AgentOptions): OpenCodeRoots {
  const overrideRaw = expandHome(
    opts.dataDirOverride || '',
    opts.homeDir
  ).trim();
  const isDbOverride = overrideRaw.toLowerCase().endsWith('.db');
  const xdgDataHome = (process.env.XDG_DATA_HOME || '').trim();
  let dataRoot: string;
  if (overrideRaw && !isDbOverride) {
    dataRoot = overrideRaw;
  } else if (xdgDataHome) {
    dataRoot = path.join(
      expandHome(xdgDataHome, opts.homeDir),
      'opencode'
    );
  } else {
    dataRoot = path.join(
      opts.homeDir,
      '.local',
      'share',
      'opencode'
    );
  }

  const envDb = (process.env.OPENCODE_DB || '').trim();
  let dbPath = '';
  if (overrideRaw && isDbOverride) {
    dbPath = overrideRaw;
    dataRoot = path.dirname(overrideRaw);
  } else if (envDb && envDb !== ':memory:') {
    const expanded = expandHome(envDb, opts.homeDir);
    dbPath = path.isAbsolute(expanded)
      ? expanded
      : path.join(dataRoot, expanded);
    if (path.isAbsolute(expanded)) {
      dataRoot = path.dirname(dbPath);
    }
  } else {
    dbPath = path.join(dataRoot, DEFAULT_DB_NAME);
  }

  const configEnv = (process.env.OPENCODE_CONFIG_DIR || '').trim();
  const xdgConfigHome = (process.env.XDG_CONFIG_HOME || '').trim();
  let configRoot: string;
  if (configEnv) {
    configRoot = expandHome(configEnv, opts.homeDir);
  } else if (xdgConfigHome) {
    configRoot = path.join(
      expandHome(xdgConfigHome, opts.homeDir),
      'opencode'
    );
  } else {
    configRoot = path.join(opts.homeDir, '.config', 'opencode');
  }

  return {
    dataRoot,
    storageRoot: path.join(dataRoot, 'storage'),
    configRoot,
    dbPath,
  };
}

export async function resolveOpenCodeDbFile(
  roots: OpenCodeRoots
): Promise<string> {
  if (pathExists(roots.dbPath)) return roots.dbPath;
  // Non-release channels may use opencode-<channel>.db
  if (roots.dbPath.toLowerCase().endsWith(DEFAULT_DB_NAME)) {
    try {
      const entries = await fs.promises.readdir(roots.dataRoot, {
        withFileTypes: true,
      });
      let best: { mtime: number; file: string } | undefined;
      for (const entry of entries) {
        if (
          !entry.isFile() ||
          !/^opencode-[A-Za-z0-9._-]+\.db$/i.test(entry.name)
        ) {
          continue;
        }
        const file = path.join(roots.dataRoot, entry.name);
        const stat = await statSafe(file);
        if (!stat) continue;
        if (!best || stat.mtimeMs > best.mtime) {
          best = { mtime: stat.mtimeMs, file };
        }
      }
      if (best) return best.file;
    } catch {
      // fall back to default path even when absent
    }
  }
  return roots.dbPath;
}

interface OpenCodeSchema {
  v1: boolean;
  v2: boolean;
  sessionPart: boolean;
}

interface LegacyMessage {
  id: string;
  info: Record<string, any>;
  parts: Record<string, any>[];
  file?: string;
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

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseJsonObject(value: unknown): Record<string, any> | undefined {
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return undefined;
    try {
      const parsed = JSON.parse(text);
      return parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed)
        ? (parsed as Record<string, any>)
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, any>;
  }
  return undefined;
}

function formatValue(value: unknown, max = TOOL_INPUT_MAX): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return truncate(value, max);
  try {
    return truncate(JSON.stringify(value, null, 2), max);
  } catch {
    return truncate(String(value), max);
  }
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') {
        parts.push(item);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const block = item as Record<string, any>;
      if (typeof block.text === 'string') parts.push(block.text);
      else if (typeof block.content === 'string') parts.push(block.content);
      else if (block.content !== undefined) {
        const nested = contentText(block.content);
        if (nested) parts.push(nested);
      } else if (block.type === 'file') {
        parts.push(
          t('[File: {0}]', stringValue(block.filename) || stringValue(block.mime) || 'file')
        );
      }
    }
    return parts.filter((part) => part.trim()).join('\n');
  }
  if (value && typeof value === 'object') {
    const block = value as Record<string, any>;
    if (typeof block.text === 'string') return block.text;
    if (typeof block.output === 'string') return block.output;
    if (typeof block.content === 'string') return block.content;
    if (block.content !== undefined) return contentText(block.content);
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return value === undefined || value === null ? '' : String(value);
}

function errorText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, any>;
    if (typeof record.message === 'string') return record.message;
    if (typeof record.error === 'string') return record.error;
    if (typeof record.type === 'string') return record.type;
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return value === undefined || value === null ? '' : String(value);
}

function filesText(files: unknown): string {
  if (!Array.isArray(files)) return '';
  const lines: string[] = [];
  for (const item of files) {
    if (typeof item === 'string') {
      lines.push(t('[File: {0}]', item));
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const file = item as Record<string, any>;
    const name =
      stringValue(file.filename) ||
      stringValue(file.name) ||
      stringValue(file.mime) ||
      'file';
    const mime = stringValue(file.mime);
    if (mime.startsWith('image/')) {
      lines.push(t('[Image: {0}]', name));
    } else {
      lines.push(t('[File: {0}]', name));
    }
  }
  return lines.join('\n');
}

function pushToolPart(
  part: Record<string, any>,
  fallbackTimestamp: number | undefined,
  events: TranscriptEvent[]
): void {
  const callTimestamp =
    toMillis(part.time?.created) ??
    toMillis(part.time?.start) ??
    fallbackTimestamp;
  const resultTimestamp =
    toMillis(part.time?.completed) ??
    toMillis(part.time?.end) ??
    toMillis(part.state?.time?.completed) ??
    toMillis(part.state?.time?.end) ??
    callTimestamp;
  const toolName =
    stringValue(part.tool) || stringValue(part.name) || 'tool';
  const state =
    part.state && typeof part.state === 'object'
      ? (part.state as Record<string, any>)
      : {};
  const rawInput =
    state.input !== undefined
      ? state.input
      : part.input !== undefined
        ? part.input
        : state.raw !== undefined
          ? state.raw
          : '';
  events.push({
    kind: 'tool',
    toolName,
    text: formatValue(rawInput),
    timestamp: callTimestamp,
  });

  const status = stringValue(state.status);
  const errorValue =
    state.error !== undefined ? state.error : part.error;
  let output = '';
  let isError = false;
  if (status === 'error') {
    isError = true;
    output = errorText(errorValue) || 'Error';
  } else if (
    status === 'completed' ||
    status === '' ||
    state.output !== undefined ||
    state.content !== undefined ||
    part.output !== undefined
  ) {
    if (state.output !== undefined) output = contentText(state.output);
    else if (part.output !== undefined) output = contentText(part.output);
    else if (state.content !== undefined) output = contentText(state.content);
    else if (state.structured !== undefined) output = formatValue(state.structured, TOOL_TEXT_MAX);
    else if (state.error !== undefined) {
      isError = true;
      output = errorText(state.error);
    }
  }
  const clean = truncate(stripAnsi(output).trim(), TOOL_TEXT_MAX);
  if (clean) {
    events.push({
      kind: 'tool-result',
      text: isError ? `❌ ${clean}` : clean,
      timestamp: resultTimestamp,
    });
  }
}

function pushAssistantPart(
  part: Record<string, any>,
  fallbackTimestamp: number | undefined,
  events: TranscriptEvent[]
): void {
  const type = stringValue(part.type);
  const partTimestamp =
    toMillis(part.time?.start) ??
    toMillis(part.time?.created) ??
    fallbackTimestamp;
  switch (type) {
    case 'text': {
      if (part.synthetic === true || part.ignored === true) return;
      const text = stripAnsi(stringValue(part.text));
      if (text.trim()) {
        events.push({
          kind: 'assistant',
          text: text.trim(),
          timestamp: partTimestamp,
        });
      }
      return;
    }
    case 'reasoning': {
      const text = stripAnsi(stringValue(part.text));
      if (text.trim()) {
        events.push({
          kind: 'thinking',
          text: text.trim(),
          timestamp: partTimestamp,
        });
      }
      return;
    }
    case 'tool':
      pushToolPart(part, fallbackTimestamp, events);
      return;
    case 'compaction':
      events.push({
        kind: 'system',
        text: t('— Context compacted —'),
        timestamp: toMillis(part.time?.start) ?? fallbackTimestamp,
      });
      return;
    default:
      return;
  }
}

function convertUserContent(
  text: string,
  files: unknown,
  timestamp: number | undefined
): TranscriptEvent[] {
  const pieces: string[] = [];
  const clean = stripAnsi(text || '').trim();
  if (clean && !isControlText(clean)) pieces.push(clean);
  const attachments = filesText(files);
  if (attachments) pieces.push(attachments);
  return pieces.length > 0
    ? [{ kind: 'user', text: pieces.join('\n'), timestamp }]
    : [];
}

function convertAssistantParts(
  parts: Record<string, any>[],
  timestamp: number | undefined,
  events: TranscriptEvent[]
): void {
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    pushAssistantPart(part, timestamp, events);
  }
}

function convertCompactionData(
  data: Record<string, any>,
  timestamp: number | undefined
): TranscriptEvent[] {
  const summary = stringValue(data.summary).trim();
  const events: TranscriptEvent[] = [
    {
      kind: 'system',
      text: t('— Context compacted —'),
      timestamp:
        toMillis(data.time?.completed) ??
        toMillis(data.time?.created) ??
        timestamp,
    },
  ];
  if (summary) {
    events.push({
      kind: 'assistant',
      text: stripAnsi(summary),
      timestamp:
        toMillis(data.time?.completed) ??
        toMillis(data.time?.created) ??
        timestamp,
    });
  }
  return events;
}

function convertShellData(
  data: Record<string, any>,
  timestamp: number | undefined
): TranscriptEvent[] {
  const events: TranscriptEvent[] = [];
  const command =
    typeof data.command === 'string'
      ? data.command
      : formatValue(data.command);
  events.push({
    kind: 'tool',
    toolName: 'shell',
    text: command,
    timestamp: toMillis(data.time?.created) ?? timestamp,
  });
  const outputRaw =
    data.output && typeof data.output === 'object'
      ? data.output.output ?? data.output
      : data.output;
  const output = truncate(
    stripAnsi(contentText(outputRaw)).trim(),
    TOOL_TEXT_MAX
  );
  if (output) {
    events.push({
      kind: 'tool-result',
      text: output,
      timestamp:
        toMillis(data.time?.completed) ??
        toMillis(data.time?.updated) ??
        timestamp,
    });
  }
  return events;
}

function convertV1Message(
  info: Record<string, any>,
  parts: Record<string, any>[],
  fallbackTimestamp: number | undefined
): TranscriptEvent[] {
  const role = stringValue(info.role);
  const timestamp =
    toMillis(info.time?.created) ??
    toMillis(info.time?.completed) ??
    fallbackTimestamp;
  const events: TranscriptEvent[] = [];
  if (role === 'user') {
    const texts: string[] = [];
    const files: Record<string, any>[] = [];
    for (const part of parts) {
      const type = stringValue(part.type);
      if (type === 'text' && part.synthetic !== true && part.ignored !== true) {
        const text = stringValue(part.text);
        if (text.trim()) texts.push(text);
      } else if (type === 'file') {
        files.push(part);
      }
    }
    return convertUserContent(texts.join('\n\n'), files, timestamp);
  }
  if (role === 'assistant') {
    convertAssistantParts(parts, timestamp, events);
    if (events.length === 0 && info.summary === true) {
      events.push({
        kind: 'system',
        text: t('— Context compacted —'),
        timestamp,
      });
    }
  }
  return events;
}

function convertV2Message(
  row: Record<string, any>,
  data: Record<string, any>,
  externalParts: Record<string, any>[]
): TranscriptEvent[] {
  const type = stringValue(row.type);
  const createdAt =
    toMillis(data.time?.created) ??
    toMillis(row.time_created) ??
    toMillis(row.time_updated);
  if (type === 'user') {
    return convertUserContent(
      stringValue(data.text),
      data.files,
      createdAt
    );
  }
  if (type === 'assistant') {
    const events: TranscriptEvent[] = [];
    const inline = Array.isArray(data.content)
      ? (data.content as Record<string, any>[])
      : [];
    convertAssistantParts([...externalParts, ...inline], createdAt, events);
    return events;
  }
  if (type === 'shell') {
    return convertShellData(data, createdAt);
  }
  if (type === 'compaction') {
    return convertCompactionData(data, createdAt);
  }
  return [];
}

function truncateEvents(
  events: TranscriptEvent[],
  maxEvents: number
): { events: TranscriptEvent[]; total: number; truncated: boolean } {
  const total = events.length;
  let list = events;
  let truncated = false;
  if (list.length > maxEvents) {
    list = list.slice(list.length - maxEvents);
    truncated = true;
  }
  return { events: list, total, truncated };
}

class OpenCodeAdapter implements AgentAdapter {
  readonly id = 'opencode' as const;
  readonly displayName = 'OpenCode CLI';
  readonly icon = 'symbol-misc';

  private resolveRoots(opts: AgentOptions): OpenCodeRoots {
    return resolveOpenCodeRoots(opts);
  }

  private resolveDbFile(roots: OpenCodeRoots): Promise<string> {
    return resolveOpenCodeDbFile(roots);
  }

  dataDir(opts: AgentOptions): string {
    const roots = this.resolveRoots(opts);
    return roots.dataRoot;
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const resolved = findExecutable(opts.binaryPath, opts.platform);
    const roots = this.resolveRoots(opts);
    const dbPath = await this.resolveDbFile(roots);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: roots.dataRoot,
      dataExists:
        pathExists(roots.dataRoot) ||
        pathExists(roots.storageRoot) ||
        pathExists(roots.configRoot) ||
        pathExists(dbPath),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const configRoot = this.resolveRoots(opts).configRoot;
    const files: ConfigFileInfo[] = [
      {
        label: 'opencode.json',
        description: t('User settings'),
        path: path.join(configRoot, 'opencode.json'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'opencode.jsonc',
        description: t('User settings'),
        path: path.join(configRoot, 'opencode.jsonc'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'tui.json',
        description: t('User settings'),
        path: path.join(configRoot, 'tui.json'),
        scope: 'user',
        exists: false,
      },
    ];
    if (projectPath) {
      files.push(
        {
          label: 'opencode.json',
          description: t('Project settings'),
          path: path.join(projectPath, 'opencode.json'),
          scope: 'project',
          exists: false,
        },
        {
          label: 'opencode.jsonc',
          description: t('Project settings'),
          path: path.join(projectPath, 'opencode.jsonc'),
          scope: 'project',
          exists: false,
        }
      );
    }
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private openSqlite(
    sqlite: any,
    dbPath: string,
    readOnly: boolean
  ): any {
    if (readOnly) {
      try {
        const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
        try {
          db.exec('PRAGMA busy_timeout = 2000');
        } catch {
          // ignore unsupported pragma
        }
        return db;
      } catch {
        // fall through to query_only mode
      }
    }
    const db = new sqlite.DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA busy_timeout = 2000');
      if (readOnly) db.exec('PRAGMA query_only = ON');
    } catch {
      // ignore
    }
    return db;
  }

  private detectSchema(db: any): OpenCodeSchema {
    const tables = new Set<string>();
    try {
      const rows = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<Record<string, any>>;
      for (const row of rows) {
        if (typeof row.name === 'string') tables.add(row.name);
      }
    } catch {
      // schema probe failed
    }
    const hasV1Session = tables.has('session');
    const hasV1Message = tables.has('message');
    const hasV1Part = tables.has('part');
    const hasV2Session = tables.has('session_v2');
    const hasV2Message = tables.has('session_message');
    return {
      v1: hasV1Session && hasV1Message && hasV1Part,
      v2: hasV2Session && hasV2Message,
      sessionPart: tables.has('session_part'),
    };
  }

  private tryAll(
    db: any,
    sql: string,
    params: unknown[] = []
  ): Array<Record<string, any>> {
    try {
      const statement = db.prepare(sql);
      return (params.length > 0
        ? statement.all(...params)
        : statement.all()) as Array<Record<string, any>>;
    } catch {
      return [];
    }
  }

  private tryRun(
    db: any,
    sql: string,
    params: unknown[] = []
  ): void {
    try {
      const statement = db.prepare(sql);
      if (params.length > 0) statement.run(...params);
      else statement.run();
    } catch {
      // best-effort statement
    }
  }

  private columnNames(db: any, table: string): Set<string> {
    const columns = new Set<string>();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) return columns;
    for (const row of this.tryAll(db, `PRAGMA table_info("${table}")`)) {
      if (typeof row.name === 'string') columns.add(row.name);
    }
    return columns;
  }

  private sessionFromSqliteRow(
    row: Record<string, any>,
    promptCount: number
  ): SessionInfo | undefined {
    const id = stringValue(row.id);
    if (!id) return undefined;
    const parentId = stringValue(row.parent_id ?? row.parentID);
    if (parentId) return undefined;
    const directory =
      stringValue(row.directory) ||
      stringValue(row.path) ||
      '';
    const rawTitle = collapseWhitespace(stringValue(row.title));
    const created = toMillis(row.time_created);
    const updated = toMillis(row.time_updated);
    const lastActive = Math.max(updated ?? 0, created ?? 0);
    const forkRaw =
      stringValue(row.fork_session_id) ||
      stringValue(row.forkSessionID) ||
      stringValue(row.forkSessionId);
    const forkedFrom =
      forkRaw && forkRaw !== id ? forkRaw : undefined;
    const title = truncate(rawTitle, TITLE_MAX);
    return {
      agent: 'opencode',
      id,
      title: title || shortId(id),
      titleSource: title ? 'custom' : 'id',
      projectPath: directory,
      filePath: '',
      lastActive,
      size: 0,
      promptCount,
      ...(forkedFrom ? { forkedFrom } : {}),
    };
  }

  private firstUserTextV2Sqlite(db: any, sessionId: string): string {
    const rows = this.tryAll(
      db,
      "SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq ASC, time_created ASC, id ASC LIMIT 5",
      [sessionId]
    );
    for (const row of rows) {
      const data = parseJsonObject(row.data);
      const text = stringValue(data?.text).trim();
      if (text && isMeaningfulPrompt(text)) return text;
    }
    return '';
  }

  private firstUserTextV1Sqlite(db: any, sessionId: string): string {
    const messageRows = this.tryAll(
      db,
      'SELECT id, data, time_created FROM message WHERE session_id = ? ORDER BY time_created ASC, id ASC LIMIT 20',
      [sessionId]
    );
    for (const row of messageRows) {
      const info = parseJsonObject(row.data);
      if (!info || stringValue(info.role) !== 'user') continue;
      const inline = Array.isArray(info.content)
        ? (info.content as Record<string, any>[])
        : [];
      for (const part of inline) {
        const text = stringValue(part.text).trim();
        if (text && isMeaningfulPrompt(text)) return text;
      }
      const partRows = this.tryAll(
        db,
        'SELECT data, type FROM part WHERE message_id = ? LIMIT 20',
        [String(row.id)]
      );
      for (const partRow of partRows) {
        const part = parseJsonObject(partRow.data) || {};
        const type =
          stringValue(part.type) || stringValue(partRow.type);
        if (type !== 'text' || part.synthetic === true || part.ignored === true) {
          continue;
        }
        const text = stringValue(part.text).trim();
        if (text && isMeaningfulPrompt(text)) return text;
      }
    }
    return '';
  }

  private async listSqliteSessions(
    dbPath: string
  ): Promise<SessionInfo[] | undefined> {
    if (!pathExists(dbPath)) return undefined;
    const sqlite = getNodeSqlite();
    if (!sqlite) return undefined;
    let db: any;
    try {
      db = this.openSqlite(sqlite, dbPath, true);
    } catch {
      return undefined;
    }
    try {
      const schema = this.detectSchema(db);
      if (!schema.v1 && !schema.v2) return [];
      const promptCounts = new Map<string, number>();
      if (schema.v2) {
        for (const row of this.tryAll(
          db,
          "SELECT session_id, COUNT(*) AS n FROM session_message WHERE type = 'user' GROUP BY session_id"
        )) {
          const id = stringValue(row.session_id);
          if (id) promptCounts.set(id, Number(row.n) || 0);
        }
      }
      if (schema.v1) {
        for (const row of this.tryAll(
          db,
          "SELECT session_id, COUNT(*) AS n FROM message WHERE json_extract(data, '$.role') = 'user' GROUP BY session_id"
        )) {
          const id = stringValue(row.session_id);
          if (id && !promptCounts.has(id)) {
            promptCounts.set(id, Number(row.n) || 0);
          }
        }
      }

      const sessions: SessionInfo[] = [];
      const seen = new Set<string>();
      if (schema.v2) {
        const rows = this.tryAll(db, 'SELECT * FROM session_v2');
        for (const row of rows) {
          const id = stringValue(row.id);
          if (!id || seen.has(id)) continue;
          const session = this.sessionFromSqliteRow(
            row,
            promptCounts.get(id) ?? 0
          );
          if (!session) continue;
          seen.add(id);
          if (session.titleSource === 'id') {
            const first = this.firstUserTextV2Sqlite(db, id);
            if (first) {
              session.title = truncate(collapseWhitespace(first), TITLE_MAX);
              session.titleSource = 'prompt';
            }
          }
          sessions.push(session);
        }
      }
      if (schema.v1) {
        const rows = this.tryAll(db, 'SELECT * FROM session');
        for (const row of rows) {
          const id = stringValue(row.id);
          if (!id || seen.has(id)) continue;
          const session = this.sessionFromSqliteRow(
            row,
            promptCounts.get(id) ?? 0
          );
          if (!session) continue;
          seen.add(id);
          if (session.titleSource === 'id') {
            const first = this.firstUserTextV1Sqlite(db, id);
            if (first) {
              session.title = truncate(collapseWhitespace(first), TITLE_MAX);
              session.titleSource = 'prompt';
            }
          }
          sessions.push(session);
        }
      }
      return sessions;
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  private legacyMessageDirs(
    roots: OpenCodeRoots,
    sessionId: string,
    projectId: string
  ): string[] {
    const dirs: string[] = [];
    const direct = path.join(roots.storageRoot, 'message', sessionId);
    if (pathExists(direct)) dirs.push(direct);
    if (projectId) {
      const nested = path.join(
        roots.storageRoot,
        'message',
        projectId,
        sessionId
      );
      if (nested !== direct && pathExists(nested)) dirs.push(nested);
    }
    return dirs;
  }

  private async readLegacyMessages(
    roots: OpenCodeRoots,
    sessionId: string,
    projectId: string
  ): Promise<LegacyMessage[]> {
    const messages: LegacyMessage[] = [];
    const dirs = this.legacyMessageDirs(roots, sessionId, projectId);
    for (const dir of dirs) {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const file = path.join(dir, entry.name);
        let raw: Record<string, any> | undefined;
        try {
          raw = parseJsonObject(await fs.promises.readFile(file, 'utf8'));
        } catch {
          continue;
        }
        if (!raw) continue;
        const wrappedInfo = parseJsonObject(raw.info);
        const wrappedMessage = parseJsonObject(raw.message);
        const info = wrappedInfo || wrappedMessage || raw;
        const id =
          stringValue(info.id) || entry.name.replace(/\.json$/i, '');
        const inlineParts = Array.isArray(raw.parts)
          ? (raw.parts as Record<string, any>[])
          : Array.isArray(info.parts)
            ? (info.parts as Record<string, any>[])
            : Array.isArray(info.content)
              ? (info.content as Record<string, any>[])
              : [];
        const parts: Record<string, any>[] = [...inlineParts];
        const partDir = path.join(roots.storageRoot, 'part', id);
        if (pathExists(partDir)) {
          let partEntries: fs.Dirent[];
          try {
            partEntries = await fs.promises.readdir(partDir, {
              withFileTypes: true,
            });
          } catch {
            partEntries = [];
          }
          const diskParts: Array<{ part: Record<string, any>; file: string }> = [];
          for (const partEntry of partEntries) {
            if (!partEntry.isFile() || !partEntry.name.endsWith('.json')) {
              continue;
            }
            const partFile = path.join(partDir, partEntry.name);
            try {
              const part = parseJsonObject(
                await fs.promises.readFile(partFile, 'utf8')
              );
              if (part) diskParts.push({ part, file: partFile });
            } catch {
              // skip malformed part
            }
          }
          diskParts.sort((a, b) => {
            const aTime =
              toMillis(a.part.time?.start) ??
              toMillis(a.part.time?.created) ??
              0;
            const bTime =
              toMillis(b.part.time?.start) ??
              toMillis(b.part.time?.created) ??
              0;
            if (aTime !== bTime) return aTime - bTime;
            return a.file.localeCompare(b.file);
          });
          if (diskParts.length > 0) {
            parts.length = 0;
            parts.push(...diskParts.map((item) => item.part));
          }
        }
        messages.push({ id, info, parts, file });
      }
    }
    messages.sort((a, b) => {
      const aTime = toMillis(a.info.time?.created) ?? 0;
      const bTime = toMillis(b.info.time?.created) ?? 0;
      if (aTime !== bTime) return aTime - bTime;
      return a.id.localeCompare(b.id);
    });
    return messages;
  }

  private async listLegacySessions(
    roots: OpenCodeRoots
  ): Promise<SessionInfo[]> {
    const sessionRoot = path.join(roots.storageRoot, 'session');
    if (!pathExists(sessionRoot)) return [];
    const files = await listFilesRecursive(
      sessionRoot,
      8,
      (name) => name.endsWith('.json')
    );
    const sessions: SessionInfo[] = [];
    const seen = new Set<string>();
    for (const file of files) {
      let raw: Record<string, any> | undefined;
      try {
        raw = parseJsonObject(await fs.promises.readFile(file, 'utf8'));
      } catch {
        continue;
      }
      if (!raw) continue;
      const info = parseJsonObject(raw.info) || raw;
      const id = stringValue(info.id);
      if (!id || seen.has(id)) continue;
      const parentId = stringValue(info.parentID ?? info.parent_id);
      if (parentId) continue;
      const stat = await statSafe(file);
      const created = toMillis(info.time?.created);
      const updated = toMillis(info.time?.updated);
      const lastActive = Math.max(
        updated ?? 0,
        created ?? 0,
        stat?.mtimeMs ?? 0
      );
      const title = truncate(
        collapseWhitespace(stringValue(info.title)),
        TITLE_MAX
      );
      const directory =
        stringValue(info.directory) ||
        stringValue(info.path) ||
        '';
      const forkRaw =
        stringValue(info.fork_session_id) ||
        stringValue(info.forkSessionID) ||
        stringValue(info.fork?.sessionID) ||
        stringValue(info.fork?.sessionId);
      const forkedFrom =
        forkRaw && forkRaw !== id ? forkRaw : undefined;
      seen.add(id);
      sessions.push({
        agent: 'opencode',
        id,
        title: title || shortId(id),
        titleSource: title ? 'custom' : 'id',
        projectPath: directory,
        filePath: file,
        lastActive,
        size: stat?.size ?? 0,
        promptCount: 0,
        ...(forkedFrom ? { forkedFrom } : {}),
      });
    }
    return sessions;
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const roots = this.resolveRoots(opts);
    const dbPath = await this.resolveDbFile(roots);
    const sqliteSessions = await this.listSqliteSessions(dbPath);
    const legacySessions = await this.listLegacySessions(roots);
    const byId = new Map<string, SessionInfo>();
    for (const session of legacySessions) byId.set(session.id, session);
    for (const session of sqliteSessions ?? []) byId.set(session.id, session);
    const sessions = [...byId.values()];
    sessions.sort((a, b) => b.lastActive - a.lastActive);
    return sessions;
  }

  private async readLegacyTranscript(
    session: SessionInfo,
    opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult> {
    const roots = this.resolveRoots(opts);
    let projectId = '';
    let inlineMessages: Array<Record<string, any>> = [];
    if (session.filePath && pathExists(session.filePath)) {
      try {
        const raw = parseJsonObject(
          await fs.promises.readFile(session.filePath, 'utf8')
        );
        const info = parseJsonObject(raw?.info) || raw;
        projectId = stringValue(info?.projectID ?? info?.project_id);
        if (Array.isArray(info?.messages)) {
          inlineMessages = info!.messages as Array<Record<string, any>>;
        } else if (Array.isArray(raw?.messages)) {
          inlineMessages = raw!.messages as Array<Record<string, any>>;
        }
      } catch {
        // use directory layout only
      }
    }
    const events: TranscriptEvent[] = [];
    let messages = await this.readLegacyMessages(
      roots,
      session.id,
      projectId
    );
    if (messages.length === 0 && inlineMessages.length > 0) {
      messages = inlineMessages.map((item, index) => {
        const wrappedInfo = parseJsonObject(item.info);
        const info = wrappedInfo || item;
        const parts = Array.isArray(item.parts)
          ? (item.parts as Record<string, any>[])
          : Array.isArray(info.parts)
            ? (info.parts as Record<string, any>[])
            : Array.isArray(info.content)
              ? (info.content as Record<string, any>[])
              : [];
        return {
          id: stringValue(info.id) || `msg_${index}`,
          info,
          parts,
        };
      });
    }
    for (const message of messages) {
      const fallbackTime =
        toMillis(message.info.time?.created) ??
        toMillis(message.info.time?.completed);
      for (const event of convertV1Message(
        message.info,
        message.parts,
        fallbackTime
      )) {
        if (!event.text && !event.toolName) continue;
        events.push(event);
      }
    }
    const truncated = truncateEvents(events, maxEvents);
    return {
      title: session.title,
      events: truncated.events,
      total: truncated.total,
      truncated: truncated.truncated,
    };
  }

  private readV2SqliteTranscript(
    db: any,
    schema: OpenCodeSchema,
    sessionId: string,
    maxEvents: number
  ): TranscriptEvent[] {
    const rows = this.tryAll(
      db,
      'SELECT id, type, seq, time_created, time_updated, data FROM session_message WHERE session_id = ? ORDER BY seq ASC, time_created ASC, id ASC',
      [sessionId]
    );
    const externalParts = new Map<string, Record<string, any>[]>();
    if (schema.sessionPart) {
      const partRows = this.tryAll(
        db,
        'SELECT * FROM session_part WHERE session_id = ?',
        [sessionId]
      );
      partRows.sort((a, b) => {
        const aMessage = stringValue(a.message_id);
        const bMessage = stringValue(b.message_id);
        if (aMessage !== bMessage) return aMessage.localeCompare(bMessage);
        return (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0);
      });
      for (const partRow of partRows) {
        const messageId = stringValue(partRow.message_id);
        if (!messageId) continue;
        const part = parseJsonObject(partRow.data);
        if (!part) continue;
        const type = stringValue(part.type) || stringValue(partRow.type);
        if (type) part.type = type;
        if (!part.time && partRow.time_created) {
          part.time = { created: partRow.time_created };
        }
        const list = externalParts.get(messageId);
        if (list) list.push(part);
        else externalParts.set(messageId, [part]);
      }
    }
    const events: TranscriptEvent[] = [];
    for (const row of rows) {
      const data = parseJsonObject(row.data);
      if (!data) continue;
      const messageId = stringValue(row.id);
      for (const event of convertV2Message(
        row,
        data,
        externalParts.get(messageId) ?? []
      )) {
        if (!event.text && !event.toolName) continue;
        events.push(event);
      }
    }
    return events;
  }

  private readV1SqliteTranscript(
    db: any,
    schema: OpenCodeSchema,
    sessionId: string,
    maxEvents: number
  ): TranscriptEvent[] {
    const messages = this.tryAll(
      db,
      'SELECT id, data, time_created FROM message WHERE session_id = ?',
      [sessionId]
    );
    messages.sort((a, b) => {
      const aTime = toMillis(a.time_created) ?? 0;
      const bTime = toMillis(b.time_created) ?? 0;
      if (aTime !== bTime) return aTime - bTime;
      return stringValue(a.id).localeCompare(stringValue(b.id));
    });

    const partsByMessage = new Map<
      string,
      Array<{ part: Record<string, any>; order: number; id: string }>
    >();
    const partColumns = this.columnNames(db, 'part');
    if (partColumns.has('data')) {
      const selectTime = partColumns.has('time_created')
        ? ', p.time_created AS part_time_created'
        : '';
      const selectType = partColumns.has('type')
        ? ', p.type AS part_type'
        : '';
      const partRows = this.tryAll(
        db,
        `SELECT p.id AS part_id, p.message_id AS part_message_id, p.data AS part_data${selectTime}${selectType}
         FROM part p JOIN message m ON p.message_id = m.id
         WHERE m.session_id = ?`,
        [sessionId]
      );
      for (const partRow of partRows) {
        const part = parseJsonObject(partRow.part_data);
        if (!part) continue;
        const type = stringValue(part.type) || stringValue(partRow.part_type);
        if (type) part.type = type;
        const order =
          toMillis(partRow.part_time_created) ??
          toMillis(part.time?.start) ??
          toMillis(part.time?.created) ??
          0;
        const messageId = stringValue(partRow.part_message_id);
        const item = {
          part,
          order,
          id: stringValue(partRow.part_id),
        };
        const list = partsByMessage.get(messageId);
        if (list) list.push(item);
        else partsByMessage.set(messageId, [item]);
      }
      for (const list of partsByMessage.values()) {
        list.sort((a, b) => {
          if (a.order !== b.order) return a.order - b.order;
          return a.id.localeCompare(b.id);
        });
      }
    }

    const events: TranscriptEvent[] = [];
    for (const row of messages) {
      const info = parseJsonObject(row.data);
      if (!info) continue;
      const id = stringValue(row.id);
      const storedParts = partsByMessage.get(id)?.map((item) => item.part) ?? [];
      const inlineParts = Array.isArray(info.parts)
        ? (info.parts as Record<string, any>[])
        : Array.isArray(info.content)
          ? (info.content as Record<string, any>[])
          : [];
      const parts = storedParts.length > 0 ? storedParts : inlineParts;
      for (const event of convertV1Message(
        info,
        parts,
        toMillis(row.time_created)
      )) {
        if (!event.text && !event.toolName) continue;
        events.push(event);
      }
    }
    return events;
  }

  private async readSqliteTranscript(
    session: SessionInfo,
    opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult | undefined> {
    const roots = this.resolveRoots(opts);
    const dbPath = await this.resolveDbFile(roots);
    if (!pathExists(dbPath)) return undefined;
    const sqlite = getNodeSqlite();
    if (!sqlite) return undefined;
    let db: any;
    try {
      db = this.openSqlite(sqlite, dbPath, true);
    } catch {
      return undefined;
    }
    try {
      const schema = this.detectSchema(db);
      if (!schema.v1 && !schema.v2) return undefined;
      let events: TranscriptEvent[] = [];
      let usedV2 = false;
      if (schema.v2) {
        const exists = this.tryAll(
          db,
          'SELECT 1 AS found FROM session_v2 WHERE id = ? LIMIT 1',
          [session.id]
        );
        if (exists.length > 0) {
          const v2Events = this.readV2SqliteTranscript(
            db,
            schema,
            session.id,
            maxEvents
          );
          const hasMessageRows = this.tryAll(
            db,
            'SELECT 1 AS found FROM session_message WHERE session_id = ? LIMIT 1',
            [session.id]
          );
          if (v2Events.length > 0 || hasMessageRows.length > 0) {
            events = v2Events;
            usedV2 = true;
          }
        }
      }
      if (!usedV2 && schema.v1) {
        events = this.readV1SqliteTranscript(
          db,
          schema,
          session.id,
          maxEvents
        );
      }
      const truncated = truncateEvents(events, maxEvents);
      return {
        title: session.title,
        events: truncated.events,
        total: truncated.total,
        truncated: truncated.truncated,
      };
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  async readTranscript(
    session: SessionInfo,
    opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult> {
    if (
      session.filePath &&
      session.filePath.toLowerCase().endsWith('.json') &&
      pathExists(session.filePath)
    ) {
      return this.readLegacyTranscript(session, opts, maxEvents);
    }
    const fromDb = await this.readSqliteTranscript(
      session,
      opts,
      maxEvents
    );
    if (fromDb) return fromDb;
    return this.readLegacyTranscript(session, opts, maxEvents);
  }

  private async deleteLegacySession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    const roots = this.resolveRoots(opts);
    let projectId = '';
    if (session.filePath && pathExists(session.filePath)) {
      try {
        const raw = parseJsonObject(
          await fs.promises.readFile(session.filePath, 'utf8')
        );
        const info = parseJsonObject(raw?.info) || raw;
        projectId = stringValue(info?.projectID ?? info?.project_id);
      } catch {
        // ignore
      }
      await fs.promises.rm(session.filePath, { force: true });
    }
    const messageDirs = this.legacyMessageDirs(
      roots,
      session.id,
      projectId
    );
    const partRoot = path.join(roots.storageRoot, 'part');
    for (const dir of messageDirs) {
      let entries: fs.Dirent[] = [];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const file = path.join(dir, entry.name);
        try {
          const raw = parseJsonObject(
            await fs.promises.readFile(file, 'utf8')
          );
          const info =
            parseJsonObject(raw?.info) ||
            parseJsonObject(raw?.message) ||
            raw;
          const id =
            stringValue(info?.id) || entry.name.replace(/\.json$/i, '');
          if (id) {
            await fs.promises.rm(path.join(partRoot, id), {
              recursive: true,
              force: true,
            });
          }
        } catch {
          // ignore malformed message
        }
      }
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
    await fs.promises.rm(
      path.join(roots.storageRoot, 'session_diff', `${session.id}.json`),
      { force: true }
    );
    await fs.promises.rm(
      path.join(roots.storageRoot, 'share', `${session.id}.json`),
      { force: true }
    );
  }

  private async deleteSqliteSession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    const roots = this.resolveRoots(opts);
    const dbPath = await this.resolveDbFile(roots);
    if (!pathExists(dbPath)) return;
    const sqlite = getNodeSqlite();
    if (!sqlite) return;
    let db: any;
    try {
      db = this.openSqlite(sqlite, dbPath, false);
    } catch {
      return;
    }
    try {
      const schema = this.detectSchema(db);
      if (!schema.v1 && !schema.v2) return;
      const ids = new Set<string>([session.id]);
      if (schema.v2) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const row of this.tryAll(db, 'SELECT id, parent_id FROM session_v2')) {
            const id = stringValue(row.id);
            const parent = stringValue(row.parent_id);
            if (id && parent && ids.has(parent) && !ids.has(id)) {
              ids.add(id);
              changed = true;
            }
          }
        }
      }
      if (schema.v1) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const row of this.tryAll(db, 'SELECT id, parent_id FROM session')) {
            const id = stringValue(row.id);
            const parent = stringValue(row.parent_id);
            if (id && parent && ids.has(parent) && !ids.has(id)) {
              ids.add(id);
              changed = true;
            }
          }
        }
      }
      const placeholders = [...ids].map(() => '?').join(', ');
      const idParams = [...ids];
      db.exec('BEGIN');
      try {
        if (schema.v2) {
          if (schema.sessionPart) {
            this.tryRun(
              db,
              `DELETE FROM session_part WHERE session_id IN (${placeholders})`,
              idParams
            );
          }
          this.tryRun(
            db,
            `DELETE FROM session_message WHERE session_id IN (${placeholders})`,
            idParams
          );
          this.tryRun(
            db,
            `DELETE FROM session_v2 WHERE id IN (${placeholders})`,
            idParams
          );
        }
        if (schema.v1) {
          const messageRows = this.tryAll(
            db,
            `SELECT id FROM message WHERE session_id IN (${placeholders})`,
            idParams
          );
          const messageIds = messageRows
            .map((row) => stringValue(row.id))
            .filter(Boolean);
          if (messageIds.length > 0) {
            const msgPlaceholders = messageIds.map(() => '?').join(', ');
            this.tryRun(
              db,
              `DELETE FROM part WHERE message_id IN (${msgPlaceholders})`,
              messageIds
            );
          }
          this.tryRun(
            db,
            `DELETE FROM message WHERE session_id IN (${placeholders})`,
            idParams
          );
          this.tryRun(
            db,
            `DELETE FROM session WHERE id IN (${placeholders})`,
            idParams
          );
        }
        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw error;
      }
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  async deleteSession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    if (session.filePath && pathExists(session.filePath)) {
      await this.deleteLegacySession(session, opts);
    }
    await this.deleteSqliteSession(session, opts);
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'opencode').trim() || 'opencode';
    return {
      command,
      args: ['--session', session.id, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'opencode').trim() || 'opencode';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) {
      args.push('--prompt', prompt.trim());
    }
    return { command, args };
  }

  invalidateCaches(): void {
    // no in-memory cache
  }
}

export const opencodeAdapter: AgentAdapter = new OpenCodeAdapter();
