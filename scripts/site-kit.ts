import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { zipSync } from 'fflate';
import { marked } from 'marked';
import { templates } from '../authoring/prompts.ts';
import { published } from './site-paths.ts';

const examples = ['Press.md', 'Legs.md', 'Carry.md', 'Rotation.md', 'Broken.md', 'workouts.json'];
const read = (path: string) => readFile(path, 'utf8');
export async function kit() {
  const dir = 'dist/authoring/';
  await mkdir(dir + 'examples', { recursive: true });
  const files: Record<string, Uint8Array> = {};
  const prompts = templates(published + 'authoring/');
  const script = await build({
    entryPoints: ['authoring/check.ts'], platform: 'browser', external: ['node:*'], format: 'esm', bundle: true,
    minify: true, write: false, banner: { js: '/*! YAML\n' + await read('node_modules/yaml/LICENSE') + '*/' },
  });
  files['check.mjs'] = script.outputFiles[0].contents;
  files['LICENSE'] = await readFile('LICENSE');
  files['prompts.json'] = new TextEncoder().encode(JSON.stringify(prompts, null, 2));
  for (const file of ['README.md', 'manifest.json', ...examples.map(e => 'examples/' + e)]) {
    files[file] = await readFile('authoring/' + file);
  }
  for (const [name, bytes] of Object.entries(files)) await writeFile(dir + name, bytes);
  await writeFile(dir + 'authoring.zip', zipSync(files));
  await build({ entryPoints: ['site/copy.ts'], outfile: 'dist/ai/copy.js', minify: true });

  const downloads = '<p class="actions"><a href="@base/authoring/authoring.zip">Download offline kit (ZIP)</a><a href="@base/authoring/README.md">Plain Markdown guide</a><a href="@base/authoring/examples/Press.md">Sample plan</a></p>';
  const guide = `<article>${downloads}<details><summary>Individual files</summary><ul>${Object.keys(files).map(file =>
    `<li><a href="@base/authoring/${file}" download>${file}</a></li>`).join('')}</ul></details>${marked.parse(await read('authoring/README.md'), { async: false })}</article>`;
  const ai = `<article><h1>Bring your own AI</h1>
<p>Copy a prompt, add your routine and paste it into your assistant. If it can’t open links, paste the guide and sample too.</p>
<p>Only your clipboard changes here. Anything you send to another service, including notes or screenshots, goes to that provider. Share the smallest useful excerpt and remove personal details.</p>
${downloads}
<p><a class="primary" href="@base/demo/#try-plan">Try a plan in the demo →</a></p>
${prompts.map(({ title, text, example }, i) => `<section class="prompt">
<h2>${title}</h2><p>Fictional input</p><pre>${example}</pre>
<button aria-describedby="prompt-${i}">Copy prompt</button> <span role="status"></span>
<details${i === 0 ? ' open' : ''}><summary>View prompt</summary>
<textarea readonly id="prompt-${i}" aria-label="${title}">${text}</textarea></details></section>`).join('')}
<script type="module" src="@base/ai/copy.js"></script></article>`;
  return { guide, ai };
}
