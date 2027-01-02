import { build } from 'esbuild';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { marked } from 'marked';
import { svelteNotices, sveltePlugin } from './svelte-esbuild.ts';
import { base, repo } from './site-paths.ts';

const read = (path: string) => readFile(path, 'utf8');
const expand = (text: string) => text.replace(/@base\//g, base).replace(/@repo/g, repo);

async function page(path: string, title: string, content: string) {
  await mkdir('dist/' + path, { recursive: true });
  await writeFile('dist/' + path + 'index.html', expand(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Rep Journal</title>
<link rel="icon" href="@base/icon.svg">
<link rel="stylesheet" href="@base/site.css">
</head>
<body>
<nav><a class="brand" href="@base/"><img alt="" src="@base/icon.svg" width="36" height="36">Rep Journal</a>
<div class="links"><a href="@base/demo/">Demo</a><a href="@base/ai/">AI prompts</a><a href="@base/docs/">Docs</a><a href="@repo">GitHub</a></div></nav>
<main>${content}</main>
<footer><a href="@base/#install">Install Rep Journal</a><a href="@base/authoring/">Authoring kit</a><a href="@repo/blob/master/LICENSE">MIT license</a></footer>
</body></html>`));
}

await rm('dist', { recursive: true, force: true });
await mkdir('dist/demo', { recursive: true });
for (const name of ['today.png', 'icon.svg', 'site.css']) await copyFile('site/' + name, 'dist/' + name);
await page('', 'Workout log', await read('site/home.html'));
const docs = { 'WORKOUT-PLANS': 'Workout plans and splits', IMPORT: 'Import workouts', DATA: 'Data and migration', CSV: 'Monthly CSV format' };
await page('docs/', 'Documentation', '<article><h1>Documentation</h1>' +
  Object.entries(docs).map(([id, name]) => `<p><a href="@base/docs/${id}/">${name}</a></p>`).join('') + '</article>');
for (const [id, title] of Object.entries(docs)) {
  const html = marked.parse(await read('docs/' + id + '.md'), { async: false })
    .replace(/href="(?!https?:|#)([^"]+)"/g, (_, path: string) => {
      const [file, hash] = path.split('#');
      const key = file.replace(/\.md$/, '');
      const url = key in docs ? base + 'docs/' + key + '/' : new URL(file, repo + '/blob/master/docs/').href;
      return 'href="' + url + (hash ? '#' + hash : '') + '"';
    })
    .replace(/<h([1-6])>([^<]+)<\/h\1>/g, (_, level: string, heading: string) =>
      `<h${level} id="${heading.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/ /g, '-')}">${heading}</h${level}>`);
  await page('docs/' + id + '/', title, '<article>' + html + '</article>');
}
await page('ai/', 'AI guidance', '<article><h1>Writing plans with AI</h1><p>Share only the routine you want to convert. Ask for a <a href="@base/docs/WORKOUT-PLANS/">Markdown plan</a> with your existing exercise names.</p></article>');
await page('authoring/', 'Authoring', '<article><h1>Authoring</h1><a href="@base/docs/WORKOUT-PLANS/">Write a plan</a></article>');

await copyFile('styles.css', 'dist/demo/style.css');
await writeFile('dist/demo/index.html', expand(await read('site/demo.html')));
await copyFile('site/demo.css', 'dist/demo/demo.css');
const svg = 'node_modules/svgplot-wasm/';
const notices = ['svgplot-wasm/LICENSE', '@oddbird/popover-polyfill/LICENSE', 'yaml/LICENSE',
  ...(await readdir(svg + 'licenses')).map(file => 'svgplot-wasm/licenses/' + file)];
await writeFile('dist/demo/licenses.txt', [...svelteNotices, ...await Promise.all(notices.map(file => read('node_modules/' + file)))].join('\n'));
const bundle = await build({
  entryPoints: ['site/demo.ts'], outfile: 'dist/demo/demo.js', bundle: true, format: 'esm', metafile: true,
  platform: 'browser', plugins: [sveltePlugin], alias: { 'quail-csv': 'quail-csv/single' }, minify: true,
});
for (const file of Object.keys(bundle.metafile.inputs)) {
  if (/^(tests|scripts)\/|^node:|\/obsidian\//.test(file)) throw new Error('Unexpected browser dependency ' + file);
}
