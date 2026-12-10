import * as fs from 'fs';
import * as path from 'path';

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
  const all = new Set<string>();
  for (const ext of exts) all.add(name + ext.toLowerCase());
  for (const ext of exts) all.add(name + ext.toUpperCase());
  for (const ext of ['.exe', '.cmd', '.bat', '.ps1']) {
    all.add(name + ext);
    all.add(name + ext.toUpperCase());
  }
  return [...all];
}

/**
 * Resolve an executable from PATH without running it.
 */
export function findExecutable(
  name: string,
  platform: NodeJS.Platform = process.platform,
  pathEnv: string | undefined = process.env.PATH,
  pathext: string | undefined = process.env.PATHEXT
): string | undefined {
  const command = (name || '').trim().replace(/^"(.*)"$/, '$1');
  if (!command) return undefined;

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
