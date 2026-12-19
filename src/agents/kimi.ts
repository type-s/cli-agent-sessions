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

interface KimiState {
  title?: string;
  lastPrompt?: string;
  workDir?: string;
  projectRoot?: string;
  createdAt?: string | number;
  updatedAt?: string | number;
  [key: string]: unknown;
}

interface KimiSessionRef {
  id: string;
  dir: string;
  workDir?: string;
  legacy?: boolean;
}

interface KimiMeta {
  firstPrompt?: string;
  lastTimestamp?: number;
  promptCount: number;
}

function textFromInput(input: unknown): string {
  if (typeof input === 'string') return input;
  if (!Array.isArray(input)) return '';
  const parts: string[] = [];
  for (const item of input) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    if (typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n\n');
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
    if (typeof block.text === 'string') parts.push(block.text);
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

function isHumanOrigin(origin: unknown): boolean {
  if (!origin || typeof origin !== 'object') return true;
  const kind = (origin as Record<string, unknown>).kind;
  return kind === undefined || kind === 'user' || kind === 'human';
}

function isHumanText(text: string): boolean {
  const value = (text || '').trim();
  return Boolean(value) && !isControlText(value);
}

function responseText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (!item || typeof item !== 'object') return '';
        const block = item as Record<string, any>;
        if (typeof block.text === 'string') return block.text;
        if (block.output !== undefined) return responseText(block.output);
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, any>;
    if (typeof record.output === 'string') return record.output;
    if (typeof record.text === 'string') return record.text;
    if (typeof record.content === 'string') return record.content;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function convertKimiRecord(record: Record<string, any>): TranscriptEvent[] {
  const type = typeof record.type === 'string' ? record.type : '';
  const timestamp = toMillis(record.time) ?? toMillis(record.timestamp);
  const out: TranscriptEvent[] = [];

  if (type === 'turn.prompt' || type === 'turn.steer') {
    if (!isHumanOrigin(record.origin)) return [];
    const text = textFromInput(record.input);
    if (isHumanText(text)) {
      out.push({ kind: 'user', text: stripAnsi(text).trim(), timestamp });
    }
    return out;
  }

  if (type === 'context.append_message') {
    const message =
      record.message && typeof record.message === 'object'
        ? (record.message as Record<string, any>)
        : record;
    const role = typeof message.role === 'string' ? message.role : '';
    if (!isHumanOrigin(message.origin ?? record.origin)) return [];
    const text = textFromContent(message.content);
    if (!text) return [];
    if (role === 'user' && isHumanText(text)) {
      out.push({ kind: 'user', text: stripAnsi(text).trim(), timestamp });
    } else if (role === 'assistant') {
      out.push({ kind: 'assistant', text, timestamp });
    }
    return out;
  }

  if (type === 'context.append_loop_event') {
    const event =
      record.event && typeof record.event === 'object'
        ? (record.event as Record<string, any>)
        : record;
    const eventType = typeof event.type === 'string' ? event.type : '';
    if (eventType === 'content.part') {
      const part =
        event.part && typeof event.part === 'object'
          ? (event.part as Record<string, any>)
          : event;
      const text = typeof part.text === 'string' ? part.text : '';
      if (text) {
        out.push({
          kind: part.type === 'think' ? 'thinking' : 'assistant',
          text,
          timestamp,
        });
      }
    } else if (eventType === 'tool.call') {
      out.push({
        kind: 'tool',
        toolName:
          typeof event.name === 'string' ? event.name : 'tool',
        text: jsonText(event.args ?? event.arguments ?? event.input),
        timestamp,
      });
    } else if (eventType === 'tool.result') {
      const text = responseText(event.output ?? event.result ?? event.content);
      if (text) {
        out.push({
          kind: 'tool-result',
          text: truncate(stripAnsi(text), TOOL_TEXT_MAX),
          timestamp,
          toolName:
            typeof event.name === 'string' ? event.name : undefined,
        });
      }
    }
    return out;
  }

  if (
    type === 'full_compaction.start' ||
    type === 'full_compaction.end' ||
    type === 'micro_compaction.apply'
  ) {
    return [
      { kind: 'system', text: t('— Context compacted —'), timestamp },
    ];
  }

  return out;
}

class KimiAdapter implements AgentAdapter {
  readonly id = 'kimi' as const;
  readonly displayName = 'Kimi Code CLI';
  readonly icon = 'comment-discussion';

  private primaryRoot(opts: AgentOptions): string {
    if (opts.dataDirOverride) return opts.dataDirOverride;
    const envRoot = (process.env.KIMI_CODE_HOME || '').trim();
    if (envRoot) return expandHome(envRoot, opts.homeDir);
    return path.join(opts.homeDir, '.kimi-code');
  }

  private legacyRoot(opts: AgentOptions): string {
    if (opts.dataDirOverride) return '';
    return path.join(opts.homeDir, '.kimi');
  }

  private roots(opts: AgentOptions): string[] {
    const roots = [this.primaryRoot(opts)];
    if (!opts.dataDirOverride) {
      const legacy = this.legacyRoot(opts);
      if (legacy && pathExists(legacy)) roots.push(legacy);
    }
    return roots;
  }

  dataDir(opts: AgentOptions): string {
    const primary = this.primaryRoot(opts);
    if (opts.dataDirOverride || pathExists(primary)) return primary;
    const legacy = this.legacyRoot(opts);
    return legacy && pathExists(legacy) ? legacy : primary;
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const resolved = findExecutable(opts.binaryPath, opts.platform);
    const dir = this.dataDir(opts);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: dir,
      dataExists: this.roots(opts).some((root) => pathExists(root)),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    _projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const root = this.primaryRoot(opts);
    const files: ConfigFileInfo[] = [
      {
        label: 'config.toml',
        description: t('User settings'),
        path: path.join(root, 'config.toml'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'tui.toml',
        description: t('User settings'),
        path: path.join(root, 'tui.toml'),
        scope: 'user',
        exists: false,
      },
    ];
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private async readState(dir: string): Promise<KimiState> {
    try {
      const data = JSON.parse(
        await fs.promises.readFile(path.join(dir, 'state.json'), 'utf8')
      );
      return data && typeof data === 'object' ? data : {};
    } catch {
      return {};
    }
  }

  private wireFile(dir: string): string {
    const main = path.join(dir, 'agents', 'main', 'wire.jsonl');
    if (pathExists(main)) return main;
    const root = path.join(dir, 'wire.jsonl');
    if (pathExists(root)) return root;
    return '';
  }

  private stateValue(
    state: KimiState,
    keys: string[]
  ): unknown {
    for (const key of keys) {
      if (state[key] !== undefined && state[key] !== null) return state[key];
    }
    return undefined;
  }

  private async loadIndex(
    root: string
  ): Promise<KimiSessionRef[]> {
    const indexFile = path.join(root, 'session_index.jsonl');
    const refs: KimiSessionRef[] = [];
    if (pathExists(indexFile)) {
      try {
        await readJsonlLines(indexFile, (line) => {
          const record = parseJsonLine(line);
          if (!record) return;
          const id =
            typeof record.sessionId === 'string' ? record.sessionId : '';
          const sessionDir =
            typeof record.sessionDir === 'string' ? record.sessionDir : '';
          if (!id || !sessionDir) return;
          const resolved = path.isAbsolute(sessionDir)
            ? path.resolve(sessionDir)
            : path.resolve(root, sessionDir);
          const relative = path.relative(path.resolve(root), resolved);
          if (relative.startsWith('..') || path.isAbsolute(relative)) return;
          refs.push({
            id,
            dir: resolved,
            workDir:
              typeof record.workDir === 'string' ? record.workDir : undefined,
          });
        });
      } catch {
        // fall back to directory scanning
      }
    }
    if (refs.length > 0) {
      const byId = new Map<string, KimiSessionRef>();
      for (const ref of refs) byId.set(ref.id, ref);
      return [...byId.values()];
    }

    const sessionsDir = path.join(root, 'sessions');
    let workspaces: fs.Dirent[];
    try {
      workspaces = await fs.promises.readdir(sessionsDir, {
        withFileTypes: true,
      });
    } catch {
      return [];
    }
    for (const workspace of workspaces) {
      if (!workspace.isDirectory()) continue;
      const workspaceDir = path.join(sessionsDir, workspace.name);
      let sessions: fs.Dirent[];
      try {
        sessions = await fs.promises.readdir(workspaceDir, {
          withFileTypes: true,
        });
      } catch {
        continue;
      }
      for (const session of sessions) {
        if (!session.isDirectory()) continue;
        const dir = path.join(workspaceDir, session.name);
        if (!pathExists(path.join(dir, 'state.json'))) continue;
        refs.push({ id: session.name, dir });
      }
    }
    return refs;
  }

  private async readMeta(
    wireFile: string,
    stat: fs.Stats
  ): Promise<KimiMeta> {
    const meta: KimiMeta = { promptCount: 0 };
    const apply = (record: Record<string, any>, fromHead: boolean): void => {
      const ts = toMillis(record.time) ?? toMillis(record.timestamp);
      if (ts) {
        meta.lastTimestamp =
          meta.lastTimestamp === undefined
            ? ts
            : Math.max(meta.lastTimestamp, ts);
      }
      if (record.type === 'turn.prompt' && isHumanOrigin(record.origin)) {
        const text = textFromInput(record.input);
        if (isHumanText(text)) {
          meta.promptCount += 1;
          if (fromHead && !meta.firstPrompt) {
            const clean = collapseWhitespace(text);
            if (isMeaningfulPrompt(clean)) meta.firstPrompt = text;
          }
        }
      }
    };
    const head = await readHeadLines(wireFile, HEAD_BYTES);
    const tailBytes = Math.min(TAIL_BYTES, Math.max(0, stat.size - HEAD_BYTES));
    const tail = tailBytes > 0 ? await readTailLines(wireFile, tailBytes) : [];
    for (const line of head) {
      const record = parseJsonLine(line);
      if (record) apply(record, true);
    }
    for (const line of tail) {
      const record = parseJsonLine(line);
      if (record) apply(record, false);
    }
    return meta;
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const sessions: SessionInfo[] = [];
    const byId = new Map<string, SessionInfo>();

    for (const root of this.roots(opts)) {
      const refs = await this.loadIndex(root);
      for (const ref of refs) {
        if (!pathExists(ref.dir)) continue;
        const state = await this.readState(ref.dir);
        const wireFile = this.wireFile(ref.dir);
        if (!wireFile && !pathExists(path.join(ref.dir, 'state.json'))) {
          continue;
        }
        const stat = wireFile ? await statSafe(wireFile) : undefined;
        let meta: KimiMeta = { promptCount: 0 };
        if (wireFile && stat) {
          try {
            meta = await this.readMeta(wireFile, stat);
          } catch {
            // use state metadata only
          }
        }
        const workDir =
          (typeof this.stateValue(state, ['workDir', 'work_dir']) === 'string'
            ? String(this.stateValue(state, ['workDir', 'work_dir']))
            : '') || ref.workDir || '';
        const projectRoot =
          typeof state.projectRoot === 'string' ? state.projectRoot : '';
        const updated =
          toMillis(state.updatedAt) ??
          toMillis(state.updated_at) ??
          toMillis(state.updated_at_ms) ??
          toMillis(state.createdAt) ??
          toMillis(state.created_at) ??
          0;
        const stateTitle = String(
          this.stateValue(state, ['title', 'name']) || ''
        ).trim();
        const title =
          truncate(collapseWhitespace(stateTitle), TITLE_MAX) ||
          truncate(collapseWhitespace(meta.firstPrompt || ''), TITLE_MAX) ||
          truncate(
            collapseWhitespace(String(state.lastPrompt || '')),
            TITLE_MAX
          ) ||
          shortId(ref.id);
        const existing = byId.get(ref.id);
        const lastActive = Math.max(stat?.mtimeMs ?? 0, updated);
        if (existing && existing.lastActive >= lastActive) continue;
        const forkedFromRaw = this.stateValue(state, [
          'forkedFrom',
          'forked_from',
        ]);
        const forkedFrom =
          typeof forkedFromRaw === 'string' &&
          forkedFromRaw.trim() &&
          forkedFromRaw.trim() !== ref.id
            ? forkedFromRaw.trim()
            : undefined;
        const session: SessionInfo = {
          agent: 'kimi',
          id: ref.id,
          title,
          titleSource: stateTitle
            ? 'custom'
            : meta.firstPrompt
              ? 'prompt'
              : state.lastPrompt
                ? 'history'
                : 'id',
          projectPath: workDir || projectRoot,
          filePath: wireFile,
          lastActive,
          size: stat?.size ?? 0,
          promptCount: meta.promptCount,
          ...(forkedFrom ? { forkedFrom } : {}),
        };
        byId.set(ref.id, session);
      }
    }

    sessions.push(...byId.values());
    sessions.sort((a, b) => b.lastActive - a.lastActive);
    return sessions;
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
    const events: TranscriptEvent[] = [];
    let total = 0;
    let lastAssistant:
      | { turn: unknown; step: unknown; event: TranscriptEvent }
      | undefined;
    let sawPrompt = false;

    const push = (event: TranscriptEvent, turn?: unknown, step?: unknown): void => {
      if (!event.text && !event.toolName) return;
      if (event.kind === 'assistant' && turn !== undefined) {
        if (
          lastAssistant &&
          lastAssistant.turn === turn &&
          lastAssistant.step === step
        ) {
          lastAssistant.event.text += event.text;
          return;
        }
        lastAssistant = { turn, step, event };
      } else {
        lastAssistant = undefined;
      }
      events.push(event);
      total += 1;
    };

    await readJsonlLines(session.filePath, (line) => {
      const record = parseJsonLine(line);
      if (!record) return;
      if (record.type === 'turn.prompt') sawPrompt = true;
      for (const event of convertKimiRecord(record)) {
        if (
          event.kind === 'user' &&
          record.type === 'context.append_message' &&
          sawPrompt
        ) {
          continue;
        }
        if (record.type === 'context.append_loop_event') {
          const inner =
            record.event && typeof record.event === 'object'
              ? (record.event as Record<string, any>)
              : {};
          if (inner.type === 'content.part') {
            push(event, inner.turnId, inner.step);
            continue;
          }
        }
        push(event);
      }
    });

    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
    }
    return {
      title: session.title,
      events,
      total,
      truncated: total > events.length,
    };
  }

  async deleteSession(
    session: SessionInfo,
    _opts: AgentOptions
  ): Promise<void> {
    if (!session.filePath) return;
    const parent = path.dirname(session.filePath);
    const grandParent = path.dirname(parent);
    const sessionDir =
      path.basename(parent) === 'main' &&
      path.basename(grandParent) === 'agents'
        ? path.dirname(grandParent)
        : parent;
    await fs.promises.rm(sessionDir, { recursive: true, force: true });
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'kimi').trim() || 'kimi';
    return {
      command,
      args: ['--session', session.id, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'kimi').trim() || 'kimi';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt);
    return { command, args };
  }

  invalidateCaches(): void {
    // no in-memory cache
  }
}

export const kimiAdapter: AgentAdapter = new KimiAdapter();
