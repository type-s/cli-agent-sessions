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

/** Prompt wrapper blocks injected by MiniMax Code around genuine user text */
const INJECTED_BLOCK_RE =
  /<(system-reminder|background-task-finished|environment_details|agent-context)\b[^>]*>[\s\S]*?<\/\1>/gi;

interface MinimaxMeta {
  firstPrompt?: string;
  firstUserText?: string;
  lastTimestamp?: number;
  promptCount: number;
}

interface MinimaxRow {
  id: string;
  title: string;
  workspaceDir: string;
  projectWorkspaceDir: string;
  createdAt?: number;
  updatedAt?: number;
  archived: boolean;
  visibility: string;
  kind: string;
  purpose: string;
  agentName: string;
  historyRelativeDir: string;
}

interface MinimaxSessionDir {
  dir: string;
  messagesFile: string;
  id?: string;
  manifest?: Record<string, any>;
}

interface MinimaxDirIndex {
  list: MinimaxSessionDir[];
  byKey: Map<string, MinimaxSessionDir>;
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

function stringField(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function flagValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  }
  return false;
}

function sessionKey(id: string): string {
  return id.replace(/^mvs_/i, '');
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const record = content as Record<string, any>;
    if (typeof record.text === 'string') return record.text;
    return '';
  }
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, any>;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function stripInjectedContext(text: string): string {
  return text.replace(INJECTED_BLOCK_RE, '').trim();
}

function canonicalRange(
  value: unknown
): { start: number; end: number } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const start =
    typeof record.startOffset === 'number'
      ? record.startOffset
      : typeof record.start === 'number'
        ? record.start
        : undefined;
  const end =
    typeof record.endOffset === 'number'
      ? record.endOffset
      : typeof record.end === 'number'
        ? record.end
        : undefined;
  if (start === undefined || end === undefined) return undefined;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  if (start < 0 || end <= start) return undefined;
  return { start: Math.floor(start), end: Math.floor(end) };
}

function extractUserText(
  envelope: Record<string, any>,
  message: Record<string, any>
): string {
  const genuine = stringField(
    message.genuineUserQueryText,
    envelope.genuineUserQueryText
  );
  if (genuine) return stripInjectedContext(genuine);

  const raw = textFromContent(message.content);
  const range =
    canonicalRange(message.canonicalTextRange) ||
    canonicalRange(envelope.canonicalTextRange);
  if (raw && range && range.end <= raw.length) {
    const sliced = raw.slice(range.start, range.end);
    if (sliced.trim()) return stripInjectedContext(sliced);
  }

  if (
    flagValue(message.archonCompaction) ||
    flagValue(envelope.archonCompaction)
  ) {
    return '';
  }
  if (
    message.hostMetadata?.backgroundTaskOrigin ||
    envelope.hostMetadata?.backgroundTaskOrigin
  ) {
    return '';
  }
  const stripped = stripInjectedContext(raw);
  if (/^\[(?:System CronTask|Cron Report)\b/i.test(stripped)) return '';
  return stripped;
}

function formatToolArguments(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        return truncate(
          JSON.stringify(JSON.parse(text), null, 2),
          TOOL_INPUT_MAX
        );
      } catch {
        // keep the raw text when it is not valid JSON
      }
    }
    return truncate(raw, TOOL_INPUT_MAX);
  }
  try {
    return truncate(JSON.stringify(raw, null, 2), TOOL_INPUT_MAX);
  } catch {
    return truncate(String(raw), TOOL_INPUT_MAX);
  }
}

function decodeSessionDirId(dirName: string): string {
  const match = /session_([A-Za-z0-9_-]+)$/.exec(dirName);
  if (!match) return '';
  try {
    const decoded = Buffer.from(match[1], 'base64url').toString('utf8');
    return /^[A-Za-z0-9_-]+$/.test(decoded) ? decoded : '';
  } catch {
    return '';
  }
}

function resolveHistoryDir(sessionsRoot: string, value: string): string {
  if (
    !value ||
    value.trim() !== value ||
    value.includes('\\') ||
    value.startsWith('/') ||
    /^[A-Za-z]:/.test(value)
  ) {
    return '';
  }
  const segments = value.split('/');
  if (
    segments.length !== 4 ||
    segments.some((part) => !part || part === '.' || part === '..')
  ) {
    return '';
  }
  return path.join(sessionsRoot, ...segments);
}

function deriveHistoryDir(
  sessionsRoot: string,
  id: string,
  createdAt?: number
): string {
  if (!createdAt || !Number.isFinite(createdAt)) return '';
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value: number, length = 2): string =>
    String(value).padStart(length, '0');
  const year = pad(date.getUTCFullYear(), 4);
  const month = pad(date.getUTCMonth() + 1);
  const day = pad(date.getUTCDate());
  const hour = pad(date.getUTCHours());
  const minute = pad(date.getUTCMinutes());
  const second = pad(date.getUTCSeconds());
  const millis = pad(date.getUTCMilliseconds(), 3);
  const encoded = Buffer.from(id, 'utf8').toString('base64url');
  return path.join(
    sessionsRoot,
    year,
    month,
    day,
    `${hour}-${minute}-${second}-${millis}-session_${encoded}`
  );
}

class MinimaxAdapter implements AgentAdapter {
  readonly id = 'minimax' as const;
  readonly displayName = 'MiniMax Code CLI';
  readonly icon = 'sparkle';

  private readonly metaCache = new FileCache<MinimaxMeta>();

  private dataRoot(opts: AgentOptions): string {
    if (opts.dataDirOverride) {
      return expandHome(opts.dataDirOverride, opts.homeDir);
    }
    const envRoot = (
      process.env.MINIMAX_DATA_DIR ||
      process.env.MAVIS_DATA_DIR ||
      ''
    ).trim();
    if (envRoot) return expandHome(envRoot, opts.homeDir);
    return path.join(opts.homeDir, '.minimax');
  }

  private v2Root(opts: AgentOptions): string {
    const root = this.dataRoot(opts);
    if (
      pathExists(path.join(root, 'v2', 'sessions')) ||
      pathExists(path.join(root, 'v2', 'sqlite', 'runtime-state.sqlite'))
    ) {
      return path.join(root, 'v2');
    }
    if (
      pathExists(path.join(root, 'sessions')) ||
      pathExists(path.join(root, 'sqlite', 'runtime-state.sqlite'))
    ) {
      return root;
    }
    return path.join(root, 'v2');
  }

  dataDir(opts: AgentOptions): string {
    return this.dataRoot(opts);
  }

  async detect(opts: AgentOptions): Promise<AgentStatus> {
    const resolved = findExecutable(opts.binaryPath, opts.platform);
    const root = this.dataRoot(opts);
    const v2 = this.v2Root(opts);
    const hasData =
      pathExists(path.join(v2, 'sessions')) ||
      pathExists(path.join(v2, 'sqlite', 'runtime-state.sqlite'));
    return {
      found: Boolean(resolved),
      resolvedPath: resolved,
      dataDir: root,
      dataExists: hasData || pathExists(root),
    };
  }

  async listConfigFiles(
    opts: AgentOptions,
    _projectPath?: string
  ): Promise<ConfigFileInfo[]> {
    const root = this.dataRoot(opts);
    const files: ConfigFileInfo[] = [
      {
        label: 'config.yaml',
        description: t('User settings'),
        path: path.join(root, 'config.yaml'),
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

  private readRows(dbPath: string): MinimaxRow[] {
    const sqlite = getNodeSqlite();
    if (!sqlite || !pathExists(dbPath)) return [];
    let db: any;
    try {
      try {
        db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      } catch {
        db = new sqlite.DatabaseSync(dbPath);
        try {
          db.exec('PRAGMA query_only = ON');
        } catch {
          // ignore read-only failures
        }
      }
      const tableInfo = db
        .prepare('PRAGMA table_info("local_runtime_sessions")')
        .all() as Array<Record<string, any>>;
      const columns = new Set(
        tableInfo.map((column) => String(column.name ?? ''))
      );
      if (!columns.has('session_id')) return [];

      const wanted = [
        'session_id',
        'title',
        'workspace_dir',
        'project_workspace_dir',
        'created_at_ms',
        'created_at',
        'updated_at_ms',
        'updated_at',
        'archived',
        'visibility',
        'session_kind',
        'purpose',
        'agent_name',
        'history_relative_dir',
        'columnar_version',
      ].filter((column) => columns.has(column));
      const rows = db
        .prepare(
          `SELECT ${wanted
            .map((column) => `"${column}"`)
            .join(', ')} FROM "local_runtime_sessions"`
        )
        .all() as Array<Record<string, any>>;

      const recordStatement = columns.has('record_json')
        ? db.prepare(
            'SELECT "record_json" FROM "local_runtime_sessions" WHERE "session_id" = ?'
          )
        : undefined;
      const recordCache = new Map<string, Record<string, any>>();
      const loadRecord = (id: string): Record<string, any> => {
        const cached = recordCache.get(id);
        if (cached) return cached;
        let record: Record<string, any> = {};
        if (recordStatement) {
          try {
            const result = recordStatement.get(id) as
              | Record<string, any>
              | undefined;
            if (
              result &&
              typeof result.record_json === 'string' &&
              result.record_json
            ) {
              const parsed = JSON.parse(result.record_json);
              if (
                parsed &&
                typeof parsed === 'object' &&
                !Array.isArray(parsed)
              ) {
                record = parsed as Record<string, any>;
              }
            }
          } catch {
            // ignore malformed legacy records
          }
        }
        recordCache.set(id, record);
        return record;
      };

      const out: MinimaxRow[] = [];
      for (const row of rows) {
        const id = stringField(row.session_id);
        if (!id) continue;
        const columnar = columns.has('columnar_version')
          ? Number(row.columnar_version ?? 3)
          : 3;
        const needsRecord =
          columnar !== 3 ||
          !columns.has('session_kind') ||
          !columns.has('workspace_dir');
        out.push(this.rowFromSql(row, needsRecord ? loadRecord(id) : {}));
      }
      return out;
    } catch {
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close failures
      }
    }
  }

  private rowFromSql(
    row: Record<string, any>,
    record: Record<string, any>
  ): MinimaxRow {
    const field = (...keys: string[]): unknown => {
      for (const key of keys) {
        for (const source of [row, record]) {
          const value = source[key];
          if (value !== undefined && value !== null && value !== '') {
            return value;
          }
        }
      }
      return undefined;
    };
    const id = stringField(row.session_id);
    return {
      id,
      title: stringField(field('title')),
      workspaceDir: stringField(field('workspace_dir', 'workspaceDir')),
      projectWorkspaceDir: stringField(
        field('project_workspace_dir', 'projectWorkspaceDir')
      ),
      createdAt: toMillis(
        field('created_at_ms', 'createdAtMs', 'created_at', 'createdAt')
      ),
      updatedAt: toMillis(
        field('updated_at_ms', 'updatedAtMs', 'updated_at', 'updatedAt')
      ),
      archived: flagValue(field('archived')),
      visibility: stringField(field('visibility')),
      kind: stringField(field('session_kind', 'sessionKind')),
      purpose: stringField(field('purpose')),
      agentName: stringField(field('agent_name', 'agentName')),
      historyRelativeDir: stringField(
        field('history_relative_dir', 'historyRelativeDir')
      ),
    };
  }

  private isVisibleRow(row: MinimaxRow): boolean {
    if (row.archived) return false;
    if (row.visibility === 'hidden') return false;
    if (
      row.kind === 'task' ||
      row.kind === 'peek' ||
      row.kind === 'cron' ||
      row.kind === 'channel'
    ) {
      return false;
    }
    if (
      row.purpose.startsWith('local-task:') ||
      row.purpose.startsWith('local-background-task:') ||
      row.purpose.startsWith('team-plan:')
    ) {
      return false;
    }
    if (
      row.agentName === 'explore' ||
      row.agentName === 'worker' ||
      row.agentName === 'verifier'
    ) {
      return false;
    }
    return true;
  }

  private async scanSessionDirs(
    sessionsRoot: string
  ): Promise<MinimaxDirIndex> {
    const list: MinimaxSessionDir[] = [];
    const files = await listFilesRecursive(
      sessionsRoot,
      6,
      (name) => name === 'messages.jsonl'
    );
    for (const file of files) {
      const relative = path.relative(sessionsRoot, file);
      const segments = relative.split(path.sep);
      if (segments.length !== 5) continue;
      const dir = path.dirname(file);
      let manifest: Record<string, any> | undefined;
      const manifestFile = path.join(dir, 'manifest.json');
      if (pathExists(manifestFile)) {
        try {
          const parsed = JSON.parse(
            await fs.promises.readFile(manifestFile, 'utf8')
          );
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            manifest = parsed as Record<string, any>;
          }
        } catch {
          // ignore malformed manifests
        }
      }
      const manifestId = stringField(manifest?.sessionId);
      const id = manifestId || decodeSessionDirId(path.basename(dir));
      list.push({ dir, messagesFile: file, id: id || undefined, manifest });
    }
    const byKey = new Map<string, MinimaxSessionDir>();
    for (const entry of list) {
      if (!entry.id) continue;
      const key = sessionKey(entry.id);
      if (!byKey.has(key)) byKey.set(key, entry);
    }
    return { list, byKey };
  }

  private async readFileMeta(
    file: string,
    stat: fs.Stats
  ): Promise<MinimaxMeta> {
    return this.metaCache.get(file, stat, async () => {
      const head = await readHeadLines(file, HEAD_BYTES);
      const tailBytes = Math.min(
        TAIL_BYTES,
        Math.max(0, stat.size - HEAD_BYTES)
      );
      const tail = tailBytes > 0 ? await readTailLines(file, tailBytes) : [];
      const meta: MinimaxMeta = { promptCount: 0 };

      const apply = (line: string, fromHead: boolean): void => {
        const envelope = parseJsonLine(line);
        if (!envelope) return;
        const message =
          envelope.message && typeof envelope.message === 'object'
            ? (envelope.message as Record<string, any>)
            : envelope;
        const timestamp =
          toMillis(message.timestamp) ?? toMillis(envelope.timestamp);
        if (timestamp) {
          meta.lastTimestamp = Math.max(meta.lastTimestamp ?? 0, timestamp);
        }
        if (message.role !== 'user') return;
        const text = extractUserText(envelope, message);
        if (!text || isControlText(text)) return;
        meta.promptCount += 1;
        if (fromHead) {
          if (!meta.firstUserText) meta.firstUserText = text;
          if (!meta.firstPrompt && isMeaningfulPrompt(text)) {
            meta.firstPrompt = text;
          }
        }
      };

      for (const line of head) apply(line, true);
      for (const line of tail) apply(line, false);
      return meta;
    });
  }

  private async buildSession(
    row: MinimaxRow,
    entry: MinimaxSessionDir
  ): Promise<SessionInfo | undefined> {
    const stat = await statSafe(entry.messagesFile);
    if (!stat) return undefined;
    let meta: MinimaxMeta;
    try {
      meta = await this.readFileMeta(entry.messagesFile, stat);
    } catch {
      meta = { promptCount: 0 };
    }
    const rowTitle = truncate(collapseWhitespace(row.title), TITLE_MAX);
    const promptTitle = truncate(
      collapseWhitespace(meta.firstPrompt || meta.firstUserText || ''),
      TITLE_MAX
    );
    const title = rowTitle || promptTitle;
    return {
      agent: 'minimax',
      id: row.id,
      title: title || shortId(row.id),
      titleSource: rowTitle ? 'history' : promptTitle ? 'prompt' : 'id',
      projectPath: row.workspaceDir || row.projectWorkspaceDir,
      filePath: entry.messagesFile,
      lastActive: Math.max(
        stat.mtimeMs,
        row.updatedAt ?? 0,
        row.createdAt ?? 0,
        meta.lastTimestamp ?? 0
      ),
      size: stat.size,
      promptCount: meta.promptCount,
    };
  }

  async listSessions(opts: AgentOptions): Promise<SessionInfo[]> {
    const root = this.dataRoot(opts);
    const v2 = this.v2Root(opts);
    const sessionsRoot = path.join(v2, 'sessions');
    const dbPath = path.join(v2, 'sqlite', 'runtime-state.sqlite');
    const rows = this.readRows(dbPath);
    const sessions: SessionInfo[] = [];
    const validKeys = new Set<string>();
    const seen = new Set<string>();
    let index: MinimaxDirIndex | undefined;
    const ensureIndex = async (): Promise<MinimaxDirIndex> => {
      if (!index) index = await this.scanSessionDirs(sessionsRoot);
      return index;
    };

    if (rows.length > 0) {
      for (const row of rows) {
        if (!this.isVisibleRow(row) || seen.has(row.id)) continue;
        let entry: MinimaxSessionDir | undefined;
        if (row.historyRelativeDir) {
          const dir = resolveHistoryDir(sessionsRoot, row.historyRelativeDir);
          if (dir) {
            const messagesFile = path.join(dir, 'messages.jsonl');
            if (pathExists(messagesFile)) {
              entry = { dir, messagesFile, id: row.id };
            }
          }
        }
        if (!entry && row.createdAt) {
          const dir = deriveHistoryDir(sessionsRoot, row.id, row.createdAt);
          if (dir) {
            const messagesFile = path.join(dir, 'messages.jsonl');
            if (pathExists(messagesFile)) {
              entry = { dir, messagesFile, id: row.id };
            }
          }
        }
        if (!entry) {
          const scanned = await ensureIndex();
          entry = scanned.byKey.get(sessionKey(row.id));
        }
        if (!entry || !pathExists(entry.messagesFile)) continue;
        const session = await this.buildSession(row, entry);
        if (!session) continue;
        validKeys.add(entry.messagesFile);
        seen.add(session.id);
        sessions.push(session);
      }
    } else if (pathExists(sessionsRoot)) {
      // Fall back to scanning session directories when the SQLite catalog is unavailable
      const scanned = await ensureIndex();
      for (const entry of scanned.list) {
        if (!entry.id || seen.has(sessionKey(entry.id))) continue;
        const stat = await statSafe(entry.messagesFile);
        if (!stat) continue;
        let meta: MinimaxMeta;
        try {
          meta = await this.readFileMeta(entry.messagesFile, stat);
        } catch {
          meta = { promptCount: 0 };
        }
        const manifest = entry.manifest ?? {};
        const manifestTitle = truncate(
          collapseWhitespace(stringField(manifest.title)),
          TITLE_MAX
        );
        const promptTitle = truncate(
          collapseWhitespace(meta.firstPrompt || meta.firstUserText || ''),
          TITLE_MAX
        );
        const title = manifestTitle || promptTitle;
        const manifestWorkspace = stringField(
          manifest.workspaceDir,
          manifest.workspace_dir,
          manifest.projectWorkspaceDir,
          manifest.project_workspace_dir,
          manifest.cwd
        );
        const created = toMillis(manifest.createdAtMs);
        const updated = toMillis(manifest.updatedAtMs);
        validKeys.add(entry.messagesFile);
        seen.add(sessionKey(entry.id));
        sessions.push({
          agent: 'minimax',
          id: entry.id,
          title: title || shortId(entry.id),
          titleSource: manifestTitle
            ? 'history'
            : promptTitle
              ? 'prompt'
              : 'id',
          projectPath: manifestWorkspace,
          filePath: entry.messagesFile,
          lastActive: Math.max(
            stat.mtimeMs,
            updated ?? 0,
            created ?? 0,
            meta.lastTimestamp ?? 0
          ),
          size: stat.size,
          promptCount: meta.promptCount,
        });
      }
    }

    this.metaCache.prune(validKeys);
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

    const push = (event: TranscriptEvent): void => {
      if (!event.text && !event.toolName) return;
      events.push(event);
      total += 1;
      if (events.length > maxEvents * 2) {
        events.splice(0, events.length - maxEvents);
        truncated = true;
      }
    };

    await readJsonlLines(session.filePath, (line) => {
      const envelope = parseJsonLine(line);
      if (!envelope) return;
      const message =
        envelope.message && typeof envelope.message === 'object'
          ? (envelope.message as Record<string, any>)
          : envelope;
      const role = typeof message.role === 'string' ? message.role : '';
      const timestamp =
        toMillis(message.timestamp) ?? toMillis(envelope.timestamp);

      if (role === 'user') {
        const text = extractUserText(envelope, message);
        if (text && !isControlText(text)) {
          push({ kind: 'user', text: stripAnsi(text), timestamp });
        }
        return;
      }

      if (role === 'assistant') {
        const content = message.content;
        if (typeof content === 'string') {
          if (content.trim()) {
            push({ kind: 'assistant', text: content, timestamp });
          }
          return;
        }
        if (!Array.isArray(content)) return;
        for (const item of content) {
          if (!item || typeof item !== 'object') continue;
          const block = item as Record<string, any>;
          if (block.type === 'text' && typeof block.text === 'string') {
            if (block.text.trim()) {
              push({ kind: 'assistant', text: block.text, timestamp });
            }
          } else if (block.type === 'thinking') {
            const thinking =
              typeof block.thinking === 'string'
                ? block.thinking
                : typeof block.text === 'string'
                  ? block.text
                  : '';
            if (thinking.trim()) {
              push({ kind: 'thinking', text: thinking, timestamp });
            }
          } else if (block.type === 'toolCall') {
            const toolName =
              typeof block.name === 'string' ? block.name : 'tool';
            push({
              kind: 'tool',
              toolName,
              text: formatToolArguments(block.arguments),
              timestamp,
            });
          }
        }
        return;
      }

      if (role === 'toolResult') {
        const output = stripAnsi(textFromContent(message.content)).trim();
        if (!output) return;
        const isError =
          message.isError === true || message.is_error === true;
        push({
          kind: 'tool-result',
          toolName:
            typeof message.toolName === 'string'
              ? message.toolName
              : undefined,
          text: truncate(
            isError ? `❌ ${output}` : output,
            TOOL_TEXT_MAX
          ),
          timestamp,
        });
        return;
      }

      if (role === 'compactionSummary') {
        const summary =
          typeof message.summary === 'string' ? message.summary.trim() : '';
        const text = summary
          ? `${t('— Context compacted —')}\n${summary}`
          : t('— Context compacted —');
        push({ kind: 'system', text, timestamp });
      }
    });

    if (events.length > maxEvents) {
      events.splice(0, events.length - maxEvents);
      truncated = true;
    }

    return { title: session.title, events, total, truncated };
  }

  async deleteSession(
    session: SessionInfo,
    opts: AgentOptions
  ): Promise<void> {
    const v2 = this.v2Root(opts);
    const sessionsRoot = path.resolve(path.join(v2, 'sessions'));
    if (session.filePath) {
      const dir = path.resolve(path.dirname(session.filePath));
      const relative = path.relative(sessionsRoot, dir);
      const segments = relative.split(path.sep).filter(Boolean);
      if (
        relative &&
        !relative.startsWith('..') &&
        !path.isAbsolute(relative) &&
        segments.length === 4
      ) {
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
      this.metaCache.delete(session.filePath);
    }
    await this.removeDbRows(
      path.join(v2, 'sqlite', 'runtime-state.sqlite'),
      session.id
    );
  }

  private async removeDbRows(dbPath: string, id: string): Promise<void> {
    if (!pathExists(dbPath)) return;
    const sqlite = getNodeSqlite();
    if (!sqlite) return;
    let db: any;
    try {
      db = new sqlite.DatabaseSync(dbPath);
      for (const table of [
        'local_runtime_sessions',
        'local_runtime_message_rows',
        'local_runtime_turn_ingress',
        'local_runtime_session_locks',
      ]) {
        try {
          const info = db
            .prepare(`PRAGMA table_info("${table}")`)
            .all() as Array<Record<string, any>>;
          if (
            !info.some((column) => String(column.name ?? '') === 'session_id')
          ) {
            continue;
          }
          db.prepare(`DELETE FROM "${table}" WHERE "session_id" = ?`).run(id);
        } catch {
          // ignore missing or locked tables
        }
      }
    } catch {
      // ignore a read-only or locked database
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close failures
      }
    }
  }

  resumeCommand(
    session: SessionInfo,
    opts: AgentOptions
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'mcode').trim() || 'mcode';
    return {
      command,
      args: ['--session', session.id, ...opts.extraArgs],
    };
  }

  newSessionCommand(
    opts: AgentOptions,
    prompt?: string
  ): { command: string; args: string[] } {
    const command = (opts.binaryPath || 'mcode').trim() || 'mcode';
    const args = [...opts.extraArgs];
    if (prompt && prompt.trim()) args.push(prompt);
    return { command, args };
  }

  invalidateCaches(): void {
    this.metaCache.clear();
  }
}

export const minimaxAdapter: AgentAdapter = new MinimaxAdapter();
