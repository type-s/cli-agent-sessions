import * as path from 'path';
import { createClaudeFamilyAdapter } from './claudeFamily';
import { expandHome, pathExists } from '../core/util';

export const qoderAdapter = createClaudeFamilyAdapter({
  id: 'qoder',
  displayName: 'Qoder CLI',
  icon: 'organization',
  configDirName: '.qoder',
  projectsSubdir: 'projects',
  historyFileName: 'history.jsonl',
  defaultBinary: 'qoder',
  rootDir: (opts) => {
    const envRoot = (process.env.QODER_CONFIG_DIR || '').trim();
    if (envRoot) return expandHome(envRoot, opts.homeDir);
    const primary = path.join(opts.homeDir, '.qoder');
    const china = path.join(opts.homeDir, '.qoder-cn');
    return !pathExists(primary) && pathExists(china) ? china : primary;
  },
  resumeArgs: (sessionId) => ['-r', sessionId],
});
