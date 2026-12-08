import * as path from 'path';
import { createClaudeFamilyAdapter } from './claudeFamily';
import { expandHome } from '../core/util';

export const openclaudeAdapter = createClaudeFamilyAdapter({
  id: 'openclaude',
  displayName: 'OpenClaude CLI',
  icon: 'sparkle',
  configDirName: '.openclaude',
  projectsSubdir: 'projects',
  historyFileName: 'history.jsonl',
  legacyFileName: '.openclaude.json',
  defaultBinary: 'openclaude',
  rootDir: (opts) => {
    const envRoot = (process.env.OPENCLAUDE_CONFIG_DIR || '').trim();
    return envRoot
      ? expandHome(envRoot, opts.homeDir)
      : path.join(opts.homeDir, '.openclaude');
  },
  resumeArgs: (sessionId) => ['--resume', sessionId],
});
