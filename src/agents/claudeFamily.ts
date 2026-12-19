import * as fs from 'fs';
import * as path from 'path';
import {
  AgentAdapter,
  AgentId,
  AgentOptions,
  AgentStatus,
  ConfigFileInfo,
  SessionInfo,
  TitleSource,
  TranscriptEvent,
  TranscriptResult,
} from '../core/types';
import { FileCache } from '../core/cache';
import { findExecutable } from '../core/executable';
import { t } from '../core/i18n';
import {
  atomicWriteFile,
  collapseWhitespace,
  decodeClaudeProjectDir,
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

const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 160 * 1024;
const TITLE_MAX = 120;
const TOOL_TEXT_MAX = 8000;
const TOOL_INPUT_MAX = 4000;

export interface ClaudeFamilyConfig {
  id: AgentId;
  displayName: string;
  icon: string;
  /** Configuration directory name, for example `.claude` */
  configDirName: string;
  /** Project config directory name; defaults to configDirName */
  projectConfigDirName?: string;
  /** Session directory name; defaults to `projects` */
  projectsSubdir?: string;
  /** History index file, relative to the config directory; empty means no index is maintained */
  historyFileName?: string;
  /** Legacy index file, relative to the home directory; empty means it is not read */
  legacyFileName?: string;
  defaultBinary: string;
  /** Override config directory resolution (for example, the Qoder China edition) */
  rootDir?: (opts: AgentOptions) => string;
  /** Resume arguments (excluding extraArgs) */
  resumeArgs: (sessionId: string) => string[];
}

interface ClaudeFileMeta {
  customTitle?: string;
  aiTitle?: string;
  summary?: string;
  lastPrompt?: string;
  firstUserText?: string;
  cwd?: string;
  firstCwd?: string;
  lastTimestamp?: number;
  firstTimestamp?: number;
  userMessages: number;
  continuedIn?: string;
}

interface ScannedClaudeSession {
  session: SessionInfo;
  continuedIn?: string;
}

interface ClaudeHistoryAgg {
  project?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  firstTs?: number;
  lastTs?: number;
  count: number;
}

interface ClaudeLegacyEntry {
  project?: string;
  display?: string;
  summary?: string;
}

interface TitleChoice {
  title: string;
  source: TitleSource;
}

function cleanTitle(text: string | undefined): string {
  if (!text) return '';
  return truncate(collapseWhitespace(text), TITLE_MAX);
}

function pickTitle(
  meta: ClaudeFileMeta,
  history: ClaudeHistoryAgg | undefined,
  legacy: ClaudeLegacyEntry | undefined
): TitleChoice {
  const candidates: Array<[string | undefined, TitleSource]> = [
    [meta.customTitle, 'custom'],
    [meta.aiTitle, 'ai'],
    [meta.summary, 'summary'],
    [history?.firstPrompt, 'history'],
    [legacy?.summary, 'history'],
    [meta.firstUserText, 'prompt'],
    [meta.lastPrompt, 'prompt'],
    [history?.lastPrompt, 'history'],
    [legacy?.display, 'history'],
  ];
  for (const [raw, source] of candidates) {
    const title = cleanTitle(raw);
    if (title) return { title, source };
  }
  return { title: '', source: 'id' };
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    if (typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n\n');
}

function isHumanUserEvent(event: Record<string, any>): boolean {
  if (event.isMeta) return false;
  const origin = event.origin;
  if (origin && typeof origin === 'object' && typeof origin.kind === 'string') {
    if (origin.kind !== 'human') return false;
  }
  const content = event.message?.content;
  if (Array.isArray(content)) {
    if (content.some((block: any) => block?.type === 'tool_result')) return false;
  }
  const text = extractTextFromContent(content);
  return !isControlText(text);
}

function formatToolInput(input: unknown): string {
  if (input === undefined || input === null) return '';
  if (typeof input === 'string') return truncate(input, TOOL_INPUT_MAX);
  try {
    return truncate(JSON.stringify(input, null, 2), TOOL_INPUT_MAX);
  } catch {
    return truncate(String(input), TOOL_INPUT_MAX);
  }
}

function convertUserEvent(event: Record<string, any>): TranscriptEvent[] {
  if (event.isMeta) return [];
  const timestamp = toMillis(event.timestamp);
  const content = event.message?.content;
  const out: TranscriptEvent[] = [];
  const originKind =
    event.origin && typeof event.origin === 'object'
      ? event.origin.kind
      : undefined;
  const allowText = !originKind || originKind === 'human';

  if (typeof content === 'string') {
    if (allowText && !isControlText(content)) {
      out.push({ kind: 'user', text: stripAnsi(content), timestamp });
    }
    return out;
  }
  if (!Array.isArray(content)) return out;

  let userText = '';
  let imageCount = 0;
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    if (block.type === 'text' && typeof block.text === 'string') {
      userText += (userText ? '\n\n' : '') + block.text;
    } else if (block.type === 'image') {
      imageCount++;
    }
  }
  if (allowText && userText && !isControlText(userText)) {
    out.push({ kind: 'user', text: stripAnsi(userText).trim(), timestamp });
  }
  if (imageCount > 0) {
    out.push({
      kind: 'user',
      text: t('[{0} image(s)]', imageCount),
      timestamp,
    });
  }

  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    if (block.type !== 'tool_result') continue;
    const raw =
      typeof block.content === 'string'
        ? block.content
        : extractTextFromContent(block.content);
    const text = stripAnsi(raw || '').trim();
    out.push({
      kind: 'tool-result',
      text: truncate(block.is_error ? `❌ ${text}` : text, TOOL_TEXT_MAX),
      timestamp,
      toolName:
        typeof block.tool_use_id === 'string'
          ? shortId(block.tool_use_id)
          : undefined,
    });
  }
  return out;
}

function convertAssistantEvent(event: Record<string, any>): TranscriptEvent[] {
  const timestamp = toMillis(event.timestamp);
  const content = event.message?.content;
  if (typeof content === 'string') {
    return content.trim()
      ? [{ kind: 'assistant', text: content, timestamp }]
      : [];
  }
  if (!Array.isArray(content)) return [];

  const out: TranscriptEvent[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    switch (block.type) {
      case 'text':
        if (typeof block.text === 'string' && block.text.trim()) {
          out.push({ kind: 'assistant', text: block.text, timestamp });
        }
        break;
      case 'thinking':
        if (typeof block.thinking === 'string' && block.thinking.trim()) {
          out.push({ kind: 'thinking', text: block.thinking, timestamp });
        }
        break;
      case 'redacted_thinking':
        out.push({
          kind: 'thinking',
          text: t('(Thinking content hidden)'),
          timestamp,
        });
        break;
      case 'tool_use':
      case 'server_tool_use':
      case 'mcp_tool_use':
        out.push({
          kind: 'tool',
          toolName:
            typeof block.name === 'string' ? block.name : 'tool',
          text: formatToolInput(block.input),
          timestamp,
        });
        break;
      case 'web_search_tool_result':
      case 'code_execution_tool_result':
      case 'mcp_tool_result': {
        const text = extractTextFromContent(block.content);
        out.push({
          kind: 'tool-result',
          text: truncate(stripAnsi(text), TOOL_TEXT_MAX),
          timestamp,
        });
        break;
      }
      default:
        break;
    }
  }
  return out;
}

function convertClaudeEvent(event: Record<string, any>): TranscriptEvent[] {
  const type = event.type;
  const timestamp = toMillis(event.timestamp);
  switch (type) {
    case 'user':
      return convertUserEvent(event);
    case 'assistant':
      return convertAssistantEvent(event);
    case 'system':
      if (event.subtype === 'compact_boundary') {
        return [
          { kind: 'system', text: t('— Context compacted —'), timestamp },
        ];
      }
      return [];
    case 'queue-operation':
    case 'summary':
    case 'custom-title':
    case 'ai-title':
    case 'last-prompt':
    case 'attachment':
    case 'api-request':
    case 'api-request-blob':
    case 'api-request-route':
    case 'api-request-shape':
    case 'file-history-snapshot':
    case 'file-history-delta':
    case 'mode':
    case 'permission-mode':
    case 'atis-latch':
    case 'tools-used':
    case 'cost-state':
    case 'continued-in':
      return [];
    default:
      return [];
  }
}

function isSafeSessionFileId(id: string): boolean {
  return (
    Boolean(id) &&
    id !== '.' &&
    id !== '..' &&
    /^[A-Za-z0-9._-]+$/.test(id)
  );
}

/**
 * Claude Code may continue a session in a new JSONL file and append a `continued-in` event to the old file.
 * The new file replays the full transcript, so hide superseded files and merge them into the latest session.
 * Only files in the same project directory are linked to avoid merging copied transcripts from other projects.
 */
function mergeContinuedSessions(
  scanned: ScannedClaudeSession[]
): SessionInfo[] {
  const keyOf = (filePath: string, sessionId: string): string =>
    `${path.dirname(filePath)}\0${sessionId}`;
  const byKey = new Map<string, ScannedClaudeSession>();
  for (const item of scanned) {
    if (!item.session.filePath) continue;
    const key = keyOf(item.session.filePath, item.session.id);
    if (!byKey.has(key)) byKey.set(key, item);
  }

  const next = new Map<ScannedClaudeSession, ScannedClaudeSession>();
  for (const item of scanned) {
    if (!item.continuedIn || !item.session.filePath) continue;
    const target = byKey.get(
      keyOf(item.session.filePath, item.continuedIn)
    );
    if (target && target !== item) next.set(item, target);
  }

  const resolve = (
    start: ScannedClaudeSession
  ): { final: ScannedClaudeSession; superseded: ScannedClaudeSession[] } | undefined => {
    const pathItems: ScannedClaudeSession[] = [start];
    const seen = new Set<ScannedClaudeSession>([start]);
    let current = start;
    for (;;) {
      const target = next.get(current);
      if (!target) break;
      if (seen.has(target)) return undefined;
      seen.add(target);
      pathItems.push(target);
      current = target;
    }
    return {
      final: current,
      superseded: pathItems.slice(0, -1),
    };
  };

  const hidden = new Set<ScannedClaudeSession>();
  const predecessorDepth = new Map<
    ScannedClaudeSession,
    Map<ScannedClaudeSession, number>
  >();
  for (const item of scanned) {
    const resolved = resolve(item);
    if (!resolved || resolved.superseded.length === 0) continue;
    let depths = predecessorDepth.get(resolved.final);
    if (!depths) {
      depths = new Map<ScannedClaudeSession, number>();
      predecessorDepth.set(resolved.final, depths);
    }
    // Earlier sessions in the chain resolve through more hops; the hop count gives oldest-first order.
    const chainLength = resolved.superseded.length;
    resolved.superseded.forEach((superseded, index) => {
      hidden.add(superseded);
      const depth = chainLength - index;
      const existing = depths.get(superseded) ?? 0;
      if (depth > existing) depths.set(superseded, depth);
    });
  }

  const merged: SessionInfo[] = [];
  for (const item of scanned) {
    if (hidden.has(item)) continue;
    const session: SessionInfo = { ...item.session };
    const depths = predecessorDepth.get(item);
    if (depths && depths.size > 0) {
      const predecessors = [...depths.entries()]
        .sort((a, b) => {
          if (a[1] !== b[1]) return b[1] - a[1];
          return a[0].session.lastActive - b[0].session.lastActive;
        })
        .map(([predecessor]) => predecessor.session)
        .filter(
          (predecessor, index, list) =>
            predecessor.id !== session.id &&
            list.findIndex((entry) => entry.id === predecessor.id) === index
        );
      if (predecessors.length > 0) {
        session.continuedFrom = predecessors.map(
          (predecessor) => predecessor.id
        );
        session.promptCount += predecessors.reduce(
          (sum, predecessor) => sum + predecessor.promptCount,
          0
        );
        session.size += predecessors.reduce(
          (sum, predecessor) => sum + predecessor.size,
          0
        );
        session.lastActive = Math.max(
          session.lastActive,
          ...predecessors.map((predecessor) => predecessor.lastActive)
        );
        if (!session.projectPath) {
          session.projectPath =
            predecessors.find((predecessor) => predecessor.projectPath)
              ?.projectPath ?? '';
        }
        if (session.titleSource === 'id') {
          const titled = predecessors.find(
            (predecessor) => predecessor.titleSource !== 'id'
          );
          if (titled) {
            session.title = titled.title;
            session.titleSource = titled.titleSource;
          }
        }
      }
    }
    merged.push(session);
  }
  return merged;
}

class ClaudeFamilyAdapter implements AgentAdapter {
  readonly id: AgentId;
  readonly displayName: string;
  readonly icon: string;

  private readonly metaCache = new FileCache<ClaudeFileMeta>();
  private readonly historyCache = new FileCache<
    Map<string, ClaudeHistoryAgg>
  >();
  private readonly legacyCache = new FileCache<
    Map<string, ClaudeLegacyEntry>
  >();

  constructor(private readonly config: ClaudeFamilyConfig) {
    this.id = config.id;
    this.displayName = config.displayName;
    this.icon = config.icon;
  }

  private rootDir(opts: AgentOptions): string {
    return (
      this.config.rootDir?.(opts) ||
      path.join(opts.homeDir, this.config.configDirName)
    );
  }

  private historyPath(opts: AgentOptions): string {
    if (!this.config.historyFileName) return '';
    return path.join(this.rootDir(opts), this.config.historyFileName);
  }

  private legacyPath(opts: AgentOptions): string {
    if (!this.config.legacyFileName) return '';
    return path.join(opts.homeDir, this.config.legacyFileName);
  }

  dataDir(opts: AgentOptions): string {
    return (
      opts.dataDirOverride ||
      path.join(
        this.rootDir(opts),
        this.config.projectsSubdir || 'projects'
      )
    );
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const resolved = findExecutable(opts.binaryPath, opts.platform);
    const dir = this.dataDir(opts);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: dir,
      dataExists:
        pathExists(dir) ||
        pathExists(this.rootDir(opts)) ||
        pathExists(this.legacyPath(opts)),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const root = this.rootDir(opts);
    const projectConfigDir =
      this.config.projectConfigDirName || this.config.configDirName;
    const files: ConfigFileInfo[] = [
      {
        label: 'settings.json',
        description: t('User settings'),
        path: path.join(root, 'settings.json'),
        scope: 'user',
        exists: false,
      },
      {
        label: 'settings.local.json',
        description: t('User local settings'),
        path: path.join(root, 'settings.local.json'),
        scope: 'user',
        exists: false,
      },
    ];
    if (projectPath) {
      files.push(
        {
          label: `${projectConfigDir}/settings.json`,
          description: t('Project settings'),
          path: path.join(projectPath, projectConfigDir, 'settings.json'),
          scope: 'project',
          exists: false,
        },
        {
          label: `${projectConfigDir}/settings.local.json`,
          description: t('Project local settings'),
          path: path.join(
            projectPath,
            projectConfigDir,
            'settings.local.json'
          ),
          scope: 'project',
          exists: false,
        },
        {
          label: '.mcp.json',
          description: t('Project MCP config'),
          path: path.join(projectPath, '.mcp.json'),
          scope: 'project',
          exists: false,
        }
      );
    }
    for (const file of files) file.exists = pathExists(file.path);
    return files;
  }

  private async loadHistory(
    opts: AgentOptions
  ): Promise<Map<string, ClaudeHistoryAgg>> {
    const file = this.historyPath(opts);
    if (!file) return new Map();
    const stat = await statSafe(file);
    if (!stat) return new Map();
    try {
      return await this.historyCache.get(file, stat, async () => {
        const map = new Map<string, ClaudeHistoryAgg>();
        await readJsonlLines(file, (line) => {
          const entry = parseJsonLine(line);
          if (!entry) return;
          const sessionId =
            typeof entry.sessionId === 'string' ? entry.sessionId : '';
          if (!sessionId) return;
          let agg = map.get(sessionId);
          if (!agg) {
            agg = { count: 0 };
            map.set(sessionId, agg);
          }
          const project =
            typeof entry.project === 'string' ? entry.project : '';
          if (project) agg.project = project;
          const display =
            typeof entry.display === 'string' ? entry.display : '';
          const ts = toMillis(entry.timestamp);
          if (ts) {
            agg.firstTs =
              agg.firstTs === undefined ? ts : Math.min(agg.firstTs, ts);
            agg.lastTs =
              agg.lastTs === undefined ? ts : Math.max(agg.lastTs, ts);
          }
          agg.count += 1;
          if (display && isMeaningfulPrompt(display)) {
            const clean = truncate(collapseWhitespace(display), TITLE_MAX);
            if (!agg.firstPrompt) agg.firstPrompt = clean;
            agg.lastPrompt = clean;
          }
        });
        return map;
      });
    } catch {
      return new Map();
    }
  }

  private async loadLegacyIndex(
    opts: AgentOptions
  ): Promise<Map<string, ClaudeLegacyEntry>> {
    const file = this.legacyPath(opts);
    if (!file) return new Map();
    const stat = await statSafe(file);
    if (!stat || stat.size > 64 * 1024 * 1024) return new Map();
    try {
      return await this.legacyCache.get(file, stat, async () => {
        const map = new Map<string, ClaudeLegacyEntry>();
        let text: string;
        try {
          text = await fs.promises.readFile(file, 'utf8');
        } catch {
          return map;
        }
        let data: any;
        try {
          data = JSON.parse(text);
        } catch {
          return map;
        }
        const projects = data?.projects;
        if (!projects || typeof projects !== 'object') return map;
        for (const [projectPath, info] of Object.entries<any>(projects)) {
          const history = Array.isArray(info?.history) ? info.history : [];
          for (const entry of history) {
            const sessionId =
              typeof entry?.sessionId === 'string' ? entry.sessionId : '';
            if (!sessionId) continue;
            const existing = map.get(sessionId);
            const next: ClaudeLegacyEntry = {
              project: projectPath || existing?.project,
              display:
                typeof entry.display === 'string'
                  ? entry.display
                  : existing?.display,
              summary:
                typeof entry.summary === 'string'
                  ? entry.summary
                  : existing?.summary,
            };
            map.set(sessionId, next);
          }
        }
        return map;
      });
    } catch {
      return new Map();
    }
  }

  private async readFileMeta(
    file: string,
    stat: fs.Stats
  ): Promise<ClaudeFileMeta> {
    return this.metaCache.get(file, stat, async () => {
      const head = await readHeadLines(file, HEAD_BYTES);
      const tailBytes = Math.min(
        TAIL_BYTES,
        Math.max(0, stat.size - HEAD_BYTES)
      );
      const tail = tailBytes > 0 ? await readTailLines(file, tailBytes) : [];
      const meta: ClaudeFileMeta = { userMessages: 0 };

      const apply = (line: string, fromHead: boolean): void => {
        const event = parseJsonLine(line);
        if (!event) return;
        const ts = toMillis(event.timestamp);
        if (ts) {
          meta.firstTimestamp =
            meta.firstTimestamp === undefined
              ? ts
              : Math.min(meta.firstTimestamp, ts);
          meta.lastTimestamp =
            meta.lastTimestamp === undefined
              ? ts
              : Math.max(meta.lastTimestamp, ts);
        }
        switch (event.type) {
          case 'custom-title':
            if (
              typeof event.customTitle === 'string' &&
              event.customTitle.trim()
            ) {
              meta.customTitle = event.customTitle.trim();
            }
            break;
          case 'ai-title':
            if (typeof event.aiTitle === 'string' && event.aiTitle.trim()) {
              meta.aiTitle = event.aiTitle.trim();
            }
            break;
          case 'continued-in':
            if (
              typeof event.continuedInSessionId === 'string' &&
              event.continuedInSessionId.trim()
            ) {
              meta.continuedIn = event.continuedInSessionId.trim();
            }
            break;
          case 'summary':
            if (typeof event.summary === 'string' && event.summary.trim()) {
              meta.summary = event.summary.trim();
            }
            break;
          case 'last-prompt':
            if (
              typeof event.lastPrompt === 'string' &&
              event.lastPrompt.trim()
            ) {
              meta.lastPrompt = event.lastPrompt;
            }
            break;
          case 'user': {
            if (isHumanUserEvent(event)) {
              meta.userMessages += 1;
              if (fromHead && !meta.firstUserText) {
                const text = extractTextFromContent(event.message?.content);
                if (text && !isControlText(text)) {
                  meta.firstUserText = text;
                }
              }
            }
            break;
          }
          default:
            break;
        }
        // Tool calls can record a cwd for a subdirectory. The first cwd is the directory where the
        // session started and identifies its project; later values only describe where a command ran.
        if (typeof event.cwd === 'string' && event.cwd) {
          if (!meta.firstCwd) meta.firstCwd = event.cwd;
          meta.cwd = event.cwd;
        }
        const attachment = event.attachment;
        if (
          attachment &&
          typeof attachment === 'object' &&
          typeof attachment.snapshot?.workingDirectory === 'string'
        ) {
          if (!meta.firstCwd) {
            meta.firstCwd = attachment.snapshot.workingDirectory;
          }
          meta.cwd = attachment.snapshot.workingDirectory;
        }
      };

      for (const line of head) apply(line, true);
      for (const line of tail) apply(line, false);
      return meta;
    });
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const projectsDir = this.dataDir(opts);
    let dirs: fs.Dirent[];
    try {
      dirs = await fs.promises.readdir(projectsDir, {
        withFileTypes: true,
      });
    } catch {
      return [];
    }

    const [history, legacy] = await Promise.all([
      this.loadHistory(opts),
      this.loadLegacyIndex(opts),
    ]);

    const scanned: ScannedClaudeSession[] = [];
    const validMetaKeys = new Set<string>();

    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const dirPath = path.join(projectsDir, dir.name);
      let files: fs.Dirent[];
      try {
        files = await fs.promises.readdir(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        if (file.name.startsWith('agent-')) continue;
        const sessionId = file.name.slice(0, -'.jsonl'.length);
        if (!sessionId) continue;
        const filePath = path.join(dirPath, file.name);
        const stat = await statSafe(filePath);
        if (!stat) continue;
        validMetaKeys.add(filePath);

        let meta: ClaudeFileMeta;
        try {
          meta = await this.readFileMeta(filePath, stat);
        } catch {
          meta = { userMessages: 0 };
        }
        const historyEntry = history.get(sessionId);
        const legacyEntry = legacy.get(sessionId);
        const choice = pickTitle(meta, historyEntry, legacyEntry);
        const decoded = decodeClaudeProjectDir(dir.name, opts.platform);
        // When a project directory is moved manually, the transcript may still contain the old cwd. Prefer the
        // session start directory, then the first candidate path that exists, so a mid-session `cd` does not
        // change the project while a renamed project is still recognized after a refresh.
        const candidates = [
          meta.firstCwd,
          meta.cwd,
          historyEntry?.project,
          legacyEntry?.project,
          decoded,
        ];
        const projectPath =
          candidates.find(
            (candidate): candidate is string =>
              typeof candidate === 'string' &&
              candidate.length > 0 &&
              pathExists(candidate)
          ) ||
          meta.firstCwd ||
          meta.cwd ||
          historyEntry?.project ||
          legacyEntry?.project ||
          decoded;
        const lastActive = Math.max(
          stat.mtimeMs,
          historyEntry?.lastTs ?? 0,
          meta.lastTimestamp ?? 0
        );

        scanned.push({
          session: {
            agent: this.id,
            id: sessionId,
            title: choice.title || shortId(sessionId),
            titleSource: choice.title ? choice.source : 'id',
            projectPath,
            filePath,
            lastActive,
            size: stat.size,
            promptCount: historyEntry?.count ?? meta.userMessages,
          },
          continuedIn: meta.continuedIn,
        });
      }
    }

    this.metaCache.prune(validMetaKeys);
    const sessions = mergeContinuedSessions(scanned);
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
    let truncated = false;
    let customTitle = '';
    let aiTitle = '';
    let summary = '';

    await readJsonlLines(session.filePath, (line) => {
      const event = parseJsonLine(line);
      if (!event) return;
      if (
        event.type === 'custom-title' &&
        typeof event.customTitle === 'string'
      ) {
        if (event.customTitle.trim()) customTitle = event.customTitle.trim();
      } else if (
        event.type === 'ai-title' &&
        typeof event.aiTitle === 'string'
      ) {
        if (event.aiTitle.trim()) aiTitle = event.aiTitle.trim();
      } else if (
        event.type === 'summary' &&
        typeof event.summary === 'string'
      ) {
        if (event.summary.trim()) summary = event.summary.trim();
      }
      if (event.isSidechain === true) return;
      for (const converted of convertClaudeEvent(event)) {
        if (!converted.text && !converted.toolName) continue;
        events.push(converted);
        total += 1;
        if (events.length > maxEvents * 2) {
          events.splice(0, events.length - maxEvents);
          truncated = true;
        }
      }
    });

    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
      truncated = true;
    }

    return {
      title:
        cleanTitle(customTitle) ||
        cleanTitle(aiTitle) ||
        cleanTitle(summary) ||
        session.title,
      events,
      total,
      truncated,
    };
  }

  async deleteSession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    const sessionIds = new Set<string>([
      session.id,
      ...(session.continuedFrom ?? []),
    ]);
    const directory = session.filePath
      ? path.dirname(session.filePath)
      : '';
    for (const id of sessionIds) {
      if (!isSafeSessionFileId(id)) continue;
      const transcriptFile =
        id === session.id && session.filePath
          ? session.filePath
          : directory
            ? path.join(directory, `${id}.jsonl`)
            : '';
      if (transcriptFile) {
        await fs.promises.rm(transcriptFile, { force: true });
        this.metaCache.delete(transcriptFile);
      }
      if (directory) {
        const subagentDir = path.join(directory, id);
        await fs.promises.rm(subagentDir, { recursive: true, force: true });
      }
    }
    // Index cleanup failure must not affect an already completed transcript deletion
    try {
      await this.removeHistoryEntries(opts, sessionIds);
    } catch {
      // ignore a read-only or locked history.jsonl
    }
  }

  private async removeHistoryEntries(
    opts: AgentOptions,
    sessionIds: ReadonlySet<string>
  ): Promise<void> {
    const file = this.historyPath(opts);
    if (!file || !pathExists(file)) return;
    this.historyCache.delete(file);
    let text: string;
    try {
      text = await fs.promises.readFile(file, 'utf8');
    } catch {
      return;
    }
    const lines = text.split(/\r?\n/);
    const kept: string[] = [];
    let changed = false;
    for (const line of lines) {
      if (!line.trim()) {
        kept.push(line);
        continue;
      }
      const entry = parseJsonLine(line);
      if (
        entry &&
        typeof entry.sessionId === 'string' &&
        sessionIds.has(entry.sessionId)
      ) {
        changed = true;
        continue;
      }
      kept.push(line);
    }
    if (!changed) return;
    const next = kept.join('\n').replace(/\n+$/, '') + '\n';
    await atomicWriteFile(file, next);
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command =
      (opts.binaryPath || this.config.defaultBinary).trim() ||
      this.config.defaultBinary;
    return {
      command,
      args: [...this.config.resumeArgs(session.id), ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command =
      (opts.binaryPath || this.config.defaultBinary).trim() ||
      this.config.defaultBinary;
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt);
    return { command, args };
  }

  invalidateCaches(): void {
    this.metaCache.clear();
    this.historyCache.clear();
    this.legacyCache.clear();
  }
}

export function createClaudeFamilyAdapter(
  config: ClaudeFamilyConfig
): AgentAdapter {
  return new ClaudeFamilyAdapter(config);
}
