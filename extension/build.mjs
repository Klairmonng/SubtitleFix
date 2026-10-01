import * as esbuild from 'esbuild';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';

const options = {
  entryPoints: {
    hook: 'src/page/index.ts',
    content: 'src/content/index.ts',
    background: 'src/background.ts',
    options: 'src/options.ts',
  },
  outdir: 'dist',
  bundle: true,
  format: 'iife',
  target: ['chrome120', 'firefox140'],
  logLevel: 'info',
};

cpSync('static', 'dist', { recursive: true });
// package.json holds the version (`npm version patch|minor`); the manifest gets it at build time.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const manifest = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
writeFileSync('dist/manifest.json', JSON.stringify({ ...manifest, version }, null, 2));
if (process.argv.includes('--watch')) {
  await (await esbuild.context(options)).watch();
} else {
  await esbuild.build(options);
}
