import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { sveltePlugin } from './svelte-esbuild.ts';

await mkdir('dist/demo', { recursive: true });
await copyFile('styles.css', 'dist/demo/style.css');
await writeFile('dist/demo/index.html', (await readFile('standalone/index.html', 'utf8')).replace('/style.css', './style.css').replace('/bootstrap.js', './demo.js'));
await build({
  entryPoints: ['site/demo.ts'], outfile: 'dist/demo/demo.js', bundle: true, format: 'esm',
  platform: 'browser', plugins: [sveltePlugin], alias: { 'quail-csv': 'quail-csv/single' }, minify: true,
});
