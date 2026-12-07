import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  external: ['vscode', 'node:sqlite'],
  logLevel: 'info',
};

const extensionBuild = {
  ...shared,
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
};

const selftestBuild = {
  ...shared,
  entryPoints: ['src/selftest.ts'],
  outfile: 'dist/selftest.cjs',
};

const smokeBuild = {
  ...shared,
  entryPoints: ['src/smoke.ts'],
  outfile: 'dist/smoke.cjs',
};

if (watch) {
  const context = await esbuild.context(extensionBuild);
  await context.watch();
  console.log('[esbuild] watching src/extension.ts ...');
} else {
  await esbuild.build(extensionBuild);
  await esbuild.build(selftestBuild);
  await esbuild.build(smokeBuild);
}
