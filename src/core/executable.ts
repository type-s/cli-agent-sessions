import * as fs from 'fs';
import * as path from 'path';

/**
 * How long a PATH lookup result is reused. File-watcher driven refreshes can run every
 * few seconds; without caching, every supported adapter would scan PATH synchronously
 * on each refresh even when that CLI is not installed. Manual refresh, configuration
 * changes and newly appearing agent data directories clear this cache explicitly.
 */
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX_ENTRIES = 256;

interface CacheEntry {
  value: string | undefined;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/** Clear cached executable lookups (used by manual refresh and configuration changes). */
export function clearExecutableCache(): void {
  cache.clear();
}

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function candidateNames(
  name: string,
  platform: NodeJS.Platform,
  pathext: string | undefined
): string[] {
  if (path.extname(name)) return [name];
  if (platform !== 'win32') return [name];
  const exts = (pathext || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((ext) => ext.trim())
    .filter(Boolean);
  // Windows filesystems are case-insensitive; keep one spelling per extension instead of
  // probing both lower and upper case variants (halves the number of stat calls).
  const seen = new Set<string>();
  const all: string[] = [];
  const add = (ext: string): void => {
    const normalized = ext.startsWith('.') ? ext : `.${ext}`;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    all.push(name + normalized);
  };
  for (const ext of exts) add(ext);
  for (const ext of ['.exe', '.cmd', '.bat', '.ps1']) add(ext);
  return all;
}

function resolveExecutable(
  command: string,
  platform: NodeJS.Platform,
  pathEnv: string | undefined,
  pathext: string | undefined
): string | undefined {
  const isExplicitPath =
    path.isAbsolute(command) ||
    command.includes('/') ||
    command.includes('\\');

  if (isExplicitPath) {
    for (const candidate of candidateNames(command, platform, pathext)) {
      if (isFile(candidate)) return candidate;
    }
    return undefined;
  }

  const dirs = (pathEnv || '')
    .split(platform === 'win32' ? ';' : ':')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  const names = candidateNames(command, platform, pathext);
  for (const dir of dirs) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (isFile(full)) return full;
    }
  }
  return undefined;
}

/**
 * Resolve an executable from PATH without running it.
 * Results are cached briefly so repeated tree refreshes do not re-scan PATH for every
 * supported agent. Call clearExecutableCache() to force a fresh lookup.
 */
export function findExecutable(
  name: string,
  platform: NodeJS.Platform = process.platform,
  pathEnv: string | undefined = process.env.PATH,
  pathext: string | undefined = process.env.PATHEXT
): string | undefined {
  const command = (name || '').trim().replace(/^"(.*)"$/, '$1');
  if (!command) return undefined;

  const now = Date.now();
  const key = `${platform}\u0000${pathEnv || ''}\u0000${pathext || ''}\u0000${command}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.value;

  const value = resolveExecutable(command, platform, pathEnv, pathext);
  if (cache.size >= CACHE_MAX_ENTRIES) {
    for (const [entryKey, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(entryKey);
    }
    if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
  }
  cache.set(key, { value, expiresAt: now + CACHE_TTL_MS });
  return value;
}
