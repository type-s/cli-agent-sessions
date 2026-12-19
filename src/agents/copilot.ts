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

interface CopilotWorkspace {
  id?: string;
  cwd?: string;
  git_root?: string;
  name?: string;
  summary?: string;
  created_at?: string;
  updated_at?: string;
  client_name?: string;
}

interface CopilotMeta {
  firstUserText: string;
  cwd: string;
  lastTimestamp?: number;
  promptCount: number;
  forkedFrom?: string;
}

function parseCopilotForkParent(message: string): string | undefined {
  const start = message.lastIndexOf('" (');
  if (start < 0) return undefined;
  const idStart = start + 3;
  const end = message.indexOf(') as ', idStart);
  const stop = end >= 0 ? end : message.indexOf(')', idStart);
  if (stop < 0) return undefined;
  const id = message.slice(idStart, stop).trim();
  return id || undefined;
}

function parseWorkspaceYaml(text: string): CopilotWorkspace {
  const result: CopilotWorkspace = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!value || value === 'null' || value === '~') continue;
    if (match[1] === 'id' || match[1] === 'cwd' || match[1] === 'git_root' ||
        match[1] === 'name' || match[1] === 'summary' ||
        match[1] === 'created_at' || match[1] === 'updated_at' ||
        match[1] === 'client_name') {
      (result as Record<string, string>)[match[1]] = value;
    }
  }
  return result;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const block = item as Record<string, any>;
      if (typeof block.text === 'string') parts.push(block.text);
      else if (typeof block.content === 'string') parts.push(block.content);
    }
    return parts.join('\n\n');
  }
  if (content && typeof content === 'object') {
    const block = content as Record<string, any>;
    if (typeof block.text === 'string') return block.text;
    if (typeof block.content === 'string') return block.content;
    if (block.content !== undefined) return contentText(block.content);
  }
  return '';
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

function isUserText(text: string): boolean {
  const value = (text || '').trim();
  if (!value || isControlText(value)) return false;
  if (/^<system_notification>[\s\S]*<\/system_notification>$/.test(value)) {
    return false;
  }
  return true;
}

function eventData(record: Record<string, any>): Record<string, any> {
  return record.data && typeof record.data === 'object'
    ? (record.data as Record<string, any>)
    : {};
}

function convertCopilotEvent(record: Record<string, any>): TranscriptEvent[] {
  const type = typeof record.type === 'string' ? record.type : '';
  const data = eventData(record);
  const timestamp = toMillis(record.timestamp);
  const out: TranscriptEvent[] = [];

  if (type === 'user.message') {
    const source = typeof data.source === 'string' ? data.source : '';
    if (source.startsWith('agent-')) return [];
    if (
      source &&
      source !== 'user' &&
      source !== 'system' &&
      source !== 'autopilot'
    ) {
      return [];
    }
    if (source === 'system' || source === 'autopilot') return [];
    const text = contentText(data.content);
    if (isUserText(text)) {
      out.push({ kind: 'user', text: stripAnsi(text).trim(), timestamp });
    }
    return out;
  }

  if (type === 'assistant.message') {
    const text = contentText(data.content);
    if (text.trim()) {
      out.push({ kind: 'assistant', text, timestamp });
    }
    if (typeof data.reasoningText === 'string' && data.reasoningText.trim()) {
      out.push({
        kind: 'thinking',
        text: data.reasoningText,
        timestamp,
      });
    }
    const requests = Array.isArray(data.toolRequests) ? data.toolRequests : [];
    for (const request of requests) {
      if (!request || typeof request !== 'object') continue;
      const block = request as Record<string, any>;
      out.push({
        kind: 'tool',
        toolName:
          typeof block.name === 'string' ? block.name : 'tool',
        text: jsonText(block.arguments),
        timestamp,
      });
    }
    return out;
  }

  if (type === 'tool.execution_complete') {
    const result = data.result;
    let text = '';
    if (result && typeof result === 'object') {
      text = contentText((result as Record<string, any>).content);
    } else {
      text = contentText(result);
    }
    if (!text && data.error && typeof data.error === 'object') {
      text = String((data.error as Record<string, any>).message || '');
    }
    if (text) {
      out.push({
        kind: 'tool-result',
        text: truncate(stripAnsi(text), TOOL_TEXT_MAX),
        timestamp,
        toolName:
          typeof data.toolName === 'string' ? data.toolName : undefined,
      });
    }
    return out;
  }

  if (type === 'tool.user_requested') {
    out.push({
      kind: 'tool',
      toolName:
        typeof data.toolName === 'string' ? data.toolName : 'shell',
      text: jsonText(data.arguments),
      timestamp,
    });
    return out;
  }

  return out;
}

class CopilotAdapter implements AgentAdapter {
  readonly id = 'copilot' as const;
  readonly displayName = 'GitHub Copilot CLI';
  readonly icon = 'github';

  private rootDir(opts: AgentOptions): string {
    if (opts.dataDirOverride) return opts.dataDirOverride;
    const envRoot = (process.env.COPILOT_HOME || '').trim();
    if (envRoot) return expandHome(envRoot, opts.homeDir);
    return path.join(opts.homeDir, '.copilot');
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
        label: 'config.json',
        description: t('User settings'),
        path: path.join(root, 'config.json'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'mcp-config.json',
        description: t('User settings'),
        path: path.join(root, 'mcp-config.json'),
        scope: 'user',
        exists: false,
      },
    ];
    if (projectPath) {
      files.push({
        label: '.github/copilot-instructions.md',
        description: t('Project settings'),
        path: path.join(
          projectPath,
          '.github',
          'copilot-instructions.md'
        ),
        scope: 'project',
        exists: false,
      });
    }
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private async readWorkspace(dir: string): Promise<CopilotWorkspace> {
    try {
      const text = await fs.promises.readFile(
        path.join(dir, 'workspace.yaml'),
        'utf8'
      );
      return parseWorkspaceYaml(text);
    } catch {
      return {};
    }
  }

  private async readMeta(
    eventsFile: string,
    stat: fs.Stats,
    workspace: CopilotWorkspace
  ): Promise<CopilotMeta> {
    const meta: CopilotMeta = {
      firstUserText: '',
      cwd: workspace.cwd || '',
      promptCount: 0,
    };
    const apply = (record: Record<string, any>, fromHead: boolean): void => {
      const ts = toMillis(record.timestamp);
      if (ts) {
        meta.lastTimestamp =
          meta.lastTimestamp === undefined
            ? ts
            : Math.max(meta.lastTimestamp, ts);
      }
      const data = eventData(record);
      if (record.type === 'session.start') {
        if (typeof data.context?.cwd === 'string' && data.context.cwd) {
          meta.cwd = data.context.cwd;
        }
      } else if (
        record.type === 'session.info' &&
        data.infoType === 'fork' &&
        typeof data.message === 'string'
      ) {
        const parentId = parseCopilotForkParent(data.message);
        if (parentId) meta.forkedFrom = parentId;
      } else if (record.type === 'user.message') {
        const source = typeof data.source === 'string' ? data.source : '';
        if (source && source !== 'user') return;
        const text = contentText(data.content);
        if (isUserText(text)) {
          meta.promptCount += 1;
          if (fromHead && !meta.firstUserText) {
            const clean = collapseWhitespace(text);
            if (isMeaningfulPrompt(clean)) meta.firstUserText = text;
          }
        }
      }
    };

    const head = await readHeadLines(eventsFile, HEAD_BYTES);
    const tailBytes = Math.min(
      TAIL_BYTES,
      Math.max(0, stat.size - HEAD_BYTES)
    );
    const tail = tailBytes > 0 ? await readTailLines(eventsFile, tailBytes) : [];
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

  private async collectSessionDirs(root: string): Promise<string[]> {
    const dirs: string[] = [];
    for (const baseName of ['session-state', 'chats']) {
      const base = path.join(root, baseName);
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(base, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(base, entry.name);
        if (
          pathExists(path.join(dir, 'events.jsonl')) ||
          pathExists(path.join(dir, 'workspace.yaml'))
        ) {
          dirs.push(dir);
        }
      }
    }
    return dirs;
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const root = this.rootDir(opts);
    const dirs = await this.collectSessionDirs(root);
    const sessions: SessionInfo[] = [];

    for (const dir of dirs) {
      const id = path.basename(dir);
      const eventsFile = path.join(dir, 'events.jsonl');
      const stat = await statSafe(eventsFile);
      const workspace = await this.readWorkspace(dir);
      let meta: CopilotMeta = {
        firstUserText: '',
        cwd: workspace.cwd || '',
        promptCount: 0,
      };
      if (stat) {
        try {
          meta = await this.readMeta(eventsFile, stat, workspace);
        } catch {
          // use workspace metadata only
        }
      }
      const updated =
        toMillis(workspace.updated_at) ||
        toMillis(workspace.created_at) ||
        0;
      const lastActive = Math.max(stat?.mtimeMs ?? 0, updated);
      const title =
        truncate(
          collapseWhitespace(workspace.name || workspace.summary || ''),
          TITLE_MAX
        ) ||
        truncate(collapseWhitespace(meta.firstUserText), TITLE_MAX) ||
        shortId(id);
      sessions.push({
        agent: 'copilot',
        id,
        title,
        titleSource: workspace.name
          ? 'custom'
          : workspace.summary
            ? 'summary'
            : meta.firstUserText
              ? 'prompt'
              : 'id',
        projectPath: meta.cwd || workspace.cwd || workspace.git_root || '',
        // Keep the path even when events.jsonl is missing, so the session directory can still be deleted or located
        filePath: eventsFile,
        lastActive,
        size: stat?.size ?? 0,
        promptCount: meta.promptCount,
        ...(meta.forkedFrom && meta.forkedFrom !== id
          ? { forkedFrom: meta.forkedFrom }
          : {}),
      });
    }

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
    let title = session.title;

    await readJsonlLines(session.filePath, (line) => {
      const record = parseJsonLine(line);
      if (!record) return;
      if (record.type === 'session.start') {
        // hide session headers
      }
      for (const event of convertCopilotEvent(record)) {
        if (!event.text && !event.toolName) continue;
        events.push(event);
        total += 1;
      }
    });

    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
      total = Math.max(total, events.length);
    }
    title = title || session.title;
    return {
      title,
      events,
      total,
      truncated: total > events.length,
    };
  }

  async deleteSession(
    session: SessionInfo,
    _opts: AgentOptions
  ): Promise<void> {
    if (session.filePath) {
      const dir = path.dirname(session.filePath);
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'copilot').trim() || 'copilot';
    return {
      command,
      args: [`--resume=${session.id}`, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'copilot').trim() || 'copilot';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt);
    return { command, args };
  }

  invalidateCaches(): void {
    // no in-memory cache
  }
}

export const copilotAdapter: AgentAdapter = new CopilotAdapter();
