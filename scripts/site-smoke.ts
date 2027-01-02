import assert from 'node:assert/strict';
import process from 'node:process';
import { published } from './site-paths.ts';

const roots = [published, 'https://vincela.com/rep-journal/'];
const checks = ['', '/', '/demo/', '/ai/?source=smoke', '/docs/', '/authoring/README.md'];
for (const root of roots) {
  for (const suffix of checks) {
    const url = root.slice(0, -1) + suffix;
    try {
      const first = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
      const location = first.headers.get('location');
      const last = location ? await fetch(url, { signal: AbortSignal.timeout(15000) }) : first;
      process.stdout.write(url + ' → ' + first.status + ' ' + (location ?? '') + ' → ' + last.status + ' ' + last.url + '\n');
      if (root !== published || !suffix) {
        assert.ok(location && [301, 302, 307, 308].includes(first.status));
      }
      assert.equal(last.status, 200);
      assert.equal(last.url, published.slice(0, -1) + (suffix || '/'));
      assert.match(await last.text(), /Rep Journal/);
    } catch (error) {
      process.stderr.write(String(error) + '\n');
      process.exitCode = 1;
    }
  }
}
