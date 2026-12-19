import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isAgentId } from '../agents';
import { SessionInfo } from './types';
import { atomicWriteFile, isRelatedProjectPath, statSafe } from './util';

/**
 * Cross-window handoff for resuming sessions:
 * When the current window does not belong to the session project, write the request to global storage,
 * open the project in a new VS Code window; the new window reads and consumes the request on startup and resumes the session in that project.
 */

export const RESUME_HANDOFF_TTL_MS = 5 * 60 * 1000;
const HANDOFF_VERSION = 1;
const HANDOFF_SUFFIX = '.json';

interface ResumeHandoffFile {
  version: number;
  createdAt: number;
  session: SessionInfo;
}

export interface ClaimedResumeHandoff {
  file: string;
  session: SessionInfo;
}

function parseSession(value: unknown): SessionInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (!isAgentId(record.agent)) return undefined;
  if (typeof record.id !== 'string' || !record.id.trim()) return undefined;
  if (
    typeof record.projectPath !== 'string' ||
    !record.projectPath.trim()
  ) {
    return undefined;
  }
  const title =
    typeof record.title === 'string' && record.title.trim()
      ? record.title
      : record.id;
  const continuedFrom = Array.isArray(record.continuedFrom)
    ? record.continuedFrom.filter(
        (id): id is string => typeof id === 'string' && id.length > 0
      )
    : [];
  const forkedFrom =
    typeof record.forkedFrom === 'string' && record.forkedFrom.trim()
      ? record.forkedFrom.trim()
      : undefined;
  return {
    agent: record.agent,
    id: record.id,
    title,
    titleSource: 'id',
    projectPath: record.projectPath,
    filePath: typeof record.filePath === 'string' ? record.filePath : '',
    lastActive:
      typeof record.lastActive === 'number' &&
      Number.isFinite(record.lastActive)
        ? record.lastActive
        : 0,
    size:
      typeof record.size === 'number' && Number.isFinite(record.size)
        ? record.size
        : 0,
    promptCount:
      typeof record.promptCount === 'number' &&
      Number.isFinite(record.promptCount)
        ? record.promptCount
        : 0,
    ...(continuedFrom.length > 0 ? { continuedFrom } : {}),
    ...(forkedFrom ? { forkedFrom } : {}),
  };
}

export async function createResumeHandoff(
  dir: string,
  session: SessionInfo,
  now = Date.now()
): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true });
  const token = `${now.toString(36)}-${process.pid.toString(
    36
  )}-${crypto.randomBytes(6).toString('hex')}`;
  const file = path.join(dir, `resume-${token}${HANDOFF_SUFFIX}`);
  const payload: ResumeHandoffFile = {
    version: HANDOFF_VERSION,
    createdAt: now,
    session,
  };
  await atomicWriteFile(file, JSON.stringify(payload));
  return file;
}

export async function removeResumeHandoff(file: string): Promise<void> {
  await fs.promises.rm(file, { force: true }).catch(() => undefined);
}

interface HandoffReadResult {
  handoff?: ResumeHandoffFile;
  expired: boolean;
}

async function readHandoff(
  file: string,
  now: number
): Promise<HandoffReadResult> {
  let text: string;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch {
    return { expired: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { expired: false };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { expired: false };
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== HANDOFF_VERSION) {
    return { expired: false };
  }
  if (
    typeof record.createdAt !== 'number' ||
    !Number.isFinite(record.createdAt)
  ) {
    return { expired: false };
  }
  if (
    now - record.createdAt > RESUME_HANDOFF_TTL_MS ||
    record.createdAt - now > 60_000
  ) {
    return { expired: true };
  }
  const session = parseSession(record.session);
  if (!session) return { expired: false };
  return {
    expired: false,
    handoff: {
      version: HANDOFF_VERSION,
      createdAt: record.createdAt,
      session,
    },
  };
}

/**
 * Claim a resume request that belongs to the current window workspace.
 * Use an atomic rename in the same directory for single-consumer semantics, preventing duplicate resumes.
 */
export async function claimResumeHandoff(
  dir: string,
  workspacePaths: readonly string[],
  now = Date.now()
): Promise<ClaimedResumeHandoff | undefined> {
  if (workspacePaths.length === 0) return undefined;

  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return undefined;
  }

  const matching: Array<ResumeHandoffFile & { file: string }> = [];
  for (const name of names) {
    const file = path.join(dir, name);
    const stat = await statSafe(file);
    if (!stat || !stat.isFile()) continue;

    // Clean up claimed files left behind by an abnormal exit
    if (name.includes(`${HANDOFF_SUFFIX}.claimed-`)) {
      if (now - stat.mtimeMs > RESUME_HANDOFF_TTL_MS) {
        await removeResumeHandoff(file);
      }
      continue;
    }
    if (!name.startsWith('resume-') || !name.endsWith(HANDOFF_SUFFIX)) {
      continue;
    }
    if (now - stat.mtimeMs > RESUME_HANDOFF_TTL_MS * 2) {
      await removeResumeHandoff(file);
      continue;
    }

    const result = await readHandoff(file, now);
    const handoff = result.handoff;
    if (!handoff) {
      // Remove expired requests immediately; keep malformed ones briefly to avoid racing with a write
      if (
        result.expired ||
        now - stat.mtimeMs > RESUME_HANDOFF_TTL_MS * 2
      ) {
        await removeResumeHandoff(file);
      }
      continue;
    }
    if (
      !workspacePaths.some((workspacePath) =>
        isRelatedProjectPath(
          handoff.session.projectPath,
          workspacePath,
          process.platform
        )
      )
    ) {
      continue;
    }
    matching.push({ ...handoff, file });
  }

  matching.sort((a, b) => b.createdAt - a.createdAt);
  for (const candidate of matching) {
    const claimed = `${candidate.file}.claimed-${process.pid}-${crypto
      .randomBytes(4)
      .toString('hex')}`;
    try {
      await fs.promises.rename(candidate.file, claimed);
    } catch {
      // another window already claimed it
      continue;
    }
    const result = await readHandoff(claimed, now);
    await removeResumeHandoff(claimed);
    if (result.handoff) {
      return { file: candidate.file, session: result.handoff.session };
    }
  }
  return undefined;
}
