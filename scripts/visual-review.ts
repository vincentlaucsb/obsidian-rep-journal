import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const marker = '<!-- rep-journal-visual-review -->';
const prefix = 'tests/visual-baselines/';
const imagePath = /^tests\/visual-baselines\/(desktop|mobile)-(light|dark)\/[a-z0-9-]{1,64}\.png$/;
interface Tree { truncated: boolean; tree: { path: string; sha: string; type: string }[] }
interface Run { id: number; name: string; head_sha: string; conclusion: string; event: string }
interface Pull { number: number; state: string; head: { sha: string }; base: { sha: string } }
interface Artifact { id: number; name: string; expired: boolean }
interface Comment { id: number; user: { login: string }; body: string }

export function gallery(tree: Tree) {
  assert(!tree.truncated, 'Incomplete Git tree');
  return new Map(tree.tree.filter(file => file.type === 'blob' && imagePath.test(file.path)).map(file => [file.path, file.sha]));
}

export function visualReview(repo: string, base: string, head: string, before: Map<string, string>,
  after: Map<string, string>, run?: Run, artifacts: Artifact[] = []) {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repo) && [base, head].every(sha => /^[0-9a-f]{40}$/.test(sha)));
  const paths = [...new Set([...before.keys(), ...after.keys()])].filter(path =>
    imagePath.test(path) && before.get(path) !== after.get(path)).sort();
  const url = 'https://github.com/' + repo;
  const lines = [marker, '## Screenshot review', '',
    '**' + paths.length + ' changed** · [Browse ' + after.size + ' approved screenshots](' + url + '/tree/' + head + '/' + prefix + ')',
    ''];
  if (run) {
    assert(Number.isSafeInteger(run.id));
    const link = url + '/actions/runs/' + run.id;
    lines.push('[Checks for `' + head.slice(0, 7) + '`](' + link + ')');
    for (const artifact of artifacts) {
      const label = artifact.name === 'screenshot-gallery' ? 'Download screenshot gallery and differences'
        : artifact.name === 'obsidian-ui-results' ? 'Download UI failures and traces' : undefined;
      if (label && !artifact.expired && Number.isSafeInteger(artifact.id)) {
        lines.push(' · [' + label + '](' + link + '/artifacts/' + artifact.id + ')');
      }
    }
    lines.push('');
  }
  const image = (sha: string, path: string) => {
    const src = 'https://raw.githubusercontent.com/' + repo + '/' + sha + '/' + path;
    return '[![' + path.slice(prefix.length) + '](' + src + ')](' + src + ')';
  };
  for (const layout of new Set(paths.map(path => path.split('/')[2]))) {
    const files = paths.filter(path => path.split('/')[2] === layout);
    lines.push('<details>', '<summary>' + layout + ' · ' + files.length + '</summary>', '',
      '| Screen | Before | After |', '| --- | --- | --- |');
    for (const file of files) {
      const label = file.split('/')[3].slice(0, -4).replace(/-/g, ' ');
      lines.push('| ' + label + ' | ' + (before.has(file) ? image(base, file) : 'Added') + ' | ' +
        (after.has(file) ? image(head, file) : 'Removed') + ' |');
    }
    lines.push('', '</details>', '');
  }
  if (paths.length) lines.push('[View the complete baseline diff](' + url + '/compare/' + base + '...' + head + ')');
  const body = lines.join('\n');
  assert(body.length < 65536, 'Screenshot review exceeds the GitHub comment limit.');
  return { body, changed: paths.length };
}

function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    post: { type: 'boolean' }, reference: { type: 'string' }, workflow: { type: 'boolean' },
  } });
  const repo = process.env.GITHUB_REPOSITORY ?? 'vincentlaucsb/obsidian-rep-journal';
  function api<T>(path: string, options: string[] = [], input?: string): T {
    return JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/' + path, ...options],
      { encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024 })) as T;
  }
  // The workflow runs the default branch's code. Read only GitHub metadata.
  // Never check out the PR, load its scripts or unpack its artifacts here.
  const run = values.workflow ? (JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH!, 'utf8')) as { workflow_run: Run }).workflow_run : undefined;
  if (run && (run.event !== 'pull_request' || run.name !== 'Checks' || run.conclusion === 'cancelled')) return;
  const number = run ? api<Pull[]>('commits/' + run.head_sha + '/pulls').find(pr =>
    pr.state === 'open' && pr.head.sha === run.head_sha)?.number : Number(positionals[0]);
  if (run && !number) return;
  assert(number && Number.isSafeInteger(number) && number > 0, 'Supply a PR number.');
  const pr = api<Pull>('pulls/' + number);
  if (pr.state !== 'open' || (run && pr.head.sha !== run.head_sha)) return;
  const head = pr.head.sha;
  const base = values.reference ?? api<{ merge_base_commit: { sha: string } }>('compare/' + pr.base.sha + '...' + head).merge_base_commit.sha;
  assert(/^[a-f0-9]{40}$/.test(base));
  const checks = run ?? api<{ workflow_runs: Run[] }>('actions/workflows/checks.yml/runs?event=pull_request&head_sha=' + head).workflow_runs[0];
  const artifacts = checks ? api<{ artifacts: Artifact[] }>('actions/runs/' + checks.id + '/artifacts').artifacts : [];
  const tree = (sha: string) => gallery(api<Tree>('git/trees/' + sha + '?recursive=1'));
  const { body, changed } = visualReview(repo, base, head, tree(base), tree(head), checks, artifacts);
  if (!values.post) { process.stdout.write(body + '\n'); return; }
  const login = run ? 'github-actions[bot]' : execFileSync('gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8' }).trim();
  const list = 'issues/' + number + '/comments';
  const existing = api<Comment[][]>(list + '?per_page=100', ['--paginate', '--slurp']).flat()
    .find(c => c.user.login === login && c.body.startsWith(marker));
  if (!existing && !changed && checks?.conclusion !== 'failure') return;
  if (existing?.body === body || api<Pull>('pulls/' + number).head.sha !== head) return;
  const result = api<{ html_url: string }>(existing ? 'issues/comments/' + existing.id : list,
    ['--method', existing ? 'PATCH' : 'POST', '--input', '-'], JSON.stringify({ body }));
  process.stdout.write(result.html_url + '\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
