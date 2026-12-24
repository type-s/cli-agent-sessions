import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  OpenCodeRoots,
  resolveOpenCodeDbFile,
  resolveOpenCodeRoots,
} from '../agents/opencode';
import { t } from './i18n';
import type { SessionTransferResult, TransferMode } from './transfer';
import { AgentOptions, SessionInfo } from './types';
import {
  atomicWriteFile,
  listFilesRecursive,
  normalizePathKey,
  pathExists,
} from './util';

interface TableSet {
  v1: boolean;
  v2: boolean;
  sessionPart: boolean;
  project: boolean;
  projectDirectory: boolean;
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

function openSqlite(sqlite: any, dbPath: string, readOnly: boolean): any {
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
    db.exec('PRAGMA busy_timeout = 3000');
    if (readOnly) db.exec('PRAGMA query_only = ON');
  } catch {
    // ignore
  }
  return db;
}

function tryAll(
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

function tryRun(
  db: any,
  sql: string,
  params: unknown[] = []
): void {
  const statement = db.prepare(sql);
  if (params.length > 0) statement.run(...params);
  else statement.run();
}

function tableNames(db: any): Set<string> {
  const names = new Set<string>();
  for (const row of tryAll(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  )) {
    if (typeof row.name === 'string') names.add(row.name);
  }
  return names;
}

function tableColumns(db: any, table: string): Set<string> {
  const columns = new Set<string>();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) return columns;
  for (const row of tryAll(db, `PRAGMA table_info("${table}")`)) {
    if (typeof row.name === 'string') columns.add(row.name);
  }
  return columns;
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

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function newId(prefix: string, used: Set<string>): string {
  let id = '';
  do {
    id = `${prefix}${crypto.randomBytes(12).toString('hex')}`;
  } while (used.has(id));
  used.add(id);
  return id;
}

function normalizeKey(target: string, platform: NodeJS.Platform): string {
  return normalizePathKey(target, platform);
}

function rewriteJsonFields(
  raw: unknown,
  newSessionId: string,
  messageMap: Map<string, string>,
  idMap: Map<string, string>
): string | undefined {
  const parsed = parseJsonObject(raw);
  if (!parsed) {
    return typeof raw === 'string' ? raw : undefined;
  }
  const obj = cloneJson(parsed);
  for (const key of ['sessionID', 'sessionId', 'session_id']) {
    if (typeof obj[key] === 'string') obj[key] = newSessionId;
  }
  for (const key of [
    'messageID',
    'messageId',
    'message_id',
    'parentID',
    'parentId',
    'parent_id',
  ]) {
    if (typeof obj[key] === 'string' && messageMap.has(obj[key])) {
      obj[key] = messageMap.get(obj[key]);
    }
  }
  if (typeof obj.id === 'string' && idMap.has(obj.id)) {
    obj.id = idMap.get(obj.id);
  }
  return JSON.stringify(obj);
}

function rewriteLegacyObject(
  raw: Record<string, any>,
  newSessionId: string,
  messageMap: Map<string, string>,
  idMap: Map<string, string>
): Record<string, any> {
  const copy = cloneJson(raw);
  const targets: Array<Record<string, any>> = [copy];
  for (const key of ['info', 'message']) {
    const nested = parseJsonObject(copy[key]);
    if (nested) targets.push(nested);
  }
  for (const target of targets) {
    for (const key of ['sessionID', 'sessionId', 'session_id']) {
      if (typeof target[key] === 'string') target[key] = newSessionId;
    }
    for (const key of [
      'messageID',
      'messageId',
      'message_id',
      'parentID',
      'parentId',
      'parent_id',
    ]) {
      if (typeof target[key] === 'string' && messageMap.has(target[key])) {
        target[key] = messageMap.get(target[key]);
      }
    }
    if (typeof target.id === 'string' && idMap.has(target.id)) {
      target.id = idMap.get(target.id);
    }
  }
  const partArrays = [
    copy.parts,
    copy.info?.parts,
    copy.message?.parts,
    copy.content,
    copy.info?.content,
    copy.message?.content,
  ].filter(Array.isArray) as Array<Array<Record<string, any>>>;
  for (const parts of partArrays) {
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      for (const key of ['sessionID', 'sessionId', 'session_id']) {
        if (typeof part[key] === 'string') part[key] = newSessionId;
      }
      for (const key of ['messageID', 'messageId', 'message_id']) {
        if (typeof part[key] === 'string' && messageMap.has(part[key])) {
          part[key] = messageMap.get(part[key]);
        }
      }
      if (typeof part.id === 'string' && idMap.has(part.id)) {
        part.id = idMap.get(part.id);
      }
    }
  }
  return copy;
}

function resolveVcsProjectId(targetProject: string): string {
  const gitDir = path.join(targetProject, '.git');
  if (pathExists(gitDir)) {
    try {
      const cached = fs
        .readFileSync(path.join(gitDir, 'opencode'), 'utf8')
        .trim();
      if (cached && /^[A-Za-z0-9._-]+$/.test(cached)) return cached;
    } catch {
      // fall through to git history
    }
    try {
      const output = execFileSync(
        'git',
        ['-C', targetProject, 'rev-list', '--max-parents=0', 'HEAD'],
        {
          encoding: 'utf8',
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }
      );
      const roots = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^[0-9a-f]{40}$/i.test(line))
        .sort();
      if (roots.length > 0) return roots[0];
    } catch {
      // git unavailable or repository without commits
    }
  }
  return 'global';
}

function resolveLegacyProjectId(
  roots: OpenCodeRoots,
  targetProject: string,
  platform: NodeJS.Platform
): string {
  const projectDir = path.join(roots.storageRoot, 'project');
  if (pathExists(projectDir)) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(projectDir);
    } catch {
      entries = [];
    }
    const targetKey = normalizeKey(targetProject, platform);
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      try {
        const raw = parseJsonObject(
          fs.readFileSync(path.join(projectDir, entry), 'utf8')
        );
        if (!raw) continue;
        const worktree =
          typeof raw.worktree === 'string' ? raw.worktree : '';
        const id = typeof raw.id === 'string' ? raw.id : '';
        if (id && worktree && normalizeKey(worktree, platform) === targetKey) {
          return id;
        }
      } catch {
        // skip malformed project file
      }
    }
  }
  return resolveVcsProjectId(targetProject);
}

function ensureLegacyProjectFile(
  roots: OpenCodeRoots,
  projectId: string,
  targetProject: string
): void {
  if (!projectId || projectId === 'global') return;
  const file = path.join(roots.storageRoot, 'project', `${projectId}.json`);
  if (pathExists(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const data: Record<string, any> = { id: projectId, worktree: targetProject };
  if (pathExists(path.join(targetProject, '.git'))) data.vcs = 'git';
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function resolveSqliteProjectId(
  db: any,
  tables: TableSet,
  targetProject: string,
  isV2: boolean,
  platform: NodeJS.Platform
): string {
  const targetKey = normalizeKey(targetProject, platform);
  if (tables.project) {
    for (const row of tryAll(db, 'SELECT id, worktree FROM project')) {
      const worktree =
        typeof row.worktree === 'string' ? row.worktree : '';
      if (
        typeof row.id === 'string' &&
        row.id &&
        worktree &&
        normalizeKey(worktree, platform) === targetKey
      ) {
        return row.id;
      }
    }
  }
  if (tables.projectDirectory) {
    for (const row of tryAll(
      db,
      'SELECT project_id, directory FROM project_directory'
    )) {
      const directory =
        typeof row.directory === 'string' ? row.directory : '';
      if (
        typeof row.project_id === 'string' &&
        row.project_id &&
        directory &&
        normalizeKey(directory, platform) === targetKey
      ) {
        return row.project_id;
      }
    }
  }
  const sessionTables = [
    ...(isV2 && tables.v2 ? ['session_v2'] : []),
    ...(tables.v1 ? ['session'] : []),
  ];
  for (const table of sessionTables) {
    for (const row of tryAll(
      db,
      `SELECT project_id, directory FROM ${table} WHERE directory = ? LIMIT 50`,
      [targetProject]
    )) {
      if (
        typeof row.project_id === 'string' &&
        row.project_id &&
        row.project_id !== 'global'
      ) {
        return row.project_id;
      }
    }
  }
  if (isV2) {
    return crypto
      .createHash('sha1')
      .update(`directory:${path.resolve(targetProject)}`)
      .digest('hex');
  }
  return resolveVcsProjectId(targetProject);
}

function collectDescendants(
  db: any,
  table: string,
  rootId: string
): string[] {
  const columns = tableColumns(db, table);
  if (!columns.has('parent_id')) return [rootId];
  const ids: string[] = [rootId];
  const seen = new Set<string>([rootId]);
  let frontier = [rootId];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const parentId of frontier) {
      for (const row of tryAll(
        db,
        `SELECT id FROM ${table} WHERE parent_id = ?`,
        [parentId]
      )) {
        const id = typeof row.id === 'string' ? row.id : '';
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
          next.push(id);
        }
      }
    }
    frontier = next;
  }
  return ids;
}

function collectSessionRows(
  db: any,
  table: string,
  rootId: string
): Array<Record<string, any>> {
  const ids = collectDescendants(db, table, rootId);
  const rows: Array<Record<string, any>> = [];
  for (const id of ids) {
    const row = tryAll(db, `SELECT * FROM ${table} WHERE id = ? LIMIT 1`, [
      id,
    ])[0];
    if (row) rows.push(row);
  }
  return rows;
}

function insertRow(db: any, table: string, row: Record<string, any>): void {
  const columns = Object.keys(row);
  const placeholders = columns.map(() => '?').join(', ');
  const sql = `INSERT INTO "${table}" (${columns
    .map((column) => `"${column}"`)
    .join(', ')}) VALUES (${placeholders})`;
  const statement = db.prepare(sql);
  statement.run(
    ...columns.map((column) => {
      const value = row[column];
      return value === undefined ? null : value;
    })
  );
}

function updateProjectRows(
  db: any,
  table: string,
  ids: string[],
  targetProject: string,
  targetProjectId: string
): number {
  if (ids.length === 0) return 0;
  const columns = tableColumns(db, table);
  if (!columns.has('directory')) return 0;
  const sets = ['"directory" = ?'];
  const params: unknown[] = [targetProject];
  if (columns.has('path')) {
    sets.push('"path" = ?');
    params.push('');
  }
  if (columns.has('project_id')) {
    sets.push('"project_id" = ?');
    params.push(targetProjectId);
  }
  if (columns.has('workspace_id')) {
    sets.push('"workspace_id" = NULL');
  }
  const placeholders = ids.map(() => '?').join(', ');
  params.push(...ids);
  let changed = 0;
  try {
    const statement = db.prepare(
      `UPDATE "${table}" SET ${sets.join(', ')} WHERE id IN (${placeholders})`
    );
    const result = statement.run(...params);
    changed = Number(result?.changes ?? ids.length);
  } catch {
    changed = 0;
  }
  return changed;
}

async function transferSqliteSession(
  session: SessionInfo,
  opts: AgentOptions,
  targetProject: string,
  mode: TransferMode,
  roots: OpenCodeRoots,
  dbPath: string
): Promise<SessionTransferResult> {
  const sqlite = getNodeSqlite();
  if (!sqlite) {
    throw new Error(
      t('OpenCode SQLite storage requires the node:sqlite runtime.')
    );
  }
  const db = openSqlite(sqlite, dbPath, false);
  try {
    const names = tableNames(db);
    const tables: TableSet = {
      v1:
        names.has('session') &&
        names.has('message') &&
        names.has('part'),
      v2: names.has('session_v2') && names.has('session_message'),
      sessionPart: names.has('session_part'),
      project: names.has('project'),
      projectDirectory: names.has('project_directory'),
    };
    let sourceTable: 'session_v2' | 'session' | '' = '';
    if (
      tables.v2 &&
      tryAll(db, 'SELECT 1 AS found FROM session_v2 WHERE id = ? LIMIT 1', [
        session.id,
      ]).length > 0
    ) {
      sourceTable = 'session_v2';
    } else if (
      tables.v1 &&
      tryAll(db, 'SELECT 1 AS found FROM session WHERE id = ? LIMIT 1', [
        session.id,
      ]).length > 0
    ) {
      sourceTable = 'session';
    }
    if (!sourceTable) {
      throw new Error(
        t('The OpenCode session could not be found in the SQLite database.')
      );
    }
    const isV2 = sourceTable === 'session_v2';
    const targetProjectId = resolveSqliteProjectId(
      db,
      tables,
      targetProject,
      isV2,
      opts.platform
    );

    if (mode === 'move') {
      const ids = collectDescendants(db, sourceTable, session.id);
      db.exec('BEGIN IMMEDIATE');
      try {
        let updated = updateProjectRows(
          db,
          sourceTable,
          ids,
          targetProject,
          targetProjectId
        );
        const otherTable = isV2
          ? tables.v1
            ? 'session'
            : ''
          : tables.v2
            ? 'session_v2'
            : '';
        if (otherTable) {
          updated += updateProjectRows(
            db,
            otherTable,
            ids,
            targetProject,
            targetProjectId
          );
        }
        db.exec('COMMIT');
        return {
          mode,
          sessionId: session.id,
          targetProject,
          filePath: dbPath,
          files: updated,
          rewrittenEvents: updated,
          historyEntries: 0,
          sourceRemoved: true,
        };
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore rollback failure
        }
        throw error;
      }
    }

    // Copy mode: duplicate the session tree with fresh session/message/part IDs
    const now = Date.now();
    const used = new Set<string>();
    const sessionRows = collectSessionRows(db, sourceTable, session.id);
    const sessionMap = new Map<string, string>();
    for (const row of sessionRows) {
      if (typeof row.id === 'string') {
        sessionMap.set(row.id, newId('ses_', used));
      }
    }
    const newRootId = sessionMap.get(session.id);
    if (!newRootId) {
      throw new Error(t('The OpenCode session could not be copied.'));
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      let copiedRows = 0;
      const sessionColumns = tableColumns(db, sourceTable);
      for (const sourceRow of sessionRows) {
        const row = cloneJson(sourceRow);
        const oldId = String(row.id);
        const newSessionId = sessionMap.get(oldId)!;
        const oldParent =
          typeof row.parent_id === 'string' ? row.parent_id : '';
        row.id = newSessionId;
        if (sessionColumns.has('parent_id')) {
          row.parent_id = oldParent ? sessionMap.get(oldParent) ?? null : null;
        }
        if (sessionColumns.has('project_id')) row.project_id = targetProjectId;
        row.directory = targetProject;
        if (sessionColumns.has('path')) row.path = '';
        if (sessionColumns.has('workspace_id')) row.workspace_id = null;
        if (sessionColumns.has('fork_session_id')) row.fork_session_id = null;
        if (sessionColumns.has('fork_boundary')) row.fork_boundary = null;
        if (sessionColumns.has('share_url')) row.share_url = null;
        if (sessionColumns.has('share')) row.share = null;
        if (sessionColumns.has('time_created')) row.time_created = now;
        if (sessionColumns.has('time_updated')) row.time_updated = now;
        if (sessionColumns.has('time_archived')) row.time_archived = null;
        if (sessionColumns.has('time_compacting')) row.time_compacting = null;
        insertRow(db, sourceTable, row);
        copiedRows += 1;
      }

      if (isV2) {
        const messageRows: Array<Record<string, any>> = [];
        for (const oldId of sessionMap.keys()) {
          messageRows.push(
            ...tryAll(
              db,
              'SELECT * FROM session_message WHERE session_id = ?',
              [oldId]
            )
          );
        }
        const messageMap = new Map<string, string>();
        for (const row of messageRows) {
          if (typeof row.id === 'string') {
            messageMap.set(row.id, newId('msg_', used));
          }
        }
        const messageColumns = tableColumns(db, 'session_message');
        for (const sourceRow of messageRows) {
          const row = cloneJson(sourceRow);
          const oldMessageId = String(row.id);
          const oldSessionId = String(row.session_id);
          const newSessionId = sessionMap.get(oldSessionId) ?? newRootId;
          row.id = messageMap.get(oldMessageId);
          if (messageColumns.has('session_id')) row.session_id = newSessionId;
          if (typeof row.data === 'string') {
            row.data =
              rewriteJsonFields(
                row.data,
                newSessionId,
                messageMap,
                messageMap
              ) ?? row.data;
          }
          insertRow(db, 'session_message', row);
          copiedRows += 1;
        }

        if (tables.sessionPart) {
          const partRows: Array<Record<string, any>> = [];
          for (const oldId of sessionMap.keys()) {
            partRows.push(
              ...tryAll(
                db,
                'SELECT * FROM session_part WHERE session_id = ?',
                [oldId]
              )
            );
          }
          const partColumns = tableColumns(db, 'session_part');
          const partMap = new Map<string, string>();
          if (partColumns.has('id')) {
            for (const row of partRows) {
              if (typeof row.id === 'string') {
                partMap.set(row.id, newId('prt_', used));
              }
            }
          }
          const idMap = new Map<string, string>([
            ...messageMap.entries(),
            ...partMap.entries(),
          ]);
          for (const sourceRow of partRows) {
            const row = cloneJson(sourceRow);
            const oldMessageId = String(row.message_id);
            const newMessageId = messageMap.get(oldMessageId);
            if (!newMessageId) continue;
            if (partColumns.has('message_id')) row.message_id = newMessageId;
            const oldSessionId = String(row.session_id);
            const newSessionId = sessionMap.get(oldSessionId) ?? newRootId;
            if (partColumns.has('session_id')) row.session_id = newSessionId;
            if (partColumns.has('id') && typeof row.id === 'string') {
              row.id = partMap.get(row.id);
            }
            if (typeof row.data === 'string') {
              row.data =
                rewriteJsonFields(
                  row.data,
                  newSessionId,
                  messageMap,
                  idMap
                ) ?? row.data;
            }
            insertRow(db, 'session_part', row);
            copiedRows += 1;
          }
        }
      } else {
        const messageRows: Array<Record<string, any>> = [];
        for (const oldId of sessionMap.keys()) {
          messageRows.push(
            ...tryAll(db, 'SELECT * FROM message WHERE session_id = ?', [
              oldId,
            ])
          );
        }
        const messageMap = new Map<string, string>();
        for (const row of messageRows) {
          if (typeof row.id === 'string') {
            messageMap.set(row.id, newId('msg_', used));
          }
        }
        const partRows: Array<Record<string, any>> = [];
        if (tables.v1) {
          for (const oldId of sessionMap.keys()) {
            partRows.push(
              ...tryAll(
                db,
                'SELECT p.* FROM part p JOIN message m ON p.message_id = m.id WHERE m.session_id = ?',
                [oldId]
              )
            );
          }
        }
        const partMap = new Map<string, string>();
        for (const row of partRows) {
          if (typeof row.id === 'string') {
            partMap.set(row.id, newId('prt_', used));
          }
        }
        const idMap = new Map<string, string>([
          ...messageMap.entries(),
          ...partMap.entries(),
        ]);
        const messageColumns = tableColumns(db, 'message');
        for (const sourceRow of messageRows) {
          const row = cloneJson(sourceRow);
          const oldMessageId = String(row.id);
          const oldSessionId = String(row.session_id);
          const newSessionId = sessionMap.get(oldSessionId) ?? newRootId;
          row.id = messageMap.get(oldMessageId);
          if (messageColumns.has('session_id')) row.session_id = newSessionId;
          if (typeof row.data === 'string') {
            row.data =
              rewriteJsonFields(
                row.data,
                newSessionId,
                messageMap,
                idMap
              ) ?? row.data;
          }
          insertRow(db, 'message', row);
          copiedRows += 1;
        }
        const partColumns = tables.v1 ? tableColumns(db, 'part') : new Set<string>();
        for (const sourceRow of partRows) {
          const row = cloneJson(sourceRow);
          const oldMessageId = String(row.message_id);
          const newMessageId = messageMap.get(oldMessageId);
          if (!newMessageId) continue;
          if (partColumns.has('id') && typeof row.id === 'string') {
            row.id = partMap.get(row.id);
          }
          if (partColumns.has('message_id')) row.message_id = newMessageId;
          const oldSessionId =
            messageRows.find(
              (message) => String(message.id) === oldMessageId
            )?.session_id ?? '';
          const newSessionId =
            sessionMap.get(String(oldSessionId)) ?? newRootId;
          if (partColumns.has('session_id')) row.session_id = newSessionId;
          if (typeof row.data === 'string') {
            row.data =
              rewriteJsonFields(
                row.data,
                newSessionId,
                messageMap,
                idMap
              ) ?? row.data;
          }
          insertRow(db, 'part', row);
          copiedRows += 1;
        }
      }
      db.exec('COMMIT');
      return {
        mode,
        sessionId: newRootId,
        targetProject,
        filePath: dbPath,
        files: copiedRows,
        rewrittenEvents: copiedRows,
        historyEntries: 0,
        sourceRemoved: true,
      };
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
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

async function findLegacySessionFile(
  roots: OpenCodeRoots,
  session: SessionInfo
): Promise<string> {
  if (
    session.filePath &&
    session.filePath.toLowerCase().endsWith('.json') &&
    pathExists(session.filePath)
  ) {
    return session.filePath;
  }
  const sessionRoot = path.join(roots.storageRoot, 'session');
  if (!pathExists(sessionRoot)) return '';
  const files = await listFilesRecursive(
    sessionRoot,
    8,
    (name) => name.endsWith('.json')
  );
  for (const file of files) {
    if (file.endsWith(`${session.id}.json`)) return file;
  }
  return '';
}

function legacyMessageDirs(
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

async function readLegacyRawMessages(
  roots: OpenCodeRoots,
  sessionId: string,
  projectId: string
): Promise<Array<{ file: string; raw: Record<string, any> }>> {
  const out: Array<{ file: string; raw: Record<string, any> }> = [];
  for (const dir of legacyMessageDirs(roots, sessionId, projectId)) {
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
        if (raw) out.push({ file, raw });
      } catch {
        // skip malformed message
      }
    }
  }
  return out;
}

function legacyMessageId(
  raw: Record<string, any>,
  file: string
): string {
  const info =
    parseJsonObject(raw.info) ||
    parseJsonObject(raw.message) ||
    raw;
  return (
    (typeof info.id === 'string' ? info.id : '') ||
    path.basename(file, '.json')
  );
}

async function transferLegacySession(
  session: SessionInfo,
  opts: AgentOptions,
  targetProject: string,
  mode: TransferMode,
  roots: OpenCodeRoots
): Promise<SessionTransferResult> {
  const sourceFile = await findLegacySessionFile(roots, session);
  if (!sourceFile) {
    throw new Error(
      t('The transcript file for this session could not be found. It may have been deleted.')
    );
  }
  const raw = parseJsonObject(await fs.promises.readFile(sourceFile, 'utf8'));
  if (!raw) {
    throw new Error(t('The OpenCode session file is not valid JSON.'));
  }
  const wrapped = parseJsonObject(raw.info);
  const info = wrapped || raw;
  const oldProjectId =
    typeof info.projectID === 'string' ? info.projectID : '';
  const targetProjectId = resolveLegacyProjectId(
    roots,
    targetProject,
    opts.platform
  );
  const now = Date.now();

  if (mode === 'move') {
    const next = cloneJson(raw);
    const nextInfo = parseJsonObject(next.info) || next;
    nextInfo.directory = targetProject;
    if ('path' in nextInfo) nextInfo.path = '';
    nextInfo.projectID = targetProjectId;
    if ('workspaceID' in nextInfo) delete nextInfo.workspaceID;
    const targetDir = path.join(
      roots.storageRoot,
      'session',
      targetProjectId
    );
    const targetFile = path.join(targetDir, `${session.id}.json`);
    if (
      path.resolve(targetFile) !== path.resolve(sourceFile) &&
      pathExists(targetFile)
    ) {
      throw new Error(
        t(
          'A transcript with the same session ID already exists in the target project: {0}',
          targetFile
        )
      );
    }
    await fs.promises.mkdir(targetDir, { recursive: true });
    await atomicWriteFile(targetFile, JSON.stringify(next, null, 2));
    if (path.resolve(targetFile) !== path.resolve(sourceFile)) {
      await fs.promises.rm(sourceFile, { force: true });
    }
    ensureLegacyProjectFile(roots, targetProjectId, targetProject);
    return {
      mode,
      sessionId: session.id,
      targetProject,
      filePath: targetFile,
      files: 1,
      rewrittenEvents: 1,
      historyEntries: 0,
      sourceRemoved: true,
    };
  }

  const used = new Set<string>();
  const newSessionId = newId('ses_', used);
  const next = cloneJson(raw);
  const nextInfo = parseJsonObject(next.info) || next;
  nextInfo.id = newSessionId;
  if ('sessionID' in nextInfo) nextInfo.sessionID = newSessionId;
  nextInfo.projectID = targetProjectId;
  nextInfo.directory = targetProject;
  if ('path' in nextInfo) nextInfo.path = '';
  if ('workspaceID' in nextInfo) delete nextInfo.workspaceID;
  const targetDir = path.join(
    roots.storageRoot,
    'session',
    targetProjectId
  );
  const targetFile = path.join(targetDir, `${newSessionId}.json`);
  if (pathExists(targetFile)) {
    throw new Error(
      t(
        'A transcript with the same session ID already exists in the target project: {0}',
        targetFile
      )
    );
  }
  await fs.promises.mkdir(targetDir, { recursive: true });

  let files = 0;
  const messageFiles = await readLegacyRawMessages(
    roots,
    session.id,
    oldProjectId
  );
  const messageMap = new Map<string, string>();
  const parsedMessages = messageFiles.map((item) => {
    const oldMessageId = legacyMessageId(item.raw, item.file);
    const newMessageId = newId('msg_', used);
    messageMap.set(oldMessageId, newMessageId);
    return { ...item, oldMessageId, newMessageId };
  });

  // Collect part IDs first so part data and message references can be remapped together
  const partIdMap = new Map<string, string>();
  const parsedParts: Array<{
    oldMessageId: string;
    newMessageId: string;
    oldPartId: string;
    newPartId: string;
    raw: Record<string, any>;
  }> = [];
  for (const message of parsedMessages) {
    const partDir = path.join(
      roots.storageRoot,
      'part',
      message.oldMessageId
    );
    if (!pathExists(partDir)) continue;
    let partEntries: fs.Dirent[] = [];
    try {
      partEntries = await fs.promises.readdir(partDir, {
        withFileTypes: true,
      });
    } catch {
      partEntries = [];
    }
    for (const partEntry of partEntries) {
      if (!partEntry.isFile() || !partEntry.name.endsWith('.json')) continue;
      const partFile = path.join(partDir, partEntry.name);
      try {
        const partRaw = parseJsonObject(
          await fs.promises.readFile(partFile, 'utf8')
        );
        if (!partRaw) continue;
        const oldPartId =
          (typeof partRaw.id === 'string' ? partRaw.id : '') ||
          path.basename(partFile, '.json');
        const newPartId = newId('prt_', used);
        partIdMap.set(oldPartId, newPartId);
        parsedParts.push({
          oldMessageId: message.oldMessageId,
          newMessageId: message.newMessageId,
          oldPartId,
          newPartId,
          raw: partRaw,
        });
      } catch {
        // skip malformed part
      }
    }
  }
  const idMap = new Map<string, string>([
    ...messageMap.entries(),
    ...partIdMap.entries(),
  ]);

  if (parsedMessages.length === 0 && Array.isArray(nextInfo.messages)) {
    nextInfo.messages = (nextInfo.messages as Array<Record<string, any>>).map(
      (item) => {
        const itemInfo = parseJsonObject(item.info) || item;
        const oldMessageId =
          typeof itemInfo.id === 'string' ? itemInfo.id : '';
        const mapped = messageMap.get(oldMessageId) ?? newId('msg_', used);
        messageMap.set(oldMessageId, mapped);
        return rewriteLegacyObject(
          item,
          newSessionId,
          messageMap,
          idMap
        );
      }
    );
  }
  await atomicWriteFile(targetFile, JSON.stringify(next, null, 2));
  files += 1;

  if (parsedMessages.length > 0) {
    const targetMessageDir = path.join(
      roots.storageRoot,
      'message',
      newSessionId
    );
    await fs.promises.mkdir(targetMessageDir, { recursive: true });
    for (const message of parsedMessages) {
      const rewritten = rewriteLegacyObject(
        message.raw,
        newSessionId,
        messageMap,
        idMap
      );
      const messageInfo =
        parseJsonObject(rewritten.info) ||
        parseJsonObject(rewritten.message) ||
        rewritten;
      messageInfo.id = message.newMessageId;
      await fs.promises.writeFile(
        path.join(targetMessageDir, `${message.newMessageId}.json`),
        JSON.stringify(rewritten),
        'utf8'
      );
      files += 1;
    }
  }
  for (const part of parsedParts) {
    const targetPartDir = path.join(
      roots.storageRoot,
      'part',
      part.newMessageId
    );
    await fs.promises.mkdir(targetPartDir, { recursive: true });
    const rewritten = rewriteLegacyObject(
      part.raw,
      newSessionId,
      messageMap,
      idMap
    );
    rewritten.id = part.newPartId;
    await fs.promises.writeFile(
      path.join(targetPartDir, `${part.newPartId}.json`),
      JSON.stringify(rewritten),
      'utf8'
    );
    files += 1;
  }
  const diffFile = path.join(
    roots.storageRoot,
    'session_diff',
    `${session.id}.json`
  );
  if (pathExists(diffFile)) {
    const targetDiff = path.join(
      roots.storageRoot,
      'session_diff',
      `${newSessionId}.json`
    );
    await fs.promises.mkdir(path.dirname(targetDiff), { recursive: true });
    await fs.promises.copyFile(diffFile, targetDiff);
    files += 1;
  }
  ensureLegacyProjectFile(roots, targetProjectId, targetProject);
  return {
    mode,
    sessionId: newSessionId,
    targetProject,
    filePath: targetFile,
    files,
    rewrittenEvents: files,
    historyEntries: 0,
    sourceRemoved: true,
  };
}

export async function transferOpenCodeSession(
  session: SessionInfo,
  opts: AgentOptions,
  targetProject: string,
  mode: TransferMode
): Promise<SessionTransferResult> {
  if (session.agent !== 'opencode') {
    throw new Error(
      t('Moving or copying sessions between projects is supported for Claude Code and OpenCode only.')
    );
  }
  if (!targetProject || !path.isAbsolute(targetProject)) {
    throw new Error(t('The target project path must be an absolute path.'));
  }
  const resolvedTarget = path.resolve(targetProject);
  if (
    mode === 'move' &&
    session.projectPath &&
    normalizeKey(session.projectPath, opts.platform) ===
      normalizeKey(resolvedTarget, opts.platform)
  ) {
    throw new Error(t('The target project folder is the same as the current one.'));
  }
  const roots = resolveOpenCodeRoots(opts);
  const dbPath = await resolveOpenCodeDbFile(roots);
  if (
    session.filePath &&
    session.filePath.toLowerCase().endsWith('.json') &&
    pathExists(session.filePath)
  ) {
    return transferLegacySession(
      session,
      opts,
      resolvedTarget,
      mode,
      roots
    );
  }
  if (pathExists(dbPath)) {
    return transferSqliteSession(
      session,
      opts,
      resolvedTarget,
      mode,
      roots,
      dbPath
    );
  }
  return transferLegacySession(
    session,
    opts,
    resolvedTarget,
    mode,
    roots
  );
}
