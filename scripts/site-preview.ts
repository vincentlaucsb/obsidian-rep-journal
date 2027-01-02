import process from 'node:process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

import { base } from './site-paths.ts';
const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.md': 'text/plain', '.svg': 'image/svg+xml', '.zip': 'application/zip', '.wasm': 'application/wasm' };
createServer((req, res) => {
  const path = new URL(req.url!, 'http://localhost').pathname;
  if (path === base.slice(0, -1)) { res.writeHead(301, { Location: base }).end(); return; }
  let relative: string;
  try { relative = decodeURIComponent(path.slice(base.length)); }
  catch { res.writeHead(400).end(); return; }
  const file = resolve(import.meta.dirname, '../dist', relative + (path.endsWith('/') ? 'index.html' : ''));
  if (!path.startsWith(base) || !file.startsWith(resolve(import.meta.dirname, '../dist') + sep)) { res.writeHead(404).end(); return; }
  void readFile(file).then(bytes => res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(bytes),
    () => res.writeHead(404).end());
}).listen(4328, '127.0.0.1', () => process.stdout.write('http://127.0.0.1:4328' + base + '\n'));
