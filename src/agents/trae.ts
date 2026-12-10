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
import {
  codexConvertLine,
  contentText,
  jsonText,
  sessionIdFromFileName,
} from './codex';

const HEAD_BYTES = 128 * 1024;
const TAIL_BYTES = 96 * 1024;
const TITLE_MAX = 120;
const TOOL_TEXT_MAX = 8000;

interface TraeMeta {
  id?: string;
  cwd?: string;
  firstUserText?: string;
  lastTimestamp?: number;
  promptCount: number;
}

function isHumanText(text: string): boolean {
  const value = (text || '').trim();
  return Boolean(value) && !isControlText(value);
}

function traeConvertLine(obj: Record<string, any>): TranscriptEvent[] {
  const timestamp = toMillis(obj.timestamp);
  const type = typeof obj.type === 'string' ? obj.type : '';
  const payload =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, any>)
      : obj;

  if (type === 'history_mutation') {
    const operation =
      typeof payload.operation === 'string'
        ? payload.operation
        : typeof obj.operation === 'string'
          ? obj.operation
          : '';
    if (operation && operation !== 'append') return [];
    const item =
      payload.item && typeof payload.item === 'object'
        ? (payload.item as Record<string, any>)
        : payload.message && typeof payload.message === 'object'
          ? (payload.message as Record<string, any>)
          : undefined;
    if (!item) return [];
    const role = typeof item.role === 'string' ? item.role : '';
    const text = contentText(item.content);
    if (role === 'user' && isHumanText(text)) {
      return [{ kind: 'user', text, timestamp }];
    }
    if (role === 'assistant' && text) {
      return [{ kind: 'assistant', text, timestamp }];
    }
    if (typeof item.command !== 'undefined') {
      return [
        {
          kind: 'tool',
          toolName: 'shell',
          text: Array.isArray(item.command)
            ? item.command.map(String).join(' ')
            : jsonText(item.command),
          timestamp,
        },
      ];
    }
    return [];
  }

  if (type === 'event_msg') {
    if (payload.type === 'item_completed') {
      const item =
        payload.item && typeof payload.item === 'object'
          ? (payload.item as Record<string, any>)
          : {};
      const itemType = typeof item.type === 'string' ? item.type : '';
      if (itemType === 'UserMessage' || itemType === 'AgentMessage') {
        const text = contentText(item.content ?? item.text);
        if (!text) return [];
        if (itemType === 'UserMessage') {
          return isHumanText(text) ? [{ kind: 'user', text, timestamp }] : [];
        }
        return [{ kind: 'assistant', text, timestamp }];
      }
    }
  }

  return codexConvertLine(obj);
}

class TraeAdapter implements AgentAdapter {
  readonly id = 'trae' as const;
  readonly displayName = 'TRAE CLI';
  readonly icon = 'rocket';

  private rootDir(opts: AgentOptions): string {
    if (opts.dataDirOverride) return opts.dataDirOverride;
    const cliHome = (process.env.TRAECLI_HOME || '').trim();
    if (cliHome) return expandHome(cliHome, opts.homeDir);
    const traeHome = (process.env.TRAE_HOME || '').trim();
    return path.join(
      traeHome ? expandHome(traeHome, opts.homeDir) : path.join(opts.homeDir, '.trae'),
      'cli'
    );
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
    _projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const root = this.rootDir(opts);
    const files: ConfigFileInfo[] = [
      {
        label: 'config.toml',
        description: t('User settings'),
        path: path.join(root, 'config.toml'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'hooks.json',
        description: t('User settings'),
        path: path.join(root, 'hooks.json'),
        scope: 'user',
        exists: false,
      },
    ];
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private async readMeta(
    file: string,
    stat: fs.Stats
  ): Promise<TraeMeta> {
    const meta: TraeMeta = { promptCount: 0 };
    let fallbackUserText = '';
    const apply = (obj: Record<string, any>, fromHead: boolean): void => {
      const timestamp = toMillis(obj.timestamp);
      if (timestamp) {
        meta.lastTimestamp =
          meta.lastTimestamp === undefined
            ? timestamp
            : Math.max(meta.lastTimestamp, timestamp);
      }
      const payload =
        obj.payload && typeof obj.payload === 'object'
          ? (obj.payload as Record<string, any>)
          : obj;
      if (obj.type === 'session_meta') {
        if (typeof payload.id === 'string' && payload.id) {
          meta.id = payload.id;
        }
        if (typeof payload.cwd === 'string' && payload.cwd) {
          meta.cwd = payload.cwd;
        }
      } else if (obj.type === 'turn_context') {
        if (typeof payload.cwd === 'string' && payload.cwd) {
          meta.cwd = payload.cwd;
        }
      } else if (obj.type === 'event_msg' && payload.type === 'user_message') {
        const text = contentText(payload.message);
        if (isHumanText(text)) {
          meta.promptCount += 1;
          if (fromHead && !meta.firstUserText) {
            const clean = collapseWhitespace(text);
            if (isMeaningfulPrompt(clean)) meta.firstUserText = text;
          }
        }
      } else if (
        obj.type === 'event_msg' &&
        payload.type === 'item_completed'
      ) {
        const item =
          payload.item && typeof payload.item === 'object'
            ? (payload.item as Record<string, any>)
            : {};
        if (item.type === 'UserMessage') {
          const text = contentText(item.content ?? item.text);
          if (isHumanText(text)) {
            meta.promptCount += 1;
            if (fromHead && !meta.firstUserText) {
              const clean = collapseWhitespace(text);
              if (isMeaningfulPrompt(clean)) meta.firstUserText = text;
            }
          }
        }
      } else if (!fallbackUserText && obj.type === 'response_item') {
        if (payload.type === 'message' && payload.role === 'user') {
          const text = contentText(payload.content);
          if (isHumanText(text)) {
            fallbackUserText = text;
          }
        }
      }
    };
    const head = await readHeadLines(file, HEAD_BYTES);
    const tailBytes = Math.min(TAIL_BYTES, Math.max(0, stat.size - HEAD_BYTES));
    const tail = tailBytes > 0 ? await readTailLines(file, tailBytes) : [];
    for (const line of head) {
      const obj = parseJsonLine(line);
      if (obj) apply(obj, true);
    }
    for (const line of tail) {
      const obj = parseJsonLine(line);
      if (obj) apply(obj, false);
    }
    if (!meta.firstUserText) meta.firstUserText = fallbackUserText;
    return meta;
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const root = this.rootDir(opts);
    const files: string[] = [];
    for (const base of [
      path.join(root, 'sessions'),
      path.join(root, 'archived_sessions'),
    ]) {
      if (!pathExists(base)) continue;
      files.push(
        ...(await listFilesRecursive(
          base,
          8,
          (name) => name.endsWith('.jsonl')
        ))
      );
    }
    const byId = new Map<string, SessionInfo>();
    for (const file of files) {
      const stat = await statSafe(file);
      if (!stat) continue;
      let meta: TraeMeta;
      try {
        meta = await this.readMeta(file, stat);
      } catch {
        continue;
      }
      const id = meta.id || sessionIdFromFileName(file);
      if (!id) continue;
      const lastActive = Math.max(stat.mtimeMs, meta.lastTimestamp ?? 0);
      const existing = byId.get(id);
      if (existing && existing.lastActive >= lastActive) continue;
      byId.set(id, {
        agent: 'trae',
        id,
        title:
          truncate(collapseWhitespace(meta.firstUserText || ''), TITLE_MAX) ||
          shortId(id),
        titleSource: meta.firstUserText ? 'prompt' : 'id',
        projectPath: meta.cwd || '',
        filePath: file,
        lastActive,
        size: stat.size,
        promptCount: meta.promptCount,
      });
    }
    const sessions = [...byId.values()];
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
    const push = (event: TranscriptEvent): void => {
      if (!event.text && !event.toolName) return;
      const last = events[events.length - 1];
      if (
        last &&
        last.kind === event.kind &&
        last.text === event.text &&
        Math.abs((last.timestamp ?? 0) - (event.timestamp ?? 0)) <= 10_000
      ) {
        // TRAE writes both event_msg and response_item; skip adjacent duplicates
        return;
      }
      events.push(event);
      total += 1;
    };
    await readJsonlLines(session.filePath, (line) => {
      const obj = parseJsonLine(line);
      if (!obj) return;
      for (const event of traeConvertLine(obj)) push(event);
    });
    let truncated = false;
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
    const command = (opts.binaryPath || 'traex').trim() || 'traex';
    return {
      command,
      args: ['resume', ...opts.extraArgs, session.id],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'traex').trim() || 'traex';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt);
    return { command, args };
  }

  invalidateCaches(): void {
    // no in-memory cache
  }
}

export const traeAdapter: AgentAdapter = new TraeAdapter();
