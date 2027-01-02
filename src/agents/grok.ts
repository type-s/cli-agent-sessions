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
const HOST_NAMES = ['agent-host', 'agent-host-daemon'] as const;
/** SHA-256 of the empty byte string: Grok uses it as the root blob of an empty session */
const EMPTY_BLOB_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export interface GrokRoots {
  /** Grok home directory: contains sessions/, agent-host/, agent-host-daemon/, config.toml */
  root: string;
  /** Grok 1.x classic sessions: <root>/sessions/<percent-encoded-cwd>/<uuid>/ */
  sessionsRoot: string;
  /** Grok 2.0 agent-host roots: <root>/agent-host and <root>/agent-host-daemon */
  hostRoots: string[];
}

export function resolveGrokRoots(opts: AgentOptions): GrokRoots {
  const override = expandHome(opts.dataDirOverride || '', opts.homeDir).trim();
  const envRoot = (process.env.GROK_HOME || '').trim();
  let root: string;
  if (override) {
    root = override;
  } else if (envRoot) {
    root = expandHome(envRoot, opts.homeDir);
  } else {
    root = path.join(opts.homeDir, '.grok');
  }
  return {
    root,
    sessionsRoot: path.join(root, 'sessions'),
    hostRoots: HOST_NAMES.map((name) => path.join(root, name)),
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

async function readJsonFile(file: string): Promise<Record<string, any> | undefined> {
  try {
    return parseJsonObject(await fs.promises.readFile(file, 'utf8'));
  } catch {
    return undefined;
  }
}

async function readTrimmedText(file: string): Promise<string> {
  try {
    const raw = (await fs.promises.readFile(file, 'utf8')).trim();
    if (!raw) return '';
    if (raw.startsWith('"')) {
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === 'string') return parsed.trim();
      } catch {
        // keep raw text
      }
    }
    return raw;
  } catch {
    return '';
  }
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

/** Grok's chat_history stores tool arguments as a JSON string; pretty-print when possible */
function formatToolArguments(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return truncate(JSON.stringify(JSON.parse(trimmed), null, 2), TOOL_INPUT_MAX);
      } catch {
        // keep raw text when it is not valid JSON
      }
    }
    return truncate(raw, TOOL_INPUT_MAX);
  }
  return formatValue(raw);
}

function toolOutputText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item && typeof item === 'object') {
          const block = item as Record<string, any>;
          if (typeof block.text === 'string') return block.text;
          if (typeof block.content === 'string') return block.content;
        }
        return toolOutputText(item);
      })
      .filter(Boolean)
      .join('\n');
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

/** Grok 注入的上下文包装（真实用户输入包裹在 <user_query> 中） */
const INJECTED_TAG_RE =
  /^\s*<(user_info|system_reminder|system-reminder|available_subagent_types|dynamic_tools|environment_details|attached_files|manually_attached_skills|agent_skills|rules|skills|mcp_servers|file_contents)\b/i;
const INJECTED_PREFIX_RE = /^\s*\[Previous conversation summary\]/i;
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
  if (
    INJECTED_TAG_RE.test(trimmed) ||
    INJECTED_PREFIX_RE.test(trimmed) ||
    trimmed.startsWith('<')
  ) {
    return '';
  }
  return trimmed;
}

/** RFC 3339 时间戳（可能带纳秒小数）→ epoch ms */
function parseIsoMillis(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const normalized = text.replace(/(\.\d{3})\d+/, '$1');
  return toMillis(normalized);
}

/** Grok 1.x 项目目录名：绝对 cwd 的 UTF-8 字节 percent-encode（RFC 3986 unreserved 保留） */
function decodeGrokEncodedCwd(name: string): string {
  if (!name || !name.includes('%')) return '';
  try {
    const decoded = decodeURIComponent(name);
    return decoded && (decoded.startsWith('/') || /^[A-Za-z]:[\\/]/.test(decoded))
      ? decoded
      : '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Protobuf（agent-host 根 Blob）解析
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

interface GrokRootFields {
  messageIds: string[];
  workspaceUri?: string;
  cwd?: string;
  updatedMs?: number;
}

function decodeGrokRoot(bytes: Buffer): GrokRootFields {
  const fields: GrokRootFields = { messageIds: [] };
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
  if (/^\/[A-Za-z]:/.test(decoded)) decoded = decoded.slice(1);
  return decoded;
}

// ---------------------------------------------------------------------------
// 消息转换（agent-host SQLite Blob 与 JSONL 转录共用）
// ---------------------------------------------------------------------------

interface MessageConversion {
  role: string;
  timestamp?: number;
  promptText: string;
  workspacePath: string;
  events: TranscriptEvent[];
}

function imagePlaceholder(block: Record<string, any>): string {
  const source =
    block.source && typeof block.source === 'object'
      ? (block.source as Record<string, any>)
      : {};
  const mediaType =
    stringValue(source.media_type) ||
    stringValue(block.media_type) ||
    stringValue(block.mimeType) ||
    stringValue(block.mime_type) ||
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
    stringValue(block.tool_call_id) ||
    stringValue(block.tool_use_id) ||
    stringValue(block.id);
  const toolName =
    stringValue(block.toolName) ||
    stringValue(block.name) ||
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
  const clean = truncate(stripAnsi(toolOutputText(raw).trim()), TOOL_TEXT_MAX);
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
    timestamp,
    text: isError ? `❌ ${clean}` : clean,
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
      attachmentParts.push(imagePlaceholder(block));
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
  const genuine = promptText && !isControlText(promptText) ? promptText : '';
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
      if (text) events.push({ kind: 'assistant', text, timestamp });
    } else if (type === 'reasoning' || type === 'thinking') {
      const thinking = stringValue(block.text) || stringValue(block.thinking);
      if (thinking.trim()) {
        events.push({ kind: 'thinking', text: thinking.trim(), timestamp });
      }
    } else if (type === 'redacted-reasoning') {
      continue;
    } else if (type === 'tool-call' || type === 'tool_use') {
      const toolName =
        stringValue(block.toolName) || stringValue(block.name) || 'tool';
      const callId =
        stringValue(block.toolCallId) ||
        stringValue(block.tool_call_id) ||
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
        text: formatToolArguments(input),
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
      block.tool_call_id !== undefined ||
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
// Grok 1.x chat_history.jsonl / updates.jsonl 转换
// ---------------------------------------------------------------------------

function convertClassicChatRecord(
  record: Record<string, any>,
  toolNames: Map<string, string>
): MessageConversion {
  const type = stringValue(record.type);
  if (type === 'user') {
    const synthetic =
      record.synthetic_reason !== undefined &&
      record.synthetic_reason !== null &&
      record.synthetic_reason !== '' &&
      record.synthetic_reason !== false;
    const blocks = normalizeBlocks(record.content);
    const promptParts: string[] = [];
    const attachments: string[] = [];
    let workspacePath = '';
    for (const block of blocks) {
      const blockType =
        stringValue(block.type) ||
        (typeof block.text === 'string' ? 'text' : '');
      if (blockType === 'text') {
        const text = stringValue(block.text);
        workspacePath = workspacePath || workspacePathFromText(text);
        const query = extractUserQuery(text);
        if (query) promptParts.push(query);
      } else if (blockType === 'image') {
        attachments.push(imagePlaceholder(block));
      } else if (blockType === 'file' || blockType === 'document') {
        attachments.push(filePlaceholder(block));
      }
    }
    const promptText = synthetic
      ? ''
      : stripAnsi(promptParts.join('\n')).trim();
    const genuine =
      promptText && !isControlText(promptText) ? promptText : '';
    const events: TranscriptEvent[] = [];
    if (genuine) {
      const parts = [genuine];
      if (attachments.length > 0) parts.push(...attachments);
      events.push({ kind: 'user', text: parts.join('\n') });
    }
    return {
      role: 'user',
      promptText: genuine,
      workspacePath,
      events,
    };
  }
  if (type === 'reasoning') {
    const parts: string[] = [];
    if (Array.isArray(record.summary)) {
      for (const item of record.summary) {
        if (!item || typeof item !== 'object') continue;
        const text = stringValue((item as Record<string, any>).text);
        if (text.trim()) parts.push(text.trim());
      }
    }
    if (parts.length === 0 && record.content !== undefined) {
      const fallback = toolOutputText(record.content).trim();
      if (fallback) parts.push(fallback);
    }
    const text = parts.join('\n').trim();
    return {
      role: 'reasoning',
      promptText: '',
      workspacePath: '',
      events: text ? [{ kind: 'thinking', text }] : [],
    };
  }
  if (type === 'assistant') {
    const events: TranscriptEvent[] = [];
    let text = '';
    if (typeof record.content === 'string') {
      text = stripAnsi(record.content).trim();
    } else if (record.content !== undefined && record.content !== null) {
      const blocks = normalizeBlocks(record.content);
      const parts: string[] = [];
      for (const block of blocks) {
        const blockType =
          stringValue(block.type) ||
          (typeof block.text === 'string' ? 'text' : '');
        if (blockType !== 'text') continue;
        const piece = stripAnsi(stringValue(block.text)).trim();
        if (piece) parts.push(piece);
      }
      text = parts.join('\n').trim();
    }
    if (text) events.push({ kind: 'assistant', text });
    const calls = Array.isArray(record.tool_calls)
      ? record.tool_calls
      : Array.isArray(record.toolCalls)
        ? record.toolCalls
        : [];
    for (const rawCall of calls) {
      if (!rawCall || typeof rawCall !== 'object') continue;
      const call = rawCall as Record<string, any>;
      const fn =
        call.function && typeof call.function === 'object'
          ? (call.function as Record<string, any>)
          : undefined;
      const toolName =
        stringValue(call.name) || stringValue(fn?.name) || 'tool';
      const id =
        stringValue(call.id) ||
        stringValue(call.toolCallId) ||
        stringValue(call.tool_call_id);
      if (id) toolNames.set(id, toolName);
      const argsRaw =
        call.arguments !== undefined
          ? call.arguments
          : call.args !== undefined
            ? call.args
            : call.input !== undefined
              ? call.input
              : fn?.arguments;
      events.push({
        kind: 'tool',
        toolName,
        text: formatToolArguments(argsRaw),
      });
    }
    return { role: 'assistant', promptText: '', workspacePath: '', events };
  }
  if (type === 'tool_result') {
    const id =
      stringValue(record.tool_call_id) ||
      stringValue(record.toolCallId) ||
      stringValue(record.tool_use_id);
    const toolName =
      stringValue(record.toolName) ||
      stringValue(record.name) ||
      (id ? toolNames.get(id) : '') ||
      undefined;
    const raw =
      record.content !== undefined
        ? record.content
        : record.result !== undefined
          ? record.result
          : record.output;
    const output = truncate(stripAnsi(toolOutputText(raw).trim()), TOOL_TEXT_MAX);
    if (!output) {
      return { role: 'tool', promptText: '', workspacePath: '', events: [] };
    }
    const explicit =
      typeof record.is_error === 'boolean'
        ? record.is_error
        : typeof record.isError === 'boolean'
          ? record.isError
          : undefined;
    const isError = explicit !== undefined ? explicit : looksLikeError(output);
    return {
      role: 'tool',
      promptText: '',
      workspacePath: '',
      events: [
        {
          kind: 'tool-result',
          toolName,
          text: isError ? `❌ ${output}` : output,
        },
      ],
    };
  }
  return { role: type || 'system', promptText: '', workspacePath: '', events: [] };
}

interface UpdatesParserState {
  pending: Array<{ kind: 'user' | 'assistant' | 'thinking'; text: string }>;
  toolNames: Map<string, string>;
  events: TranscriptEvent[];
}

function appendPending(
  state: UpdatesParserState,
  kind: 'user' | 'assistant' | 'thinking',
  text: string
): void {
  if (!text) return;
  const last = state.pending[state.pending.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    state.pending.push({ kind, text });
  }
}

function flushUpdatesPending(state: UpdatesParserState): void {
  for (const item of state.pending) {
    if (item.kind === 'user') {
      const query = extractUserQuery(item.text);
      if (query && !isControlText(query)) {
        state.events.push({ kind: 'user', text: stripAnsi(query).trim() });
      }
    } else if (item.kind === 'thinking') {
      const text = item.text.trim();
      if (text) state.events.push({ kind: 'thinking', text });
    } else {
      const text = stripAnsi(item.text).trim();
      if (text) state.events.push({ kind: 'assistant', text });
    }
  }
  state.pending = [];
}

function updateChunkText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((item) => updateChunkText(item)).join('');
  }
  if (content && typeof content === 'object') {
    const record = content as Record<string, any>;
    if (typeof record.text === 'string') return record.text;
    if (record.content !== undefined) return updateChunkText(record.content);
  }
  return '';
}

function applyUpdateRecord(
  record: Record<string, any>,
  state: UpdatesParserState
): void {
  const params =
    record.params && typeof record.params === 'object'
      ? (record.params as Record<string, any>)
      : undefined;
  const update =
    params && params.update && typeof params.update === 'object'
      ? (params.update as Record<string, any>)
      : undefined;
  if (!update) return;
  const type = stringValue(update.sessionUpdate);
  if (type === 'user_message_chunk') {
    appendPending(
      state,
      'user',
      updateChunkText(update.content) || stringValue(update.text)
    );
    return;
  }
  if (type === 'agent_message_chunk') {
    appendPending(
      state,
      'assistant',
      updateChunkText(update.content) || stringValue(update.text)
    );
    return;
  }
  if (type === 'agent_thought_chunk') {
    appendPending(
      state,
      'thinking',
      updateChunkText(update.content) || stringValue(update.text)
    );
    return;
  }
  if (type === 'tool_call') {
    flushUpdatesPending(state);
    const id =
      stringValue(update.toolCallId) ||
      stringValue(update.tool_call_id) ||
      stringValue(update.id);
    const toolName =
      stringValue(update.title) ||
      stringValue(update.name) ||
      stringValue(update.kind) ||
      'tool';
    if (id) state.toolNames.set(id, toolName);
    const input =
      update.rawInput !== undefined
        ? update.rawInput
        : update.input !== undefined
          ? update.input
          : update.args;
    state.events.push({
      kind: 'tool',
      toolName,
      text: formatToolArguments(input),
    });
    return;
  }
  if (type === 'tool_call_update') {
    flushUpdatesPending(state);
    const id =
      stringValue(update.toolCallId) ||
      stringValue(update.tool_call_id) ||
      stringValue(update.id);
    const status = stringValue(update.status).toLowerCase();
    if (status && status !== 'completed' && status !== 'failed' && status !== 'error') {
      return;
    }
    const raw =
      update.content !== undefined
        ? update.content
        : update.rawOutput !== undefined
          ? update.rawOutput
          : update.output !== undefined
            ? update.output
            : update.result !== undefined
              ? update.result
              : update.error;
    const output = truncate(stripAnsi(toolOutputText(raw).trim()), TOOL_TEXT_MAX);
    if (!output) return;
    const toolName =
      stringValue(update.title) ||
      stringValue(update.name) ||
      (id ? state.toolNames.get(id) : '') ||
      undefined;
    const isError =
      status === 'failed' || status === 'error' || update.isError === true;
    state.events.push({
      kind: 'tool-result',
      toolName,
      text: isError ? `❌ ${output}` : output,
    });
    return;
  }
  if (type === 'turn_completed') {
    flushUpdatesPending(state);
  }
}

// ---------------------------------------------------------------------------
// 检查结果 / 缓存
// ---------------------------------------------------------------------------

interface GrokClassicInspection {
  skip: boolean;
  title: string;
  titleSource: 'custom' | 'ai' | 'summary' | 'prompt' | 'id';
  cwd: string;
  createdAt?: number;
  updatedAt?: number;
  promptCount: number;
}

interface GrokHostInspection {
  skip: boolean;
  sessionId: string;
  title: string;
  titleSource: 'custom' | 'history' | 'prompt' | 'id';
  cwd: string;
  createdAt?: number;
  updatedAt?: number;
  promptCount: number;
}

interface GrokTranscriptInspection {
  firstPrompt: string;
  firstUserText: string;
  promptCount: number;
  workspacePath: string;
}

interface HostTranscriptScan {
  candidates: Array<{ sessionId: string; filePath: string }>;
  subagentIds: Set<string>;
}

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

class GrokAdapter implements AgentAdapter {
  readonly id = 'grok' as const;
  readonly displayName = 'Grok CLI';
  readonly icon = 'flame';

  private readonly classicCache = new FileCache<GrokClassicInspection>();
  private readonly hostCache = new FileCache<GrokHostInspection>();
  private readonly transcriptCache = new FileCache<GrokTranscriptInspection>();

  private resolveRoots(opts: AgentOptions): GrokRoots {
    return resolveGrokRoots(opts);
  }

  dataDir(opts: AgentOptions): string {
    return this.resolveRoots(opts).root;
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const configured = (opts.binaryPath || '').trim() || 'grok';
    const resolved = findExecutable(configured, opts.platform);
    const roots = this.resolveRoots(opts);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: roots.root,
      dataExists:
        pathExists(roots.root) ||
        pathExists(roots.sessionsRoot) ||
        roots.hostRoots.some((root) => pathExists(root)),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const root = this.resolveRoots(opts).root;
    const files: ConfigFileInfo[] = [
      {
        label: 'config.toml',
        description: t('User settings'),
        path: path.join(root, 'config.toml'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'sandbox.toml',
        description: t('Sandbox profiles'),
        path: path.join(root, 'sandbox.toml'),
        scope: 'user',
        exists: false,
      },
    ];
    if (projectPath) {
      files.push(
        {
          label: '.grok/config.toml',
          description: t('Project settings'),
          path: path.join(projectPath, '.grok', 'config.toml'),
          scope: 'project',
          exists: false,
        },
        {
          label: '.grok/sandbox.toml',
          description: t('Sandbox profiles'),
          path: path.join(projectPath, '.grok', 'sandbox.toml'),
          scope: 'project',
          exists: false,
        }
      );
    }
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  // ---- SQLite 辅助 ----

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

  private readKvBlob(db: any, key: string): Buffer | undefined {
    try {
      const row = db
        .prepare('SELECT value FROM cursorDiskKV WHERE key = ?')
        .get(key) as Record<string, any> | undefined;
      return row ? blobBuffer(row.value) : undefined;
    } catch {
      return undefined;
    }
  }

  private readManifestRootId(db: any): string {
    try {
      const row = db
        .prepare(
          "SELECT value FROM ItemTable WHERE key = 'agentHost:sessionManifest'"
        )
        .get() as Record<string, any> | undefined;
      if (!row) return '';
      const buffer = blobBuffer(row.value);
      const text = buffer ? buffer.toString('utf8') : stringValue(row.value);
      const manifest = parseJsonObject(text);
      return (
        stringValue(manifest?.latestRootBlobIdHex) ||
        stringValue(manifest?.latestRootBlobId)
      );
    } catch {
      return '';
    }
  }

  private readAllKvBlobs(db: any): Buffer[] {
    const out: Buffer[] = [];
    try {
      const rows = db
        .prepare(
          "SELECT value FROM cursorDiskKV WHERE key LIKE 'agentKv:blob:%' ORDER BY rowid"
        )
        .all() as Array<Record<string, any>>;
      for (const row of rows) {
        const buffer = blobBuffer(row?.value);
        if (buffer) out.push(buffer);
      }
    } catch {
      // ignore unreadable tables
    }
    return out;
  }

  // ---- 2.0 agent-host 会话存储检查 ----

  private async inspectHostSession(
    sessionDir: string,
    sessionId: string
  ): Promise<GrokHostInspection> {
    const meta = (await readJsonFile(path.join(sessionDir, 'meta.json'))) ?? {};
    if (meta.isArchived === true) {
      return {
        skip: true,
        sessionId,
        title: '',
        titleSource: 'id',
        cwd: '',
        promptCount: 0,
      };
    }
    const manualTitle = truncate(
      collapseWhitespace(await readTrimmedText(path.join(sessionDir, 'grok-manual-title'))),
      TITLE_MAX
    );
    const metaTitle = truncate(
      collapseWhitespace(stringValue(meta.title)),
      TITLE_MAX
    );
    const lastActiveFile = parseIsoMillis(
      await readTrimmedText(path.join(sessionDir, 'grok-last-active-at'))
    );
    const workspacePaths = Array.isArray(meta.workspacePaths)
      ? meta.workspacePaths
      : typeof meta.workspacePaths === 'string'
        ? [meta.workspacePaths]
        : [];
    const metaCwd = workspacePaths
      .map((item: unknown) => stringValue(item).trim())
      .find((item: string) => Boolean(item)) || '';

    let rootId =
      stringValue(meta.latestRootBlobIdHex).trim() ||
      stringValue(meta.latestRootBlobId).trim();
    let root: GrokRootFields | undefined;
    let firstPrompt = '';
    let firstUserText = '';
    let promptCount = 0;
    let workspaceFromInfo = '';
    let lastMessageMs: number | undefined;
    let storeReadable = false;

    const dbPath = path.join(sessionDir, 'session.sqlite');
    const sqlite = getNodeSqlite();
    if (sqlite && pathExists(dbPath)) {
      let db: any;
      try {
        db = this.openSqlite(sqlite, dbPath, true);
      } catch {
        db = undefined;
      }
      if (db) {
        try {
          storeReadable = true;
          if (!rootId) rootId = this.readManifestRootId(db);
          const emptyRoot = !rootId || rootId === EMPTY_BLOB_SHA256;
          let blobs: Buffer[] = [];
          if (!emptyRoot) {
            const rootBuffer = this.readKvBlob(db, `agentKv:blob:${rootId}`);
            if (rootBuffer) root = decodeGrokRoot(rootBuffer);
            if (root && root.messageIds.length > 0) {
              for (const id of root.messageIds) {
                const blob = this.readKvBlob(db, `agentKv:blob:${id}`);
                if (blob) blobs.push(blob);
              }
            }
          }
          if (blobs.length === 0) blobs = this.readAllKvBlobs(db);
          const toolNames = new Map<string, string>();
          for (const blob of blobs) {
            const parsed = parseJsonObject(blob.toString('utf8'));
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
          // unreadable store: keep whatever meta.json provided
        } finally {
          try {
            db.close();
          } catch {
            // ignore
          }
        }
      }
    }

    const emptyRoot = !rootId || rootId === EMPTY_BLOB_SHA256;
    // 空会话（root 为空 blob 且无消息）或完全无法确认是否为空时不列出
    let skip = false;
    if (emptyRoot && promptCount === 0) {
      skip = true;
    } else if (!rootId && !storeReadable && promptCount === 0) {
      skip = true;
    }
    if (skip) {
      return {
        skip: true,
        sessionId,
        title: '',
        titleSource: 'id',
        cwd: '',
        promptCount: 0,
      };
    }

    const promptTitle = truncate(
      collapseWhitespace(firstPrompt || firstUserText),
      TITLE_MAX
    );
    const title = manualTitle || metaTitle || promptTitle;
    const titleSource: GrokHostInspection['titleSource'] = manualTitle
      ? 'custom'
      : metaTitle
        ? 'history'
        : promptTitle
          ? 'prompt'
          : 'id';
    const rootCwd = (root?.cwd || '').trim();
    const rootUriCwd = root?.workspaceUri
      ? fileUriToPath(root.workspaceUri)
      : '';
    const cwd = metaCwd || rootCwd || rootUriCwd || workspaceFromInfo;
    const createdAt =
      toMillis(meta.createdAtMs) ?? toMillis(meta.createdAt);
    const updatedAt = Math.max(
      toMillis(meta.updatedAtMs) ?? 0,
      lastActiveFile ?? 0,
      root?.updatedMs ?? 0,
      lastMessageMs ?? 0,
      createdAt ?? 0
    );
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

  // ---- 1.x 经典会话检查 ----

  private async inspectClassicSession(
    sessionDir: string,
    groupName: string
  ): Promise<GrokClassicInspection> {
    const summary = (await readJsonFile(path.join(sessionDir, 'summary.json'))) ?? {};
    const kind = stringValue(summary.session_kind).toLowerCase();
    if (kind.startsWith('subagent')) {
      return {
        skip: true,
        title: '',
        titleSource: 'id',
        cwd: '',
        promptCount: 0,
      };
    }
    const chatFile = path.join(sessionDir, 'chat_history.jsonl');
    const chatStat = await statSafe(chatFile);
    let firstPrompt = '';
    let firstUserText = '';
    let promptCount = 0;
    let workspaceFromInfo = '';
    if (chatStat && chatStat.size > 0) {
      const toolNames = new Map<string, string>();
      const apply = (line: string, fromHead: boolean): void => {
        const record = parseJsonLine(line);
        if (!record) return;
        const converted = convertClassicChatRecord(record, toolNames);
        if (converted.workspacePath && !workspaceFromInfo) {
          workspaceFromInfo = converted.workspacePath;
        }
        if (converted.promptText) {
          promptCount += 1;
          if (fromHead) {
            if (!firstUserText) firstUserText = converted.promptText;
            if (!firstPrompt && isMeaningfulPrompt(converted.promptText)) {
              firstPrompt = converted.promptText;
            }
          }
        }
      };
      const head = await readHeadLines(chatFile, HEAD_BYTES);
      for (const line of head) apply(line, true);
      if (chatStat.size > HEAD_BYTES) {
        const tailBytes = Math.min(TAIL_BYTES, chatStat.size - HEAD_BYTES);
        const tail = tailBytes > 0 ? await readTailLines(chatFile, tailBytes) : [];
        for (const line of tail) apply(line, false);
      }
    }

    const generated = truncate(
      collapseWhitespace(
        stringValue(summary.generated_title) || stringValue(summary.title)
      ),
      TITLE_MAX
    );
    const manual = summary.title_is_manual === true;
    const sessionSummary = truncate(
      collapseWhitespace(stringValue(summary.session_summary)),
      TITLE_MAX
    );
    const promptTitle = truncate(
      collapseWhitespace(firstPrompt || firstUserText),
      TITLE_MAX
    );
    let title = '';
    let titleSource: GrokClassicInspection['titleSource'] = 'id';
    if (generated) {
      title = generated;
      titleSource = manual ? 'custom' : 'ai';
    } else if (sessionSummary) {
      title = sessionSummary;
      titleSource = 'summary';
    } else if (promptTitle) {
      title = promptTitle;
      titleSource = 'prompt';
    }
    const info =
      summary.info && typeof summary.info === 'object'
        ? (summary.info as Record<string, any>)
        : {};
    const summaryCwd = stringValue(info.cwd).trim();
    const groupDir = path.dirname(sessionDir);
    let sidecarCwd = '';
    for (const candidate of [
      path.join(groupDir, '.cwd'),
      path.join(path.dirname(groupDir), `${groupName}.cwd`),
    ]) {
      if (!pathExists(candidate)) continue;
      const value = await readTrimmedText(candidate);
      if (value) {
        sidecarCwd = value;
        break;
      }
    }
    const cwd =
      summaryCwd ||
      sidecarCwd ||
      workspaceFromInfo ||
      decodeGrokEncodedCwd(groupName);
    const createdAt =
      parseIsoMillis(summary.created_at) ?? toMillis(summary.createdAt);
    const updatedAt = Math.max(
      parseIsoMillis(summary.updated_at) ?? 0,
      parseIsoMillis(summary.last_active_at) ?? 0,
      createdAt ?? 0
    );
    return {
      skip: false,
      title,
      titleSource,
      cwd,
      createdAt,
      updatedAt: updatedAt > 0 ? updatedAt : undefined,
      promptCount,
    };
  }

  private async inspectTranscript(
    file: string,
    stat: fs.Stats
  ): Promise<GrokTranscriptInspection> {
    const info: GrokTranscriptInspection = {
      firstPrompt: '',
      firstUserText: '',
      promptCount: 0,
      workspacePath: '',
    };
    const apply = (line: string, fromHead: boolean): void => {
      const record = parseJsonLine(line);
      if (!record) return;
      const role =
        stringValue(record.role) ||
        (stringValue(record.type) === 'user' ||
        stringValue(record.type) === 'assistant'
          ? stringValue(record.type)
          : '');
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

  // ---- agent-host 转录与子代理识别 ----

  private async collectSubagentIds(dir: string): Promise<string[]> {
    const subDir = path.join(dir, 'subagents');
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(subDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const ids: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        ids.push(entry.name.replace(/\.jsonl$/i, ''));
      } else if (
        entry.isDirectory() &&
        pathExists(path.join(subDir, entry.name, `${entry.name}.jsonl`))
      ) {
        ids.push(entry.name);
      }
    }
    return ids;
  }

  private async scanHostTranscripts(
    hostRoot: string
  ): Promise<HostTranscriptScan> {
    const out: HostTranscriptScan = {
      candidates: [],
      subagentIds: new Set<string>(),
    };
    const projectsRoot = path.join(hostRoot, 'projects');
    let projects: fs.Dirent[] = [];
    try {
      projects = await fs.promises.readdir(projectsRoot, {
        withFileTypes: true,
      });
    } catch {
      return out;
    }
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      const transcriptsDir = path.join(
        projectsRoot,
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
          const dir = path.join(transcriptsDir, entry.name);
          const file = path.join(dir, `${entry.name}.jsonl`);
          if (pathExists(file)) {
            out.candidates.push({ sessionId: entry.name, filePath: file });
          }
          for (const child of await this.collectSubagentIds(dir)) {
            out.subagentIds.add(child);
          }
        } else if (
          entry.isFile() &&
          entry.name.toLowerCase().endsWith('.jsonl')
        ) {
          const id = entry.name.replace(/\.jsonl$/i, '');
          if (id) {
            out.candidates.push({
              sessionId: id,
              filePath: path.join(transcriptsDir, entry.name),
            });
          }
        }
      }
    }
    return out;
  }

  private readSubagentIdsFromDataSqlite(hostRoot: string): Set<string> {
    const ids = new Set<string>();
    const dataPath = path.join(hostRoot, 'data.sqlite');
    if (!pathExists(dataPath)) return ids;
    const sqlite = getNodeSqlite();
    if (!sqlite) return ids;
    let db: any;
    try {
      db = this.openSqlite(sqlite, dataPath, true);
    } catch {
      return ids;
    }
    try {
      for (const table of ['ItemTable', 'cursorDiskKV']) {
        try {
          const rows = db
            .prepare(
              `SELECT key, value FROM "${table}" WHERE key LIKE '%:subagentChild:%'`
            )
            .all() as Array<Record<string, any>>;
          for (const row of rows) {
            const buffer = blobBuffer(row?.value);
            const text = buffer ? buffer.toString('utf8') : stringValue(row?.value);
            for (const match of text.match(UUID_RE) || []) {
              ids.add(match.toLowerCase());
            }
          }
        } catch {
          // table or schema differs; ignore
        }
      }
    } catch {
      // ignore
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    return ids;
  }

  // ---- 会话列表 ----

  private async classicStamp(sessionDir: string): Promise<{
    mtimeMs: number;
    size: number;
    totalSize: number;
  } | undefined> {
    const files = [
      path.join(sessionDir, 'summary.json'),
      path.join(sessionDir, 'chat_history.jsonl'),
      path.join(sessionDir, 'updates.jsonl'),
    ];
    let mtimeMs = 0;
    let totalSize = 0;
    let found = false;
    for (const file of files) {
      const stat = await statSafe(file);
      if (!stat) continue;
      found = true;
      mtimeMs = Math.max(mtimeMs, stat.mtimeMs);
      totalSize += stat.size;
    }
    if (!found) return undefined;
    return { mtimeMs, size: totalSize, totalSize };
  }

  private async hostStamp(sessionDir: string): Promise<{
    mtimeMs: number;
    size: number;
    totalSize: number;
  } | undefined> {
    const files = [
      path.join(sessionDir, 'meta.json'),
      path.join(sessionDir, 'session.sqlite'),
      path.join(sessionDir, 'session.sqlite-wal'),
      path.join(sessionDir, 'grok-manual-title'),
      path.join(sessionDir, 'grok-last-active-at'),
    ];
    let mtimeMs = 0;
    let totalSize = 0;
    let found = false;
    for (const file of files) {
      const stat = await statSafe(file);
      if (!stat) continue;
      found = true;
      mtimeMs = Math.max(mtimeMs, stat.mtimeMs);
      totalSize += stat.size;
    }
    if (!found) return undefined;
    return { mtimeMs, size: totalSize, totalSize };
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const roots = this.resolveRoots(opts);
    const validClassicKeys = new Set<string>();
    const validHostKeys = new Set<string>();
    const validTranscriptKeys = new Set<string>();
    const entries = new Map<
      string,
      { session: SessionInfo; rank: number }
    >();
    const addEntry = (session: SessionInfo, rank: number): void => {
      const existing = entries.get(session.id);
      if (
        !existing ||
        session.lastActive > existing.session.lastActive ||
        (session.lastActive === existing.session.lastActive &&
          rank > existing.rank)
      ) {
        entries.set(session.id, { session, rank });
      }
    };

    // 1. 2.0 agent-host 会话存储与转录扫描（含子代理识别）
    const subagentIds = new Set<string>();
    const hostTranscriptScans = new Map<string, HostTranscriptScan>();
    for (const hostRoot of roots.hostRoots) {
      const scan = await this.scanHostTranscripts(hostRoot);
      hostTranscriptScans.set(hostRoot, scan);
      for (const id of scan.subagentIds) subagentIds.add(id);
      for (const id of this.readSubagentIdsFromDataSqlite(hostRoot)) {
        subagentIds.add(id.toLowerCase());
      }
      const sessionsDir = path.join(hostRoot, 'sessions');
      let sessionDirs: fs.Dirent[] = [];
      try {
        sessionDirs = await fs.promises.readdir(sessionsDir, {
          withFileTypes: true,
        });
      } catch {
        sessionDirs = [];
      }
      for (const dir of sessionDirs) {
        if (!dir.isDirectory()) continue;
        const sessionId = dir.name;
        const sessionDir = path.join(sessionsDir, sessionId);
        if (
          !pathExists(path.join(sessionDir, 'meta.json')) &&
          !pathExists(path.join(sessionDir, 'session.sqlite'))
        ) {
          continue;
        }
        const stamp = await this.hostStamp(sessionDir);
        if (!stamp) continue;
        let info: GrokHostInspection;
        try {
          info = await this.hostCache.get(
            sessionDir,
            { mtimeMs: stamp.mtimeMs, size: stamp.size },
            () => this.inspectHostSession(sessionDir, sessionId)
          );
        } catch {
          continue;
        }
        validHostKeys.add(sessionDir);
        if (info.skip || subagentIds.has(sessionId.toLowerCase())) continue;
        addEntry(
          {
            agent: 'grok',
            id: info.sessionId,
            title: info.title || shortId(info.sessionId),
            titleSource: info.titleSource,
            projectPath: info.cwd,
            filePath: path.join(sessionDir, 'session.sqlite'),
            lastActive: Math.max(
              info.updatedAt ?? 0,
              info.createdAt ?? 0,
              stamp.mtimeMs
            ),
            size: stamp.totalSize,
            promptCount: info.promptCount,
          },
          3
        );
      }
    }

    // 2. 1.x 经典会话：sessions/<percent-encoded-cwd>/<uuid>/
    let groups: fs.Dirent[] = [];
    try {
      groups = await fs.promises.readdir(roots.sessionsRoot, {
        withFileTypes: true,
      });
    } catch {
      groups = [];
    }
    for (const group of groups) {
      if (!group.isDirectory()) continue;
      const groupDir = path.join(roots.sessionsRoot, group.name);
      let sessionDirs: fs.Dirent[] = [];
      try {
        sessionDirs = await fs.promises.readdir(groupDir, {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      for (const dir of sessionDirs) {
        if (!dir.isDirectory()) continue;
        const sessionDir = path.join(groupDir, dir.name);
        const chatFile = path.join(sessionDir, 'chat_history.jsonl');
        const updatesFile = path.join(sessionDir, 'updates.jsonl');
        if (!pathExists(chatFile) && !pathExists(updatesFile)) continue;
        const stamp = await this.classicStamp(sessionDir);
        if (!stamp) continue;
        let info: GrokClassicInspection;
        try {
          info = await this.classicCache.get(
            sessionDir,
            { mtimeMs: stamp.mtimeMs, size: stamp.size },
            () => this.inspectClassicSession(sessionDir, group.name)
          );
        } catch {
          continue;
        }
        validClassicKeys.add(sessionDir);
        if (info.skip) continue;
        const chatStat = await statSafe(chatFile);
        const updatesStat = await statSafe(updatesFile);
        const summaryStat = await statSafe(path.join(sessionDir, 'summary.json'));
        addEntry(
          {
            agent: 'grok',
            id: dir.name,
            title: info.title || shortId(dir.name),
            titleSource: info.titleSource,
            projectPath: info.cwd,
            filePath: chatFile,
            lastActive: Math.max(
              info.updatedAt ?? 0,
              info.createdAt ?? 0,
              stamp.mtimeMs
            ),
            size:
              chatStat?.size ??
              updatesStat?.size ??
              summaryStat?.size ??
              stamp.totalSize,
            promptCount: info.promptCount,
          },
          2
        );
      }
    }

    // 3. agent-host 转录回退（没有对应 session.sqlite 的会话）
    for (const hostRoot of roots.hostRoots) {
      const scan = hostTranscriptScans.get(hostRoot);
      if (!scan) continue;
      for (const candidate of scan.candidates) {
        if (entries.has(candidate.sessionId)) continue;
        if (subagentIds.has(candidate.sessionId.toLowerCase())) continue;
        const stat = await statSafe(candidate.filePath);
        if (!stat || stat.size === 0) continue;
        let info: GrokTranscriptInspection;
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
        const rawTitle = info.firstPrompt || info.firstUserText;
        const title = truncate(collapseWhitespace(rawTitle), TITLE_MAX);
        addEntry(
          {
            agent: 'grok',
            id: candidate.sessionId,
            title: title || shortId(candidate.sessionId),
            titleSource: title ? 'prompt' : 'id',
            projectPath: info.workspacePath || '',
            filePath: candidate.filePath,
            lastActive: stat.mtimeMs,
            size: stat.size,
            promptCount: info.promptCount,
          },
          1
        );
      }
    }

    this.classicCache.prune(validClassicKeys);
    this.hostCache.prune(validHostKeys);
    this.transcriptCache.prune(validTranscriptKeys);
    const sessions = [...entries.values()]
      .map((entry) => entry.session)
      .sort((a, b) => b.lastActive - a.lastActive);
    return sessions;
  }

  // ---- 转录读取 ----

  private async readClassicTranscript(
    session: SessionInfo,
    maxEvents: number
  ): Promise<TranscriptResult> {
    const filePath = session.filePath || '';
    const sessionDir = path.dirname(filePath);
    const chatFile = path.join(sessionDir, 'chat_history.jsonl');
    const updatesFile = path.join(sessionDir, 'updates.jsonl');
    const hasChat = pathExists(chatFile);
    const hasUpdates = pathExists(updatesFile);
    if (!hasChat && !hasUpdates) {
      throw new Error(
        t(
          'The transcript file for this session could not be found. It may have been deleted.'
        )
      );
    }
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
    if (hasChat) {
      await readJsonlLines(chatFile, (line) => {
        const record = parseJsonLine(line);
        if (!record) return;
        const converted = convertClassicChatRecord(record, toolNames);
        for (const event of converted.events) push(event);
      });
    }
    if (events.length === 0 && hasUpdates) {
      const state: UpdatesParserState = {
        pending: [],
        toolNames: new Map<string, string>(),
        events: [],
      };
      await readJsonlLines(updatesFile, (line) => {
        const record = parseJsonLine(line);
        if (!record) return;
        applyUpdateRecord(record, state);
      });
      flushUpdatesPending(state);
      for (const event of state.events) push(event);
    }
    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
      truncated = true;
    }
    return { title: session.title, events, total, truncated };
  }

  private async readHostStoreTranscript(
    session: SessionInfo,
    dbPath: string,
    maxEvents: number
  ): Promise<TranscriptResult | undefined> {
    const sqlite = getNodeSqlite();
    if (!sqlite) return undefined;
    const sessionDir = path.dirname(dbPath);
    const meta = (await readJsonFile(path.join(sessionDir, 'meta.json'))) ?? {};
    let db: any;
    try {
      db = this.openSqlite(sqlite, dbPath, true);
    } catch {
      return undefined;
    }
    try {
      let rootId =
        stringValue(meta.latestRootBlobIdHex).trim() ||
        stringValue(meta.latestRootBlobId).trim();
      if (!rootId) rootId = this.readManifestRootId(db);
      let messageIds: string[] = [];
      if (rootId && rootId !== EMPTY_BLOB_SHA256) {
        const rootBuffer = this.readKvBlob(db, `agentKv:blob:${rootId}`);
        if (rootBuffer) messageIds = decodeGrokRoot(rootBuffer).messageIds;
      }
      const blobs: Buffer[] = [];
      if (messageIds.length > 0) {
        for (const id of messageIds) {
          const blob = this.readKvBlob(db, `agentKv:blob:${id}`);
          if (blob) blobs.push(blob);
        }
      }
      if (blobs.length === 0) blobs.push(...this.readAllKvBlobs(db));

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
      for (const blob of blobs) {
        const parsed = parseJsonObject(blob.toString('utf8'));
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

  private async findHostTranscriptFile(
    roots: GrokRoots,
    sessionId: string
  ): Promise<string | undefined> {
    if (!this.isSafeSessionId(sessionId)) return undefined;
    for (const hostRoot of roots.hostRoots) {
      const projectsRoot = path.join(hostRoot, 'projects');
      let projects: fs.Dirent[] = [];
      try {
        projects = await fs.promises.readdir(projectsRoot, {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      for (const project of projects) {
        if (!project.isDirectory()) continue;
        const transcriptsDir = path.join(
          projectsRoot,
          project.name,
          'agent-transcripts'
        );
        const nested = path.join(transcriptsDir, sessionId, `${sessionId}.jsonl`);
        if (pathExists(nested)) return nested;
        const flat = path.join(transcriptsDir, `${sessionId}.jsonl`);
        if (pathExists(flat)) return flat;
      }
    }
    return undefined;
  }

  async readTranscript(
    session: SessionInfo,
    opts: AgentOptions,
    maxEvents: number
  ): Promise<TranscriptResult> {
    const filePath = session.filePath || '';
    const base = path.basename(filePath).toLowerCase();
    if (base === 'chat_history.jsonl') {
      return this.readClassicTranscript(session, maxEvents);
    }
    if (base === 'session.sqlite') {
      const sqlite = getNodeSqlite();
      const roots = this.resolveRoots(opts);
      if (pathExists(filePath)) {
        if (!sqlite) {
          const fallback = await this.findHostTranscriptFile(roots, session.id);
          if (fallback) {
            return this.readJsonlTranscript(session, fallback, maxEvents);
          }
          throw new Error(
            t('Grok CLI SQLite storage requires the node:sqlite runtime.')
          );
        }
        const fromStore = await this.readHostStoreTranscript(
          session,
          filePath,
          maxEvents
        );
        if (fromStore) return fromStore;
        const fallback = await this.findHostTranscriptFile(roots, session.id);
        if (fallback) {
          return this.readJsonlTranscript(session, fallback, maxEvents);
        }
        return { title: session.title, events: [], total: 0, truncated: false };
      }
      const fallback = await this.findHostTranscriptFile(roots, session.id);
      if (fallback) return this.readJsonlTranscript(session, fallback, maxEvents);
    }
    if (filePath && pathExists(filePath)) {
      return this.readJsonlTranscript(session, filePath, maxEvents);
    }
    throw new Error(
      t(
        'The transcript file for this session could not be found. It may have been deleted.'
      )
    );
  }

  // ---- 删除 ----

  private isSafeSessionId(sessionId: string): boolean {
    return (
      Boolean(sessionId) &&
      !/[\\/]/.test(sessionId) &&
      sessionId !== '.' &&
      sessionId !== '..'
    );
  }

  private async removeClassicCopies(
    roots: GrokRoots,
    sessionId: string
  ): Promise<void> {
    const sessionsRoot = path.resolve(roots.sessionsRoot);
    let groups: fs.Dirent[] = [];
    try {
      groups = await fs.promises.readdir(sessionsRoot, {
        withFileTypes: true,
      });
    } catch {
      return;
    }
    for (const group of groups) {
      if (!group.isDirectory()) continue;
      const dir = path.join(sessionsRoot, group.name, sessionId);
      const rel = path.relative(sessionsRoot, dir);
      const segments = rel.split(path.sep).filter(Boolean);
      if (
        !rel ||
        rel.startsWith('..') ||
        path.isAbsolute(rel) ||
        segments.length !== 2 ||
        segments[1] !== sessionId
      ) {
        continue;
      }
      if (!pathExists(dir)) continue;
      await fs.promises.rm(dir, { recursive: true, force: true });
      this.classicCache.delete(dir);
    }
  }

  private async removeHostStoreCopies(
    roots: GrokRoots,
    sessionId: string
  ): Promise<void> {
    for (const hostRoot of roots.hostRoots) {
      const sessionsDir = path.resolve(path.join(hostRoot, 'sessions'));
      const dir = path.resolve(path.join(sessionsDir, sessionId));
      const rel = path.relative(sessionsDir, dir);
      if (
        !rel ||
        rel.startsWith('..') ||
        path.isAbsolute(rel) ||
        rel.split(path.sep).length !== 1
      ) {
        continue;
      }
      if (!pathExists(dir)) continue;
      if (
        !pathExists(path.join(dir, 'meta.json')) &&
        !pathExists(path.join(dir, 'session.sqlite'))
      ) {
        continue;
      }
      await fs.promises.rm(dir, { recursive: true, force: true });
      this.hostCache.delete(dir);
    }
  }

  private async removeHostTranscriptCopies(
    roots: GrokRoots,
    sessionId: string
  ): Promise<void> {
    for (const hostRoot of roots.hostRoots) {
      const projectsRoot = path.resolve(path.join(hostRoot, 'projects'));
      let projects: fs.Dirent[] = [];
      try {
        projects = await fs.promises.readdir(projectsRoot, {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      for (const project of projects) {
        if (!project.isDirectory()) continue;
        const transcriptsDir = path.resolve(
          path.join(projectsRoot, project.name, 'agent-transcripts')
        );
        const nestedDir = path.resolve(path.join(transcriptsDir, sessionId));
        const nestedFile = path.join(nestedDir, `${sessionId}.jsonl`);
        const nestedRel = path.relative(projectsRoot, nestedDir);
        if (
          pathExists(nestedFile) &&
          nestedRel &&
          !nestedRel.startsWith('..') &&
          !path.isAbsolute(nestedRel) &&
          nestedRel.split(path.sep).length === 3
        ) {
          await fs.promises.rm(nestedDir, { recursive: true, force: true });
          this.transcriptCache.delete(nestedFile);
        }
        const flatFile = path.resolve(
          path.join(transcriptsDir, `${sessionId}.jsonl`)
        );
        const flatRel = path.relative(projectsRoot, flatFile);
        if (
          pathExists(flatFile) &&
          flatRel &&
          !flatRel.startsWith('..') &&
          !path.isAbsolute(flatRel) &&
          flatRel.split(path.sep).length === 4
        ) {
          await fs.promises.rm(flatFile, { force: true });
          this.transcriptCache.delete(flatFile);
        }
      }
    }
  }

  async deleteSession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    if (!this.isSafeSessionId(session.id)) return;
    const roots = this.resolveRoots(opts);
    await Promise.all([
      this.removeClassicCopies(roots, session.id),
      this.removeHostStoreCopies(roots, session.id),
      this.removeHostTranscriptCopies(roots, session.id),
    ]);
  }

  // ---- 命令 ----

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'grok').trim() || 'grok';
    return {
      command,
      args: ['--resume', session.id, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'grok').trim() || 'grok';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt.trim());
    return { command, args };
  }

  invalidateCaches(): void {
    this.classicCache.clear();
    this.hostCache.clear();
    this.transcriptCache.clear();
  }
}

export const grokAdapter: AgentAdapter = new GrokAdapter();
