import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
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

const HEAD_BYTES = 128 * 1024;
const TAIL_BYTES = 96 * 1024;
const TITLE_MAX = 120;
const TOOL_TEXT_MAX = 8000;
const TOOL_INPUT_MAX = 4000;
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const MAX_LOG_FILES = 12;

const RESULT_TOOL_NAMES: Record<string, string> = {
  RUN_COMMAND: 'run_command',
  VIEW_FILE: 'view_file',
  CODE_ACTION: 'code_action',
  GREP_SEARCH: 'grep_search',
  LIST_DIRECTORY: 'list_dir',
  SEARCH_WEB: 'search_web',
  READ_URL_CONTENT: 'read_url_content',
  GENERATE_IMAGE: 'generate_image',
  INVOKE_SUBAGENT: 'invoke_subagent',
  ASK_QUESTION: 'ask_question',
  GENERIC: 'generic',
};

interface AntigravityStep {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  content?: string;
  thinking?: string;
  tool_calls?: Array<{
    name?: string;
    args?: Record<string, unknown>;
  }>;
  [key: string]: unknown;
}

interface AntigravityMeta {
  firstPrompt?: string;
  lastTimestamp?: number;
  promptCount: number;
}

interface AntigravityHistoryAgg {
  workspace?: string;
  firstPrompt?: string;
  lastTimestamp?: number;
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

function cleanTitle(text: string | undefined): string {
  return truncate(collapseWhitespace(text || ''), TITLE_MAX);
}

function extractUserInput(content: unknown): string {
  if (typeof content !== 'string') return '';
  let text = content;
  const request = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(text);
  if (request) text = request[1];
  text = text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '');
  return text.trim();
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

function decodeDoubleEscaped(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text || !/^[\[{"]/.test(text)) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

function normalizeToolArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    out[key] = decodeDoubleEscaped(value);
  }
  return out;
}

function formatToolInput(args: Record<string, unknown>): string {
  const summary =
    typeof args.toolSummary === 'string' ? args.toolSummary.trim() : '';
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === 'toolAction' || key === 'toolSummary') continue;
    cleaned[key] = value;
  }
  const body = jsonText(cleaned);
  return summary ? `${summary}${body ? `\n${body}` : ''}` : body;
}

function resultText(step: AntigravityStep): string {
  const content = typeof step.content === 'string' ? step.content : '';
  const text = stripAnsi(content)
    .replace(/^\s*[\t ]+/gm, '')
    .trim();
  const prefix = step.status === 'ERROR' ? '❌ ' : '';
  return truncate(prefix + text, TOOL_TEXT_MAX);
}

function convertAntigravityStep(step: AntigravityStep): TranscriptEvent[] {
  const timestamp = toMillis(step.created_at);
  const type = typeof step.type === 'string' ? step.type : '';
  const out: TranscriptEvent[] = [];

  if (type === 'USER_INPUT' && step.source === 'USER_EXPLICIT') {
    const text = extractUserInput(step.content);
    if (text && !isControlText(text)) {
      out.push({ kind: 'user', text, timestamp });
    }
    return out;
  }

  if (type === 'CONVERSATION_HISTORY') return [];

  if (type === 'CHECKPOINT') {
    return [{ kind: 'system', text: t('— Context compacted —'), timestamp }];
  }

  if (type === 'SYSTEM_MESSAGE') return [];

  if (type === 'PLANNER_RESPONSE') {
    if (typeof step.thinking === 'string' && step.thinking.trim()) {
      out.push({ kind: 'thinking', text: step.thinking, timestamp });
    }
    if (typeof step.content === 'string' && step.content.trim()) {
      out.push({ kind: 'assistant', text: step.content, timestamp });
    }
    for (const call of Array.isArray(step.tool_calls) ? step.tool_calls : []) {
      if (!call || typeof call !== 'object') continue;
      const args = normalizeToolArgs(call.args);
      out.push({
        kind: 'tool',
        toolName:
          typeof call.name === 'string' ? call.name : 'tool',
        text: formatToolInput(args),
        timestamp,
      });
    }
    return out;
  }

  if (type === 'ERROR_MESSAGE') {
    const text = typeof step.content === 'string' ? step.content.trim() : '';
    return text ? [{ kind: 'system', text: t('Error: {0}', text), timestamp }] : [];
  }

  if (RESULT_TOOL_NAMES[type]) {
    const text = resultText(step);
    if (text) {
      out.push({
        kind: 'tool-result',
        text,
        timestamp,
        toolName: RESULT_TOOL_NAMES[type],
      });
    }
    return out;
  }

  return out;
}

class AntigravityAdapter implements AgentAdapter {
  readonly id = 'antigravity' as const;
  readonly displayName = 'Antigravity CLI';
  readonly icon = 'sparkle';

  private primaryRoot(opts: AgentOptions): string {
    return (
      opts.dataDirOverride ||
      path.join(opts.homeDir, '.gemini', 'antigravity-cli')
    );
  }

  private desktopRoot(opts: AgentOptions): string {
    if (opts.dataDirOverride) return '';
    return path.join(opts.homeDir, '.gemini', 'antigravity');
  }

  private roots(opts: AgentOptions): string[] {
    const roots = [this.primaryRoot(opts)];
    const desktop = this.desktopRoot(opts);
    if (desktop && desktop !== roots[0] && pathExists(desktop)) {
      roots.push(desktop);
    }
    return roots;
  }

  dataDir(opts: AgentOptions): string {
    const primary = this.primaryRoot(opts);
    if (opts.dataDirOverride || pathExists(primary)) return primary;
    const desktop = this.desktopRoot(opts);
    return desktop && pathExists(desktop) ? desktop : primary;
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
        label: 'settings.json',
        description: t('User settings'),
        path: path.join(root, 'settings.json'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'keybindings.json',
        description: t('User settings'),
        path: path.join(root, 'keybindings.json'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'mcp_config.json',
        description: t('User settings'),
        path: path.join(root, 'mcp_config.json'),
        scope: 'user',
        exists: false,
      },
    ];
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private async loadHistory(
    root: string
  ): Promise<Map<string, AntigravityHistoryAgg>> {
    const file = path.join(root, 'history.jsonl');
    const map = new Map<string, AntigravityHistoryAgg>();
    if (!pathExists(file)) return map;
    try {
      await readJsonlLines(file, (line) => {
        const entry = parseJsonLine(line);
        if (!entry) return;
        const id =
          typeof entry.conversationId === 'string'
            ? entry.conversationId
            : '';
        if (!id) return;
        let agg = map.get(id);
        if (!agg) {
          agg = {};
          map.set(id, agg);
        }
        if (typeof entry.workspace === 'string' && entry.workspace) {
          agg.workspace = entry.workspace;
        }
        if (typeof entry.display === 'string' && entry.display.trim()) {
          if (!agg.firstPrompt) agg.firstPrompt = entry.display;
        }
        const ts = toMillis(entry.timestamp);
        if (ts) {
          agg.lastTimestamp =
            agg.lastTimestamp === undefined
              ? ts
              : Math.max(agg.lastTimestamp, ts);
        }
      });
    } catch {
      // history.jsonl is optional
    }
    return map;
  }

  private async loadCache(
    root: string
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const file = path.join(root, 'cache', 'last_conversations.json');
    try {
      const data = JSON.parse(
        (await fs.promises.readFile(file, 'utf8')).replace(/^﻿/, '')
      );
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        for (const [workspace, id] of Object.entries(data)) {
          if (typeof id === 'string' && id && !map.has(id)) {
            map.set(id, workspace);
          }
        }
      }
    } catch {
      // cache file is optional
    }
    return map;
  }

  private async loadProjectConfigs(
    opts: AgentOptions
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const dir = path.join(opts.homeDir, '.gemini', 'config', 'projects');
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return map;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const data = JSON.parse(
          await fs.promises.readFile(path.join(dir, entry.name), 'utf8')
        );
        const id =
          typeof data?.id === 'string'
            ? data.id
            : path.basename(entry.name, '.json');
        let workspace =
          typeof data?.name === 'string' && path.isAbsolute(data.name)
            ? data.name
            : '';
        const resources = data?.projectResources?.resources;
        if (!workspace && Array.isArray(resources)) {
          for (const resource of resources) {
            const uri = resource?.gitFolder?.folderUri;
            if (typeof uri === 'string' && uri.startsWith('file://')) {
              try {
                workspace = fileURLToPath(uri);
              } catch {
                // ignore malformed URIs
              }
              if (workspace) break;
            }
          }
        }
        if (id && workspace) map.set(id, workspace);
      } catch {
        // ignore malformed project files
      }
    }
    return map;
  }

  private async loadLogProjectMap(
    root: string,
    opts: AgentOptions
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const projectMap = await this.loadProjectConfigs(opts);
    const logDir = path.join(root, 'log');
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(logDir, { withFileTypes: true });
    } catch {
      return map;
    }
    const files: Array<{ file: string; mtime: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^cli-.*\.log$/i.test(entry.name)) continue;
      const file = path.join(logDir, entry.name);
      const stat = await statSafe(file);
      if (!stat || stat.size > MAX_LOG_BYTES) continue;
      files.push({ file, mtime: stat.mtimeMs });
    }
    files.sort((a, b) => b.mtime - a.mtime);
    for (const { file } of files.slice(0, MAX_LOG_FILES)) {
      let text: string;
      try {
        text = await fs.promises.readFile(file, 'utf8');
      } catch {
        continue;
      }
      let currentProjectId = '';
      for (const line of text.split(/\r?\n/)) {
        const using = /using project "(.+)" \(id=([^)]+)\)/.exec(line);
        if (using) {
          currentProjectId = using[2];
          if (!projectMap.has(currentProjectId)) {
            projectMap.set(currentProjectId, using[1]);
          }
          continue;
        }
        const projectRef = /Conversation using project ID:\s*([A-Za-z0-9-]+)/.exec(
          line
        );
        if (projectRef) {
          currentProjectId = projectRef[1];
          continue;
        }
        const created = /Created conversation\s+([A-Za-z0-9-]+)/.exec(line);
        if (created && currentProjectId) {
          const workspace = projectMap.get(currentProjectId);
          if (workspace) map.set(created[1], workspace);
        }
      }
    }
    return map;
  }

  private async loadSummaryTitles(
    root: string
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const dbPath = path.join(root, 'conversation_summaries.db');
    if (!pathExists(dbPath)) return map;
    const sqlite = getNodeSqlite();
    if (!sqlite) return map;
    let db: any;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name?: unknown }>;
      for (const table of tables) {
        const tableName = typeof table.name === 'string' ? table.name : '';
        if (!tableName) continue;
        const quoted = `"${tableName.replace(/"/g, '""')}"`;
        const columns = db
          .prepare(`PRAGMA table_info(${quoted})`)
          .all() as Array<{ name?: unknown }>;
        const names = columns
          .map((column) => (typeof column.name === 'string' ? column.name : ''))
          .filter(Boolean);
        const idColumn = ['conversation_id', 'conversationId', 'id'].find((name) =>
          names.includes(name)
        );
        const titleColumn = ['title', 'name', 'summary'].find((name) =>
          names.includes(name)
        );
        if (!idColumn || !titleColumn) continue;
        const rows = db
          .prepare(
            `SELECT "${idColumn}" AS id, "${titleColumn}" AS title FROM ${quoted}`
          )
          .all() as Array<{ id?: unknown; title?: unknown }>;
        for (const row of rows) {
          const id = row.id === undefined || row.id === null ? '' : String(row.id);
          const title = typeof row.title === 'string' ? row.title.trim() : '';
          if (id && title) map.set(id, title);
        }
      }
    } catch {
      // database may be locked or schema may have changed
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
    return map;
  }

  private sessionIdFromFile(file: string): string {
    const marker = `${path.sep}brain${path.sep}`;
    const index = file.indexOf(marker);
    if (index < 0) return '';
    const rest = file.slice(index + marker.length).split(path.sep);
    return rest[0] || '';
  }

  private async readMeta(
    file: string,
    stat: fs.Stats
  ): Promise<AntigravityMeta> {
    const meta: AntigravityMeta = { promptCount: 0 };
    const apply = (step: AntigravityStep, fromHead: boolean): void => {
      const ts = toMillis(step.created_at);
      if (ts) {
        meta.lastTimestamp =
          meta.lastTimestamp === undefined
            ? ts
            : Math.max(meta.lastTimestamp, ts);
      }
      if (step.type === 'USER_INPUT' && step.source === 'USER_EXPLICIT') {
        const text = extractUserInput(step.content);
        if (text && !isControlText(text)) {
          meta.promptCount += 1;
          if (fromHead && !meta.firstPrompt) {
            const clean = collapseWhitespace(text);
            if (isMeaningfulPrompt(clean)) meta.firstPrompt = text;
          }
        }
      }
    };
    const head = await readHeadLines(file, HEAD_BYTES);
    const tailBytes = Math.min(TAIL_BYTES, Math.max(0, stat.size - HEAD_BYTES));
    const tail = tailBytes > 0 ? await readTailLines(file, tailBytes) : [];
    for (const line of head) {
      const step = parseJsonLine(line);
      if (step) apply(step, true);
    }
    for (const line of tail) {
      const step = parseJsonLine(line);
      if (step) apply(step, false);
    }
    return meta;
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const byId = new Map<string, SessionInfo>();
    for (const root of this.roots(opts)) {
      const history = await this.loadHistory(root);
      const cache = await this.loadCache(root);
      const logs = await this.loadLogProjectMap(root, opts);
      const titles = await this.loadSummaryTitles(root);
      const files = await listFilesRecursive(
        path.join(root, 'brain'),
        6,
        (name) => name === 'transcript_full.jsonl' || name === 'transcript.jsonl'
      );
      const preferred = new Map<string, string>();
      for (const file of files) {
        const id = this.sessionIdFromFile(file);
        if (!id) continue;
        const existing = preferred.get(id);
        if (
          !existing ||
          (file.endsWith('transcript_full.jsonl') &&
            !existing.endsWith('transcript_full.jsonl'))
        ) {
          preferred.set(id, file);
        }
      }
      for (const [id, file] of preferred) {
        const stat = await statSafe(file);
        if (!stat) continue;
        let meta: AntigravityMeta = { promptCount: 0 };
        try {
          meta = await this.readMeta(file, stat);
        } catch {
          // use history metadata only
        }
        const historyEntry = history.get(id);
        const title =
          cleanTitle(titles.get(id)) ||
          cleanTitle(meta.firstPrompt) ||
          cleanTitle(historyEntry?.firstPrompt) ||
          shortId(id);
        const lastActive = Math.max(
          stat.mtimeMs,
          meta.lastTimestamp ?? 0,
          historyEntry?.lastTimestamp ?? 0
        );
        const existing = byId.get(id);
        if (existing && existing.lastActive >= lastActive) continue;
        byId.set(id, {
          agent: 'antigravity',
          id,
          title,
          titleSource: titles.has(id)
            ? 'custom'
            : meta.firstPrompt || historyEntry?.firstPrompt
              ? 'prompt'
              : 'id',
          projectPath:
            historyEntry?.workspace ||
            cache.get(id) ||
            logs.get(id) ||
            '',
          filePath: file,
          lastActive,
          size: stat.size,
          promptCount: meta.promptCount,
        });
      }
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
    let lastToolName = '';
    await readJsonlLines(session.filePath, (line) => {
      const step = parseJsonLine(line) as AntigravityStep | undefined;
      if (!step) return;
      const converted = convertAntigravityStep(step);
      for (const event of converted) {
        if (event.kind === 'tool') lastToolName = event.toolName || '';
        if (event.kind === 'tool-result' && lastToolName) {
          event.toolName = lastToolName;
          lastToolName = '';
        }
        if (!event.text && !event.toolName) continue;
        events.push(event);
        total += 1;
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
    const sessionDir = path.dirname(
      path.dirname(path.dirname(session.filePath))
    );
    const root = path.dirname(path.dirname(sessionDir));
    await fs.promises.rm(sessionDir, { recursive: true, force: true });
    for (const suffix of ['.db', '.db-wal', '.db-shm']) {
      await fs.promises.rm(
        path.join(root, 'conversations', `${session.id}${suffix}`),
        { force: true }
      );
    }
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'agy').trim() || 'agy';
    return {
      command,
      args: ['--conversation', session.id, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'agy').trim() || 'agy';
    const args = [...opts.extraArgs];
    // agy uses --prompt-interactive to pass the initial prompt into its interactive TUI
    if (prompt && prompt.trim()) {
      args.push('--prompt-interactive', prompt);
    }
    return { command, args };
  }

  invalidateCaches(): void {
    // no in-memory cache
  }
}

export const antigravityAdapter: AgentAdapter = new AntigravityAdapter();
