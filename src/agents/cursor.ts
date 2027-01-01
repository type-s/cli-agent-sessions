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
const STORE_FILE = 'store.db';

export interface CursorRoots {
  /** Cursor per-user directory: contains chats/, projects/ and cli-config.json */
  root: string;
  chatsRoot: string;
  projectsRoot: string;
}

export function resolveCursorRoots(opts: AgentOptions): CursorRoots {
  const override = expandHome(
    opts.dataDirOverride || '',
    opts.homeDir
  ).trim();
  let root: string;
  if (override) {
    root = override;
  } else {
    const configDir = (process.env.CURSOR_CONFIG_DIR || '').trim();
    const xdgConfigHome = (process.env.XDG_CONFIG_HOME || '').trim();
    if (configDir) {
      root = expandHome(configDir, opts.homeDir);
    } else if (xdgConfigHome) {
      root = path.join(expandHome(xdgConfigHome, opts.homeDir), 'cursor');
    } else {
      root = path.join(opts.homeDir, '.cursor');
    }
  }
  return {
    root,
    chatsRoot: path.join(root, 'chats'),
    projectsRoot: path.join(root, 'projects'),
  };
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
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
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

function blobBuffer(value: unknown): Buffer | undefined {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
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

function toolOutputText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => toolOutputText(item)).filter(Boolean).join('\n');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, any>;
    for (const key of ['output', 'text', 'content', 'stdout', 'message']) {
      if (typeof record[key] === 'string') return record[key];
    }
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return '';
}

function looksLikeError(text: string): boolean {
  const value = (text || '').trim();
  if (!value) return false;
  return /^(error\b|failed\b)/i.test(value) || /exited with code/i.test(value);
}

function normalizeBlocks(content: unknown): Record<string, any>[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (Array.isArray(content)) {
    const out: Record<string, any>[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        out.push({ type: 'text', text: item });
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        out.push(item as Record<string, any>);
      }
    }
    return out;
  }
  if (content && typeof content === 'object') {
    return [content as Record<string, any>];
  }
  return [];
}

/** Cursor 注入了 <user_info> 等上下文，真实用户输入始终包裹在 <user_query> 中 */
const INJECTED_TAG_RE =
  /^\s*<(user_info|available_subagent_types|dynamic_tools|system-reminder|environment_details|attached_files|rules|skills|mcp_servers|file_contents)\b/i;
const TIMESTAMP_TAG_RE = /^\s*<timestamp>[\s\S]*?<\/timestamp>\s*/i;

function workspacePathFromText(text: string): string {
  const match = /^\s*Workspace Path:\s*(.+?)\s*$/im.exec(text || '');
  return match ? match[1].trim() : '';
}

function extractUserQuery(text: string): string {
  const raw = text || '';
  const open = /<user_query>/i.exec(raw);
  if (open) {
    const start = open.index + open[0].length;
    const rest = raw.slice(start);
    const close = /<\/user_query>/i.exec(rest);
    return (close ? rest.slice(0, close.index) : rest).trim();
  }
  const trimmed = raw.replace(TIMESTAMP_TAG_RE, '').trim();
  if (!trimmed) return '';
  // 没有 <user_query> 包裹的标签记录（<user_info>、<dynamic_tools> 等）是 CLI 注入的上下文
  if (INJECTED_TAG_RE.test(trimmed) || trimmed.startsWith('<')) return '';
  return trimmed;
}

/** 把 Cursor 的项目目录名解码成路径（编码规则：去掉开头的 /，其余非字母数字替换为 -） */
export function decodeCursorProjectDir(slug: string): string {
  const value = (slug || '').trim();
  if (!value) return '';
  const drive = /^([A-Za-z])-+(.+)$/.exec(value);
  if (drive) {
    const rest = drive[2]
      .replace(/-/g, '\\')
      .replace(/\\{2,}/g, '\\')
      .replace(/^\\+|\\+$/g, '');
    return rest ? `${drive[1]}:\\${rest}` : `${drive[1]}:\\`;
  }
  return `/${value.replace(/-/g, '/')}`;
}

// ---------------------------------------------------------------------------
// Protobuf（根 Blob）与 SQLite meta 解析
// ---------------------------------------------------------------------------

interface ProtoField {
  field: number;
  wire: number;
  varint?: number;
  bytes?: Buffer;
}

function readVarint(
  buffer: Buffer,
  state: { at: number }
): number | undefined {
  let value = 0;
  let shift = 1;
  for (let i = 0; i < 10; i++) {
    if (state.at >= buffer.length) return undefined;
    const byte = buffer[state.at++];
    value += (byte & 0x7f) * shift;
    if ((byte & 0x80) === 0) return value;
    shift *= 128;
  }
  return undefined;
}

function parseProtobufFields(buffer: Buffer): ProtoField[] {
  const out: ProtoField[] = [];
  const state = { at: 0 };
  while (state.at < buffer.length) {
    const key = readVarint(buffer, state);
    if (key === undefined) break;
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      const value = readVarint(buffer, state);
      if (value === undefined) break;
      out.push({ field, wire, varint: value });
    } else if (wire === 1) {
      if (state.at + 8 > buffer.length) break;
      state.at += 8;
      out.push({ field, wire });
    } else if (wire === 2) {
      const len = readVarint(buffer, state);
      if (len === undefined) break;
      const end = state.at + len;
      if (end > buffer.length) break;
      out.push({ field, wire, bytes: buffer.subarray(state.at, end) });
      state.at = end;
    } else if (wire === 5) {
      if (state.at + 4 > buffer.length) break;
      state.at += 4;
      out.push({ field, wire });
    } else {
      break;
    }
  }
  return out;
}

interface CursorRootFields {
  /** 根 Blob 的 repeated field 1：消息 Blob ID（32 字节，hex）按对话顺序排列 */
  messageIds: string[];
  workspaceUri?: string;
  cwd?: string;
  origin?: string;
  updatedMs?: number;
}

function decodeCursorRoot(bytes: Buffer): CursorRootFields {
  const fields: CursorRootFields = { messageIds: [] };
  for (const item of parseProtobufFields(bytes)) {
    if (
      item.field === 1 &&
      item.wire === 2 &&
      item.bytes &&
      item.bytes.length === 32
    ) {
      fields.messageIds.push(item.bytes.toString('hex'));
    } else if (item.field === 9 && item.wire === 2 && item.bytes) {
      fields.workspaceUri = item.bytes.toString('utf8');
    } else if (item.field === 21 && item.wire === 2 && item.bytes) {
      for (const nested of parseProtobufFields(item.bytes)) {
        if (nested.field === 1 && nested.wire === 2 && nested.bytes) {
          const cwd = nested.bytes.toString('utf8');
          if (cwd) {
            fields.cwd = cwd;
            break;
          }
        }
      }
    } else if (item.field === 22 && item.wire === 2 && item.bytes) {
      fields.origin = item.bytes.toString('utf8');
    } else if (item.field === 26 && item.wire === 0 && item.varint !== undefined) {
      fields.updatedMs = item.varint;
    }
  }
  return fields;
}

function fileUriToPath(uri: string): string {
  if (!uri || !uri.startsWith('file://')) return '';
  const raw = uri.slice('file://'.length);
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  // Windows file:///C:/path -> C:/path
  if (/^\/[A-Za-z]:/.test(decoded)) decoded = decoded.slice(1);
  return decoded;
}

function decodeHexBytes(text: string): Buffer | undefined {
  const clean = text.trim();
  if (
    clean.length === 0 ||
    clean.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(clean)
  ) {
    return undefined;
  }
  try {
    return Buffer.from(clean, 'hex');
  } catch {
    return undefined;
  }
}

/** meta 表的 "0" 行：可能是 hex 编码的 JSON，也可能是明文 JSON */
function parseCursorMetaRow(raw: unknown): Record<string, any> | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const text = raw.trim();
  const plain = parseJsonObject(text);
  if (plain) return plain;
  const bytes = decodeHexBytes(text);
  if (!bytes) return undefined;
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, any>)
      : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// 消息 Blob / JSONL 记录 -> 统一事件
// ---------------------------------------------------------------------------

interface MessageConversion {
  role: string;
  timestamp?: number;
  /** 真实用户输入（已剥离 <user_query> 与注入上下文）；非用户消息或注入消息为空 */
  promptText: string;
  workspacePath: string;
  events: TranscriptEvent[];
}

function userAttachmentText(block: Record<string, any>): string {
  const source =
    block.source && typeof block.source === 'object'
      ? (block.source as Record<string, any>)
      : {};
  const mediaType =
    stringValue(source.media_type) ||
    stringValue(block.media_type) ||
    stringValue(block.mime) ||
    'image';
  return t('[Image: {0}]', mediaType);
}

function filePlaceholder(block: Record<string, any>): string {
  const name =
    stringValue(block.name) ||
    stringValue(block.filename) ||
    stringValue(block.mime) ||
    'file';
  return t('[File: {0}]', name);
}

function toolResultEvent(
  block: Record<string, any>,
  fallbackToolName: string | undefined,
  timestamp: number | undefined,
  toolNames: Map<string, string>
): TranscriptEvent | undefined {
  const callId =
    stringValue(block.toolCallId) ||
    stringValue(block.tool_use_id) ||
    stringValue(block.id);
  const toolName =
    stringValue(block.toolName) ||
    (callId ? toolNames.get(callId) : '') ||
    fallbackToolName ||
    undefined;
  const raw =
    block.result !== undefined
      ? block.result
      : block.output !== undefined
        ? block.output
        : block.content !== undefined
          ? block.content
          : block.text;
  const rawText = toolOutputText(raw);
  const clean = truncate(stripAnsi(rawText.trim()), TOOL_TEXT_MAX);
  if (!clean) return undefined;
  const explicit =
    typeof block.isError === 'boolean'
      ? block.isError
      : typeof block.is_error === 'boolean'
        ? block.is_error
        : undefined;
  const isError = explicit !== undefined ? explicit : looksLikeError(clean);
  return {
    kind: 'tool-result',
    toolName,
    text: isError ? `❌ ${clean}` : clean,
    timestamp,
  };
}

function convertUserContent(
  content: unknown,
  timestamp: number | undefined,
  toolNames?: Map<string, string>
): MessageConversion {
  const blocks = normalizeBlocks(content);
  const promptParts: string[] = [];
  const attachmentParts: string[] = [];
  const events: TranscriptEvent[] = [];
  let workspacePath = '';
  for (const block of blocks) {
    const type =
      stringValue(block.type) ||
      (typeof block.text === 'string' ? 'text' : '');
    if (type === 'text') {
      const text = stringValue(block.text);
      workspacePath = workspacePath || workspacePathFromText(text);
      const query = extractUserQuery(text);
      if (query) promptParts.push(query);
    } else if (type === 'image') {
      attachmentParts.push(userAttachmentText(block));
    } else if (type === 'file' || type === 'document') {
      attachmentParts.push(filePlaceholder(block));
    } else if (type === 'tool_result' || type === 'tool-result') {
      const event = toolResultEvent(
        block,
        undefined,
        timestamp,
        toolNames ?? new Map()
      );
      if (event) events.push(event);
    }
  }
  const promptText = stripAnsi(promptParts.join('\n')).trim();
  const genuine =
    promptText && !isControlText(promptText) ? promptText : '';
  const userEvents: TranscriptEvent[] = [];
  if (genuine) {
    const parts = [genuine];
    if (attachmentParts.length > 0) parts.push(...attachmentParts);
    userEvents.push({ kind: 'user', text: parts.join('\n'), timestamp });
  }
  return {
    role: 'user',
    timestamp,
    promptText: genuine,
    workspacePath,
    events: [...userEvents, ...events],
  };
}

function convertAssistantContent(
  content: unknown,
  timestamp: number | undefined,
  toolNames: Map<string, string>
): MessageConversion {
  const blocks = normalizeBlocks(content);
  const events: TranscriptEvent[] = [];
  for (const block of blocks) {
    const type =
      stringValue(block.type) ||
      (typeof block.text === 'string' ? 'text' : '');
    if (type === 'text') {
      const text = stripAnsi(stringValue(block.text)).trim();
      if (text) {
        events.push({ kind: 'assistant', text, timestamp });
      }
    } else if (type === 'reasoning' || type === 'thinking') {
      const thinking = stringValue(block.text) || stringValue(block.thinking);
      if (thinking.trim()) {
        events.push({ kind: 'thinking', text: thinking.trim(), timestamp });
      }
    } else if (type === 'redacted-reasoning') {
      continue;
    } else if (type === 'tool-call' || type === 'tool_use') {
      const toolName =
        stringValue(block.toolName) ||
        stringValue(block.name) ||
        'tool';
      const callId =
        stringValue(block.toolCallId) ||
        stringValue(block.tool_use_id) ||
        stringValue(block.id);
      if (callId) toolNames.set(callId, toolName);
      const input =
        block.args !== undefined
          ? block.args
          : block.input !== undefined
            ? block.input
            : block.arguments;
      events.push({
        kind: 'tool',
        toolName,
        text: formatValue(input),
        timestamp,
      });
    } else if (type === 'tool-result' || type === 'tool_result') {
      const event = toolResultEvent(block, undefined, timestamp, toolNames);
      if (event) events.push(event);
    }
  }
  return {
    role: 'assistant',
    timestamp,
    promptText: '',
    workspacePath: '',
    events,
  };
}

function convertToolContent(
  obj: Record<string, any>,
  content: unknown,
  timestamp: number | undefined,
  toolNames: Map<string, string>
): MessageConversion {
  const blocks = normalizeBlocks(content);
  const events: TranscriptEvent[] = [];
  const fallbackName =
    stringValue(obj.toolName) || stringValue(obj.name) || undefined;
  for (const block of blocks) {
    const type = stringValue(block.type);
    if (
      type === 'tool-result' ||
      type === 'tool_result' ||
      block.toolCallId !== undefined ||
      block.tool_use_id !== undefined
    ) {
      const event = toolResultEvent(block, fallbackName, timestamp, toolNames);
      if (event) events.push(event);
    } else if (type === 'text' && typeof block.text === 'string') {
      const clean = truncate(stripAnsi(block.text.trim()), TOOL_TEXT_MAX);
      if (clean) {
        events.push({
          kind: 'tool-result',
          toolName: fallbackName,
          text: looksLikeError(clean) ? `❌ ${clean}` : clean,
          timestamp,
        });
      }
    }
  }
  return {
    role: 'tool',
    timestamp,
    promptText: '',
    workspacePath: '',
    events,
  };
}

function convertStoreMessage(
  obj: Record<string, any>,
  toolNames: Map<string, string>
): MessageConversion {
  const role = stringValue(obj.role);
  const timestamp = toMillis(obj.createdAt) ?? toMillis(obj.timestamp);
  if (role === 'user') {
    return convertUserContent(obj.content, timestamp, toolNames);
  }
  if (role === 'assistant') {
    return convertAssistantContent(obj.content, timestamp, toolNames);
  }
  if (role === 'tool') {
    return convertToolContent(obj, obj.content, timestamp, toolNames);
  }
  return {
    role,
    timestamp,
    promptText: '',
    workspacePath: '',
    events: [],
  };
}

// ---------------------------------------------------------------------------
// 缓存与检查结果
// ---------------------------------------------------------------------------

interface CursorStoreInspection {
  skip: boolean;
  sessionId: string;
  title: string;
  titleSource: 'history' | 'prompt' | 'id';
  cwd: string;
  createdAt?: number;
  updatedAt?: number;
  promptCount: number;
}

interface CursorTranscriptInspection {
  firstPrompt: string;
  firstUserText: string;
  promptCount: number;
  workspacePath: string;
}

async function readPromptHistory(sessionDir: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(
      await fs.promises.readFile(
        path.join(sessionDir, 'prompt_history.json'),
        'utf8'
      )
    );
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const text = collapseWhitespace(extractUserQuery(item) || item);
      if (text && !isControlText(text)) out.push(text);
    }
    return out;
  } catch {
    return [];
  }
}

class CursorAdapter implements AgentAdapter {
  readonly id = 'cursor' as const;
  readonly displayName = 'Cursor CLI';
  readonly icon = 'pulse';

  private readonly storeCache = new FileCache<CursorStoreInspection>();
  private readonly transcriptCache =
    new FileCache<CursorTranscriptInspection>();

  private resolveRoots(opts: AgentOptions): CursorRoots {
    return resolveCursorRoots(opts);
  }

  dataDir(opts: AgentOptions): string {
    return this.resolveRoots(opts).root;
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const configured = (opts.binaryPath || '').trim() || 'cursor-agent';
    let resolved = findExecutable(configured, opts.platform);
    if (!resolved && configured === 'cursor-agent') {
      // 统一安装脚本同时提供 agent 与 cursor-agent 两个命令
      resolved = findExecutable('agent', opts.platform);
    }
    const roots = this.resolveRoots(opts);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: roots.root,
      dataExists:
        pathExists(roots.chatsRoot) ||
        pathExists(roots.projectsRoot) ||
        pathExists(path.join(roots.root, 'cli-config.json')),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const root = this.resolveRoots(opts).root;
    const files: ConfigFileInfo[] = [
      {
        label: 'cli-config.json',
        description: t('User settings'),
        path: path.join(root, 'cli-config.json'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'mcp.json',
        description: t('User MCP config'),
        path: path.join(root, 'mcp.json'),
        scope: 'user',
        exists: false,
      },
    ];
    if (projectPath) {
      files.push(
        {
          label: '.cursor/cli.json',
          description: t('Project settings'),
          path: path.join(projectPath, '.cursor', 'cli.json'),
          scope: 'project',
          exists: false,
        },
        {
          label: '.cursor/mcp.json',
          description: t('Project MCP config'),
          path: path.join(projectPath, '.cursor', 'mcp.json'),
          scope: 'project',
          exists: false,
        }
      );
    }
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private openSqlite(sqlite: any, dbPath: string, readOnly: boolean): any {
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

  private readMetaRow(db: any): Record<string, any> | undefined {
    try {
      const row = db
        .prepare("SELECT value FROM meta WHERE key = '0'")
        .get() as Record<string, any> | undefined;
      return row ? parseCursorMetaRow(row.value) : undefined;
    } catch {
      return undefined;
    }
  }

  private readBlobById(db: any, id: string): Buffer | undefined {
    try {
      const row = db
        .prepare('SELECT data FROM blobs WHERE id = ?')
        .get(id) as Record<string, any> | undefined;
      return row ? blobBuffer(row.data) : undefined;
    } catch {
      return undefined;
    }
  }

  private readAllBlobs(db: any): Buffer[] {
    const out: Buffer[] = [];
    try {
      const rows = db
        .prepare('SELECT data FROM blobs ORDER BY rowid')
        .all() as Array<Record<string, any>>;
      for (const row of rows) {
        const buffer = blobBuffer(row?.data);
        if (buffer) out.push(buffer);
      }
    } catch {
      // ignore unreadable blobs table
    }
    return out;
  }

  private async storeStamp(
    storePath: string
  ): Promise<{ mtimeMs: number; size: number; totalSize: number } | undefined> {
    const storeStat = await statSafe(storePath);
    if (!storeStat) return undefined;
    const walStat = await statSafe(`${storePath}-wal`);
    const metaStat = await statSafe(
      path.join(path.dirname(storePath), 'meta.json')
    );
    const mtimeMs = Math.max(
      storeStat.mtimeMs,
      walStat?.mtimeMs ?? 0,
      metaStat?.mtimeMs ?? 0
    );
    const totalSize =
      storeStat.size + (walStat?.size ?? 0) + (metaStat?.size ?? 0);
    return { mtimeMs, size: totalSize, totalSize };
  }

  private async inspectStore(
    storePath: string,
    sessionId: string
  ): Promise<CursorStoreInspection> {
    const sessionDir = path.dirname(storePath);
    let sidecar: Record<string, any> | undefined;
    try {
      sidecar = parseJsonObject(
        await fs.promises.readFile(path.join(sessionDir, 'meta.json'), 'utf8')
      );
    } catch {
      sidecar = undefined;
    }
    if (sidecar?.isSubagent === true || sidecar?.hasConversation === false) {
      return {
        skip: true,
        sessionId,
        title: '',
        titleSource: 'id',
        cwd: '',
        promptCount: 0,
      };
    }
    const sidecarTitle = truncate(
      collapseWhitespace(stringValue(sidecar?.title)),
      TITLE_MAX
    );
    const sidecarCwd = stringValue(sidecar?.cwd).trim();
    const sidecarCreated = toMillis(sidecar?.createdAtMs);
    const sidecarUpdated = toMillis(sidecar?.updatedAtMs);

    let meta: Record<string, any> | undefined;
    let root: CursorRootFields | undefined;
    let firstPrompt = '';
    let firstUserText = '';
    let promptCount = 0;
    let workspaceFromInfo = '';
    let lastMessageMs: number | undefined;

    const sqlite = getNodeSqlite();
    if (sqlite) {
      let db: any;
      try {
        db = this.openSqlite(sqlite, storePath, true);
      } catch {
        db = undefined;
      }
      if (db) {
        try {
          meta = this.readMetaRow(db);
          const rootId = stringValue(meta?.latestRootBlobId);
          if (rootId) {
            const rootData = this.readBlobById(db, rootId);
            if (rootData) root = decodeCursorRoot(rootData);
          }
          let blobs: Buffer[] = [];
          if (root && root.messageIds.length > 0) {
            for (const id of root.messageIds) {
              const data = this.readBlobById(db, id);
              if (data) blobs.push(data);
            }
          }
          if (blobs.length === 0) blobs = this.readAllBlobs(db);
          const toolNames = new Map<string, string>();
          for (const data of blobs) {
            const parsed = parseJsonObject(data.toString('utf8'));
            if (!parsed || !stringValue(parsed.role)) continue;
            const converted = convertStoreMessage(parsed, toolNames);
            if (converted.timestamp) {
              lastMessageMs = Math.max(
                lastMessageMs ?? 0,
                converted.timestamp
              );
            }
            if (converted.workspacePath && !workspaceFromInfo) {
              workspaceFromInfo = converted.workspacePath;
            }
            if (converted.promptText) {
              promptCount += 1;
              if (!firstUserText) firstUserText = converted.promptText;
              if (!firstPrompt && isMeaningfulPrompt(converted.promptText)) {
                firstPrompt = converted.promptText;
              }
            }
          }
        } catch {
          // unreadable store: fall back to meta.json / prompt_history.json below
        } finally {
          try {
            db.close();
          } catch {
            // ignore
          }
        }
      }
    }

    if (promptCount === 0) {
      const history = await readPromptHistory(sessionDir);
      if (history.length > 0) {
        promptCount = history.length;
        if (!firstUserText) firstUserText = history[0];
        if (!firstPrompt && isMeaningfulPrompt(firstUserText)) {
          firstPrompt = firstUserText;
        }
      }
    }

    const metaName = truncate(
      collapseWhitespace(stringValue(meta?.name)),
      TITLE_MAX
    );
    const metaCwd = stringValue(meta?.workspacePath).trim();
    const rootCwd = (root?.cwd || '').trim();
    const rootUriCwd = root?.workspaceUri
      ? fileUriToPath(root.workspaceUri)
      : '';
    const named = sidecarTitle || metaName;
    const title =
      named ||
      truncate(collapseWhitespace(firstPrompt || firstUserText), TITLE_MAX);
    const titleSource: CursorStoreInspection['titleSource'] = named
      ? 'history'
      : title
        ? 'prompt'
        : 'id';
    const cwd =
      sidecarCwd || metaCwd || rootCwd || rootUriCwd || workspaceFromInfo;
    const createdAt = sidecarCreated ?? toMillis(meta?.createdAt);
    const updatedCandidates = [
      sidecarUpdated ?? 0,
      root?.updatedMs ?? 0,
      lastMessageMs ?? 0,
      createdAt ?? 0,
    ];
    const updatedAt = Math.max(...updatedCandidates);
    return {
      skip: false,
      sessionId,
      title,
      titleSource,
      cwd,
      createdAt,
      updatedAt: updatedAt > 0 ? updatedAt : undefined,
      promptCount,
    };
  }

  private async listTranscriptCandidates(
    roots: CursorRoots
  ): Promise<Array<{ sessionId: string; filePath: string; slug: string }>> {
    const out: Array<{ sessionId: string; filePath: string; slug: string }> =
      [];
    let projects: fs.Dirent[] = [];
    try {
      projects = await fs.promises.readdir(roots.projectsRoot, {
        withFileTypes: true,
      });
    } catch {
      return out;
    }
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      const transcriptsDir = path.join(
        roots.projectsRoot,
        project.name,
        'agent-transcripts'
      );
      let entries: fs.Dirent[] = [];
      try {
        entries = await fs.promises.readdir(transcriptsDir, {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isDirectory()) {
          // 嵌套布局：agent-transcripts/<会话ID>/<会话ID>.jsonl
          const file = path.join(
            transcriptsDir,
            entry.name,
            `${entry.name}.jsonl`
          );
          if (pathExists(file)) {
            out.push({
              sessionId: entry.name,
              filePath: file,
              slug: project.name,
            });
          }
        } else if (
          entry.isFile() &&
          entry.name.toLowerCase().endsWith('.jsonl')
        ) {
          // 平铺布局：agent-transcripts/<会话ID>.jsonl
          const id = entry.name.replace(/\.jsonl$/i, '');
          if (id) {
            out.push({
              sessionId: id,
              filePath: path.join(transcriptsDir, entry.name),
              slug: project.name,
            });
          }
        }
      }
    }
    return out;
  }

  private async inspectTranscript(
    file: string,
    stat: fs.Stats
  ): Promise<CursorTranscriptInspection> {
    const info: CursorTranscriptInspection = {
      firstPrompt: '',
      firstUserText: '',
      promptCount: 0,
      workspacePath: '',
    };
    const apply = (line: string, fromHead: boolean): void => {
      const record = parseJsonLine(line);
      if (!record || record.type === 'turn_ended') return;
      const role = stringValue(record.role);
      if (role !== 'user') return;
      const message =
        record.message && typeof record.message === 'object'
          ? (record.message as Record<string, any>)
          : record;
      const converted = convertUserContent(
        message.content,
        toMillis(record.timestamp)
      );
      if (converted.workspacePath && !info.workspacePath) {
        info.workspacePath = converted.workspacePath;
      }
      if (converted.promptText) {
        info.promptCount += 1;
        if (fromHead) {
          if (!info.firstUserText) info.firstUserText = converted.promptText;
          if (!info.firstPrompt && isMeaningfulPrompt(converted.promptText)) {
            info.firstPrompt = converted.promptText;
          }
        }
      }
    };
    const head = await readHeadLines(file, HEAD_BYTES);
    for (const line of head) apply(line, true);
    if (stat.size > HEAD_BYTES) {
      const tailBytes = Math.min(TAIL_BYTES, stat.size - HEAD_BYTES);
      const tail = tailBytes > 0 ? await readTailLines(file, tailBytes) : [];
      for (const line of tail) apply(line, false);
    }
    return info;
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const roots = this.resolveRoots(opts);
    const sessions: SessionInfo[] = [];
    const seen = new Set<string>();
    const validStoreKeys = new Set<string>();
    const validTranscriptKeys = new Set<string>();

    // 1. 聊天存储：~/.cursor/chats/<workspace-hash>/<session-id>/store.db
    let hashDirs: fs.Dirent[] = [];
    try {
      hashDirs = await fs.promises.readdir(roots.chatsRoot, {
        withFileTypes: true,
      });
    } catch {
      hashDirs = [];
    }
    for (const hashDir of hashDirs) {
      if (!hashDir.isDirectory()) continue;
      const workspaceDir = path.join(roots.chatsRoot, hashDir.name);
      let sessionDirs: fs.Dirent[] = [];
      try {
        sessionDirs = await fs.promises.readdir(workspaceDir, {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      for (const dir of sessionDirs) {
        if (!dir.isDirectory()) continue;
        const sessionId = dir.name;
        const storePath = path.join(workspaceDir, sessionId, STORE_FILE);
        if (!pathExists(storePath)) continue;
        const stamp = await this.storeStamp(storePath);
        if (!stamp) continue;
        let info: CursorStoreInspection;
        try {
          info = await this.storeCache.get(
            storePath,
            { mtimeMs: stamp.mtimeMs, size: stamp.size },
            () => this.inspectStore(storePath, sessionId)
          );
        } catch {
          continue;
        }
        if (!info || info.skip || seen.has(info.sessionId)) continue;
        validStoreKeys.add(storePath);
        seen.add(info.sessionId);
        sessions.push({
          agent: 'cursor',
          id: info.sessionId,
          title: info.title || shortId(info.sessionId),
          titleSource: info.titleSource,
          projectPath: info.cwd,
          filePath: storePath,
          lastActive: Math.max(
            info.updatedAt ?? 0,
            info.createdAt ?? 0,
            stamp.mtimeMs
          ),
          size: stamp.totalSize,
          promptCount: info.promptCount,
        });
      }
    }

    // 2. 转录回退：~/.cursor/projects/<project>/agent-transcripts/**/<session>.jsonl
    const candidates = await this.listTranscriptCandidates(roots);
    for (const candidate of candidates) {
      if (seen.has(candidate.sessionId)) continue;
      const stat = await statSafe(candidate.filePath);
      if (!stat || stat.size === 0) continue;
      let info: CursorTranscriptInspection;
      try {
        info = await this.transcriptCache.get(
          candidate.filePath,
          { mtimeMs: stat.mtimeMs, size: stat.size },
          () => this.inspectTranscript(candidate.filePath, stat)
        );
      } catch {
        continue;
      }
      validTranscriptKeys.add(candidate.filePath);
      seen.add(candidate.sessionId);
      const rawTitle = info.firstPrompt || info.firstUserText;
      const title = truncate(collapseWhitespace(rawTitle), TITLE_MAX);
      sessions.push({
        agent: 'cursor',
        id: candidate.sessionId,
        title: title || shortId(candidate.sessionId),
        titleSource: title ? 'prompt' : 'id',
        projectPath:
          info.workspacePath || decodeCursorProjectDir(candidate.slug),
        filePath: candidate.filePath,
        lastActive: stat.mtimeMs,
        size: stat.size,
        promptCount: info.promptCount,
      });
    }

    this.storeCache.prune(validStoreKeys);
    this.transcriptCache.prune(validTranscriptKeys);
    sessions.sort((a, b) => b.lastActive - a.lastActive);
    return sessions;
  }

  private async findTranscriptFile(
    opts: AgentOptions,
    sessionId: string
  ): Promise<string | undefined> {
    if (
      !sessionId ||
      /[\\/]/.test(sessionId) ||
      sessionId === '.' ||
      sessionId === '..'
    ) {
      return undefined;
    }
    const roots = this.resolveRoots(opts);
    let projects: fs.Dirent[] = [];
    try {
      projects = await fs.promises.readdir(roots.projectsRoot, {
        withFileTypes: true,
      });
    } catch {
      return undefined;
    }
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      const transcriptsDir = path.join(
        roots.projectsRoot,
        project.name,
        'agent-transcripts'
      );
      const nested = path.join(
        transcriptsDir,
        sessionId,
        `${sessionId}.jsonl`
      );
      if (pathExists(nested)) return nested;
      const flat = path.join(transcriptsDir, `${sessionId}.jsonl`);
      if (pathExists(flat)) return flat;
    }
    return undefined;
  }

  private readStoreTranscript(
    session: SessionInfo,
    storePath: string,
    maxEvents: number
  ): TranscriptResult | undefined {
    const sqlite = getNodeSqlite();
    if (!sqlite) return undefined;
    let db: any;
    try {
      db = this.openSqlite(sqlite, storePath, true);
    } catch {
      return undefined;
    }
    try {
      const meta = this.readMetaRow(db);
      let order: string[] = [];
      const rootId = stringValue(meta?.latestRootBlobId);
      if (rootId) {
        const rootData = this.readBlobById(db, rootId);
        if (rootData) order = decodeCursorRoot(rootData).messageIds;
      }
      const blobs: Buffer[] = [];
      if (order.length > 0) {
        for (const id of order) {
          const data = this.readBlobById(db, id);
          if (data) blobs.push(data);
        }
      }
      if (blobs.length === 0) blobs.push(...this.readAllBlobs(db));

      const events: TranscriptEvent[] = [];
      let total = 0;
      let truncated = false;
      const push = (event: TranscriptEvent): void => {
        if (!event.text && !event.toolName) return;
        events.push(event);
        total += 1;
        if (events.length > maxEvents * 2) {
          events.splice(0, events.length - maxEvents);
          truncated = true;
        }
      };
      const toolNames = new Map<string, string>();
      for (const data of blobs) {
        const parsed = parseJsonObject(data.toString('utf8'));
        if (!parsed || !stringValue(parsed.role)) continue;
        const converted = convertStoreMessage(parsed, toolNames);
        for (const event of converted.events) push(event);
      }
      if (events.length === 0) return undefined;
      if (events.length > maxEvents) {
        events.splice(0, events.length - maxEvents);
        truncated = true;
      }
      return { title: session.title, events, total, truncated };
    } catch {
      return undefined;
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  private async readJsonlTranscript(
    session: SessionInfo,
    file: string,
    maxEvents: number
  ): Promise<TranscriptResult> {
    const events: TranscriptEvent[] = [];
    let total = 0;
    let truncated = false;
    const push = (event: TranscriptEvent): void => {
      if (!event.text && !event.toolName) return;
      events.push(event);
      total += 1;
      if (events.length > maxEvents * 2) {
        events.splice(0, events.length - maxEvents);
        truncated = true;
      }
    };
    const toolNames = new Map<string, string>();
    await readJsonlLines(file, (line) => {
      const record = parseJsonLine(line);
      if (!record || record.type === 'turn_ended') return;
      const message =
        record.message && typeof record.message === 'object'
          ? (record.message as Record<string, any>)
          : record;
      const recordType = stringValue(record.type);
      const role =
        stringValue(record.role) ||
        (recordType === 'user' || recordType === 'assistant'
          ? recordType
          : stringValue(message.role));
      const timestamp =
        toMillis(record.timestamp) ?? toMillis(message.timestamp);
      let converted: MessageConversion | undefined;
      if (role === 'user') {
        converted = convertUserContent(message.content, timestamp, toolNames);
      } else if (role === 'assistant') {
        converted = convertAssistantContent(
          message.content,
          timestamp,
          toolNames
        );
      } else if (role === 'tool') {
        converted = convertToolContent(
          message,
          message.content,
          timestamp,
          toolNames
        );
      }
      if (!converted) return;
      for (const event of converted.events) push(event);
    });
    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
      truncated = true;
    }
    return { title: session.title, events, total, truncated };
  }

  async readTranscript(
    session: SessionInfo,
    opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult> {
    const filePath = session.filePath || '';
    const isStore =
      path.basename(filePath).toLowerCase() === STORE_FILE && pathExists(filePath);
    if (isStore) {
      const sqlite = getNodeSqlite();
      if (!sqlite) {
        const fallback = await this.findTranscriptFile(opts, session.id);
        if (fallback) return this.readJsonlTranscript(session, fallback, maxEvents);
        throw new Error(
          t('Cursor CLI SQLite storage requires the node:sqlite runtime.')
        );
      }
      const fromStore = this.readStoreTranscript(session, filePath, maxEvents);
      if (fromStore) return fromStore;
    }
    const transcriptFile =
      !isStore && filePath && pathExists(filePath)
        ? filePath
        : await this.findTranscriptFile(opts, session.id);
    if (transcriptFile) {
      return this.readJsonlTranscript(session, transcriptFile, maxEvents);
    }
    if (isStore) {
      return { title: session.title, events: [], total: 0, truncated: false };
    }
    throw new Error(
      t(
        'The transcript file for this session could not be found. It may have been deleted.'
      )
    );
  }

  private isSafeSessionId(sessionId: string): boolean {
    return Boolean(sessionId) && !/[\\/]/.test(sessionId) &&
      sessionId !== '.' &&
      sessionId !== '..';
  }

  private async removeStoreCopies(
    roots: CursorRoots,
    sessionId: string,
    preferredPath?: string
  ): Promise<void> {
    if (!this.isSafeSessionId(sessionId)) return;
    const chatsRoot = path.resolve(roots.chatsRoot);
    const dirs = new Set<string>();
    if (preferredPath && path.basename(preferredPath).toLowerCase() === STORE_FILE) {
      const dir = path.resolve(path.dirname(preferredPath));
      const rel = path.relative(chatsRoot, dir);
      const segments = rel.split(path.sep).filter(Boolean);
      if (
        rel &&
        !rel.startsWith('..') &&
        !path.isAbsolute(rel) &&
        segments.length === 2 &&
        segments[1] === sessionId
      ) {
        dirs.add(dir);
      }
    }
    try {
      const hashes = await fs.promises.readdir(chatsRoot, {
        withFileTypes: true,
      });
      for (const hash of hashes) {
        if (!hash.isDirectory()) continue;
        const dir = path.join(chatsRoot, hash.name, sessionId);
        if (pathExists(path.join(dir, STORE_FILE))) {
          dirs.add(path.resolve(dir));
        }
      }
    } catch {
      // chats root absent
    }
    for (const dir of dirs) {
      await fs.promises.rm(dir, { recursive: true, force: true });
      this.storeCache.delete(path.join(dir, STORE_FILE));
    }
  }

  private async removeTranscriptCopies(
    roots: CursorRoots,
    sessionId: string,
    preferredPath?: string
  ): Promise<void> {
    if (!this.isSafeSessionId(sessionId)) return;
    const projectsRoot = path.resolve(roots.projectsRoot);
    const files = new Set<string>();
    if (preferredPath && preferredPath.toLowerCase().endsWith('.jsonl')) {
      files.add(path.resolve(preferredPath));
    }
    try {
      const projects = await fs.promises.readdir(projectsRoot, {
        withFileTypes: true,
      });
      for (const project of projects) {
        if (!project.isDirectory()) continue;
        const transcriptsDir = path.join(
          projectsRoot,
          project.name,
          'agent-transcripts'
        );
        const nested = path.join(transcriptsDir, sessionId, `${sessionId}.jsonl`);
        if (pathExists(nested)) files.add(path.resolve(nested));
        const flat = path.join(transcriptsDir, `${sessionId}.jsonl`);
        if (pathExists(flat)) files.add(path.resolve(flat));
      }
    } catch {
      // projects root absent
    }
    for (const file of files) {
      const rel = path.relative(projectsRoot, file);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const dir = path.dirname(file);
      const base = path.basename(file);
      const isNested =
        path.basename(dir) === sessionId &&
        path.basename(path.dirname(dir)) === 'agent-transcripts' &&
        base.toLowerCase() === `${sessionId.toLowerCase()}.jsonl`;
      if (isNested) {
        // 同时清理该会话目录下的 subagents 子目录
        await fs.promises.rm(dir, { recursive: true, force: true });
      } else {
        await fs.promises.rm(file, { force: true });
      }
      this.transcriptCache.delete(file);
    }
  }

  async deleteSession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    const roots = this.resolveRoots(opts);
    const filePath = session.filePath || '';
    const isStore = path.basename(filePath).toLowerCase() === STORE_FILE;
    await this.removeStoreCopies(
      roots,
      session.id,
      isStore ? filePath : undefined
    );
    await this.removeTranscriptCopies(
      roots,
      session.id,
      !isStore && filePath ? filePath : undefined
    );
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'cursor-agent').trim() || 'cursor-agent';
    return {
      command,
      args: ['--resume', session.id, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'cursor-agent').trim() || 'cursor-agent';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt.trim());
    return { command, args };
  }

  invalidateCaches(): void {
    this.storeCache.clear();
    this.transcriptCache.clear();
  }
}

export const cursorAdapter: AgentAdapter = new CursorAdapter();
