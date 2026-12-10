import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { t } from './i18n';

export function expandHome(input: string, home: string): string {
  const value = (input || '').trim();
  if (!value) return '';
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(home, value.slice(2));
  }
  return value;
}

export function pathExists(target: string): boolean {
  if (!target) return false;
  try {
    return fs.existsSync(target);
  } catch {
    return false;
  }
}

export function statSyncSafe(target: string): fs.Stats | undefined {
  try {
    return fs.statSync(target);
  } catch {
    return undefined;
  }
}

export async function statSafe(
  target: string
): Promise<fs.Stats | undefined> {
  try {
    return await fs.promises.stat(target);
  } catch {
    return undefined;
  }
}

export function toMillis(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1e11 ? Math.round(numeric * 1000) : Math.round(numeric);
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function parseJsonLine(line: string): Record<string, any> | undefined {
  const text = line.trim();
  if (!text) return undefined;
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, any>;
    }
  } catch {
    // skip malformed lines
  }
  return undefined;
}

async function readChunkLines(
  file: string,
  maxBytes: number,
  from: 'head' | 'tail'
): Promise<string[]> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return [];
  }
  if (stat.size === 0) return [];
  const bytes = Math.min(maxBytes, stat.size);
  const start = from === 'tail' ? stat.size - bytes : 0;
  const handle = await fs.promises.open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    await handle.read(buffer, 0, bytes, start);
    const lines = buffer
      .toString('utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    if (start > 0 && lines.length > 0) {
      // the first line may be truncated
      lines.shift();
    }
    if (start + bytes < stat.size && lines.length > 0) {
      // the last line may be truncated
      lines.pop();
    }
    return lines;
  } finally {
    await handle.close();
  }
}

export function readHeadLines(file: string, maxBytes: number): Promise<string[]> {
  return readChunkLines(file, maxBytes, 'head');
}

export function readTailLines(file: string, maxBytes: number): Promise<string[]> {
  return readChunkLines(file, maxBytes, 'tail');
}

export async function readJsonlLines(
  file: string,
  onLine: (line: string) => void | Promise<void>
): Promise<void> {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      await onLine(line);
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}

export async function atomicWriteFile(
  file: string,
  content: string
): Promise<void> {
  const dir = path.dirname(file);
  const tmp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`
  );
  await fs.promises.writeFile(tmp, content, 'utf8');
  try {
    await fs.promises.rename(tmp, file);
  } catch (error) {
    // On Windows, rename may fail when the target exists; fall back to overwriting
    await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
    await fs.promises.writeFile(file, content, 'utf8');
    if (!(error instanceof Error)) throw error;
  }
}

export function truncate(text: string, max: number, ellipsis = '…'): string {
  const value = text || '';
  if (value.length <= max) return value;
  if (max <= 0) return '';
  return value.slice(0, Math.max(0, max - ellipsis.length)) + ellipsis;
}

export function collapseWhitespace(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim();
}

export function stripAnsi(text: string): string {
  return (text || '')
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '');
}

export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

export function formatRelativeTime(
  timestamp: number | undefined,
  now = Date.now()
): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const diff = now - timestamp;
  if (diff < 0) return t('just now');
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return t('just now');
  if (diff < hour) return t('{0} min ago', Math.floor(diff / minute));
  if (diff < day) return t('{0} hr ago', Math.floor(diff / hour));
  if (diff < 30 * day) return t('{0} d ago', Math.floor(diff / day));
  return formatDate(timestamp);
}

export function formatDate(timestamp: number): string {
  const date = new Date(timestamp);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateTime(timestamp: number | undefined): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${formatDate(timestamp)} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}:${pad(date.getSeconds())}`;
}

export function normalizePathKey(
  target: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (!target) return '';
  let key: string;
  try {
    key = path.resolve(target);
  } catch {
    key = target;
  }
  key = key.replace(/[\\/]+$/, '');
  return platform === 'win32' ? key.toLowerCase() : key;
}

/**
 * Return whether the session project and workspace directories are related (equal or nested).
 * Used to locate and expand matching history when a workspace is opened.
 */
export function isRelatedProjectPath(
  projectPath: string,
  workspacePath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!projectPath || !workspacePath) return false;
  const project = normalizePathKey(projectPath, platform);
  const workspace = normalizePathKey(workspacePath, platform);
  if (!project || !workspace) return false;
  if (project === workspace) return true;

  const isWithin = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    if (!relative) return true;
    return (
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };

  return isWithin(project, workspace) || isWithin(workspace, project);
}

/**
 * Claude Code encodes an absolute project path as a directory name by replacing non-alphanumeric characters with `-`.
 * For example, D:\a\b -> D--a-b and /Users/a/b -> -Users-a-b.
 */
export function encodeClaudeProjectDir(
  projectPath: string,
  _platform: NodeJS.Platform = process.platform
): string {
  return (projectPath || '').replace(/[^A-Za-z0-9]/g, '-');
}

export function decodeClaudeProjectDir(
  dirName: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (!dirName) return '';
  const drive = /^([A-Za-z])--/.exec(dirName);
  if (drive) {
    const rest = dirName.slice(3).replace(/-/g, '\\');
    return rest ? `${drive[1]}:\\${rest}` : `${drive[1]}:\\`;
  }
  if (dirName.startsWith('-')) {
    const rest = dirName.slice(1).replace(/-/g, '/');
    return `/${rest}`;
  }
  // Non-standard encoding; return as-is (it may not be a path)
  return platform === 'win32' ? dirName : dirName;
}

const CONTROL_TAG_RE =
  /^<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|user-prompt-submit-hook|task-notification|tool-use-id|tool-result)/i;

export function isControlText(text: string): boolean {
  const value = (text || '').trim();
  if (!value) return true;
  if (CONTROL_TAG_RE.test(value)) return true;
  if (/^\[Pasted text #\d+/i.test(value)) return true;
  if (/^\[Request interrupted by user/i.test(value)) return true;
  if (/^\[Image #\d+/i.test(value)) return true;
  return false;
}

/** Whether a user prompt is suitable as a session title */
export function isMeaningfulPrompt(text: string): boolean {
  const value = collapseWhitespace(text);
  if (!value) return false;
  if (value.startsWith('/') && !value.includes(' ')) return false;
  if (isControlText(value)) return false;
  if (value.length < 2) return false;
  return true;
}

export function escapeHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Fallback command construction when terminal shell integration is unavailable.
 * Treat Windows as PowerShell by default (VS Code's default terminal).
 */
export function quoteForShell(
  arg: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (!arg) return '""';
  if (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(arg)) return arg;
  if (platform === 'win32') {
    const escaped = arg
      .replace(/([`"$])/g, '`$1')
      .replace(/\r?\n/g, ' ');
    return `"${escaped}"`;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function buildCommandLine(
  command: string,
  args: string[],
  platform: NodeJS.Platform = process.platform
): string {
  return [command, ...args].map((part) => quoteForShell(part, platform)).join(' ');
}

export function safeBasename(target: string): string {
  if (!target) return '';
  const normalized = target.replace(/[\\/]+$/, '');
  const base = path.basename(normalized);
  if (base) return base;
  return normalized;
}

export async function listFilesRecursive(
  root: string,
  maxDepth: number,
  match: (name: string) => boolean
): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && match(entry.name)) {
        out.push(full);
      }
    }
  };
  await walk(root, 0);
  return out;
}
