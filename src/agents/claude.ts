import * as path from 'path';
import { createClaudeFamilyAdapter } from './claudeFamily';
import { expandHome } from '../core/util';

export const claudeAdapter = createClaudeFamilyAdapter({
  id: 'claude',
  displayName: 'Claude Code',
  icon: 'sparkle',
  configDirName: '.claude',
  projectsSubdir: 'projects',
  historyFileName: 'history.jsonl',
  legacyFileName: '.claude.json',
  defaultBinary: 'claude',
  rootDir: (opts) => {
    const envRoot = (process.env.CLAUDE_CONFIG_DIR || '').trim();
    return envRoot
      ? expandHome(envRoot, opts.homeDir)
      : path.join(opts.homeDir, '.claude');
  },
  resumeArgs: (sessionId) => ['--resume', sessionId],
});
