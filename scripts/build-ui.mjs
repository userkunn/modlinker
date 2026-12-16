import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tailwind = resolve(dirname(require.resolve('@tailwindcss/cli/package.json')), 'dist/index.mjs');
const result = spawnSync(process.execPath, [tailwind, '-i', 'src/liquid.css', '-o', 'src/liquid.generated.css', '--minify'], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);
await build({
  absWorkingDir: root,
  entryPoints: ['src/liquid-ui.tsx'],
  outfile: 'src/liquid-ui.js',
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'eof',
  logLevel: 'info',
});
