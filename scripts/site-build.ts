import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { sveltePlugin } from './svelte-esbuild.ts';

await mkdir('dist/demo', { recursive: true });
await copyFile('styles.css', 'dist/demo/style.css');
await copyFile('site/demo.html', 'dist/demo/index.html');
await copyFile('site/demo.css', 'dist/demo/demo.css');
await build({
  entryPoints: ['site/demo.ts'], outfile: 'dist/demo/demo.js', bundle: true, format: 'esm',
  platform: 'browser', plugins: [sveltePlugin], alias: { 'quail-csv': 'quail-csv/single' }, minify: true,
});
