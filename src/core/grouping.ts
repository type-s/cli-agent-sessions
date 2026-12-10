import { AgentId, ProjectGroup, SessionInfo } from './types';
import { t } from './i18n';
import { normalizePathKey, safeBasename } from './util';

export function groupSessionsByProject(
  agent: AgentId,
  sessions: SessionInfo[],
  platform: NodeJS.Platform = process.platform
): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();

  for (const session of sessions) {
    const key = session.projectPath
      ? normalizePathKey(session.projectPath, platform)
      : '';
    let group = groups.get(key);
    if (!group) {
      group = {
        agent,
        path: session.projectPath || '',
        label: '',
        sessions: [],
        lastActive: 0,
      };
      groups.set(key, group);
    }
    group.sessions.push(session);
    group.lastActive = Math.max(group.lastActive, session.lastActive);
  }

  const list = [...groups.values()];
  for (const group of list) {
    group.sessions.sort((a, b) => b.lastActive - a.lastActive);
    group.label = group.path
      ? safeBasename(group.path)
      : t('Unknown project');
  }

  // Disambiguate projects with the same name using their parent directory
  const labelCount = new Map<string, number>();
  for (const group of list) {
    if (!group.path) continue;
    labelCount.set(group.label, (labelCount.get(group.label) ?? 0) + 1);
  }
  for (const group of list) {
    if (!group.path) continue;
    if ((labelCount.get(group.label) ?? 0) > 1) {
      const parent = safeBasename(group.path.replace(/[\\/][^\\/]+$/, ''));
      if (parent) group.label = `${parent}/${group.label}`;
    }
  }

  list.sort((a, b) => {
    if (!a.path && b.path) return 1;
    if (a.path && !b.path) return -1;
    return b.lastActive - a.lastActive;
  });
  return list;
}
