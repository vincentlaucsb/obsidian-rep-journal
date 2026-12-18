import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gallery, visualReview } from '../scripts/visual-review.ts';

const repo = 'example/journal';
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const dir = 'tests/visual-baselines/mobile-dark/';
const images = (files: string[]) => gallery({ truncated: false, tree: files.map(file => {
  const [name, sha] = file.split(':');
  return { type: 'blob', path: dir + name + '.png', sha };
}) });

void test('visual review links the correct versions of changed, new and retired screenshots', () => {
  const before = images(['history:1', 'empty:2', 'removed:3']);
  const after = images(['history:4', 'empty:2', 'new:5']);
  const { body, changed } = visualReview(repo, base, head, before, after);
  assert.equal(changed, 3);
  const link = (ref: string, name: string) => body.includes(repo + '/' + ref + '/' + dir + name + '.png');
  assert.ok(link(base, 'history') && link(head, 'history'));
  assert.ok(link(base, 'removed') && !link(head, 'removed'));
  assert.ok(!link(base, 'new') && link(head, 'new'));
  assert.doesNotMatch(body, /empty\.png/);
});

void test('failed checks with unchanged baselines retain only live, known artifact links', () => {
  const files = images(['history:1', 'bad](https://example.com):2', '../escape:3', 'unsafe@mention:4']);
  assert.equal(files.size, 1);
  const { body, changed } = visualReview(repo, base, head, files, files,
    { id: 10, event: 'pull_request', conclusion: 'failure', head_sha: head, name: 'Checks' }, [
      { id: 1, name: 'screenshot-gallery', expired: false },
      { id: 2, name: 'obsidian-ui-results', expired: false },
      { id: 3, name: 'screenshot-gallery', expired: true },
      { id: 4, name: '@mention', expired: false },
    ]);
  assert.equal(changed, 0);
  assert.match(body, /runs\/10\/artifacts\/1/);
  assert.match(body, /runs\/10\/artifacts\/2/);
  assert.doesNotMatch(body, /artifacts\/[34]|@mention/);
  assert.throws(() => gallery({ truncated: true, tree: [] }));
});
