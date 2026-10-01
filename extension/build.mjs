import * as esbuild from 'esbuild';
import { cpSync } from 'node:fs';

const options = {
  entryPoints: {
    hook: 'src/page/hook.ts',
    content: 'src/content/main.ts',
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
if (process.argv.includes('--watch')) {
  await (await esbuild.context(options)).watch();
} else {
  await esbuild.build(options);
}
