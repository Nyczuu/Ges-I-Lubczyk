import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyRunError, killTree, makeRunner, realRunner, ScoutError, type Runner } from '../src/scout/run.ts';
import { scout, searchMarketplaceRepos, searchRepos, startSweep } from '../src/scout/github.ts';
import { SnapshotStore } from '../src/state/snapshots.ts';
import { BadRequest } from '../src/team/ticket-router.ts';

type Call = { bin: string; args: string[]; o?: { cwd?: string; timeoutMs?: number } };

function fakeRunner(reply: (c: Call) => string | Error): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = async (bin, args, o) => {
    const c = { bin, args, o };
    calls.push(c);
    const r = reply(c);
    if (r instanceof Error) throw r;
    return r;
  };
  return { run, calls };
}

const ghHit = (fullName: string, stars: number) => ({
  fullName, description: `desc of ${fullName}`, stargazersCount: stars,
  pushedAt: '2026-12-01T00:00:00Z', url: `https://github.com/${fullName}`, isArchived: false,
});
const FIELDS = 'fullName,description,stargazersCount,pushedAt,url,isArchived';
const store = () => new SnapshotStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scout-')), 'snapshots.json'));

test('searchRepos passes the exact gh args for a topic, with a 30 s timeout', async () => {
  const { run, calls } = fakeRunner(() => '[]');
  await searchRepos(run, { topic: 'claude-code-plugin' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, 'gh');
  assert.deepEqual(calls[0].args,
    ['search', 'repos', '--topic', 'claude-code-plugin', '--sort', 'stars', '--limit', '30', '--json', FIELDS]);
  assert.equal(calls[0].o?.timeoutMs, 30_000);
});

test('searchRepos passes a query as one positional argument', async () => {
  const { run, calls } = fakeRunner(() => '[]');
  await searchRepos(run, { query: 'code review skills' }, 5);
  assert.deepEqual(calls[0].args,
    ['search', 'repos', 'code review skills', '--sort', 'stars', '--limit', '5', '--json', FIELDS]);
});

test('searchRepos refuses unsafe input without calling the runner', async () => {
  const { run, calls } = fakeRunner(() => '[]');
  for (const q of [{ query: '--help' }, { topic: 'A B' }, { topic: '-x' }, { query: 'a;rm' }, {}, { topic: 'a', query: 'b' }]) {
    await assert.rejects(searchRepos(run, q), BadRequest, JSON.stringify(q));
  }
  await assert.rejects(searchRepos(run, { topic: 'ok' }, 0), BadRequest);
  await assert.rejects(searchRepos(run, { topic: 'ok' }, 1.5), BadRequest);
  assert.equal(calls.length, 0);
});

test('searchRepos maps gh JSON to RepoHit and drops unsafe repo names', async () => {
  const { run } = fakeRunner(() => JSON.stringify([
    { ...ghHit('a/b', 10), description: null, isArchived: true },
    ghHit('c/d', 3),
    ghHit('-evil/x', 99),
  ]));
  assert.deepEqual(await searchRepos(run, { topic: 'x' }), [
    { repo: 'a/b', description: '', stars: 10, pushedAt: '2026-12-01T00:00:00Z', url: 'https://github.com/a/b', archived: true },
    { repo: 'c/d', description: 'desc of c/d', stars: 3, pushedAt: '2026-12-01T00:00:00Z', url: 'https://github.com/c/d', archived: false },
  ]);
});

test('searchRepos rejects with ScoutError on output that is not a JSON array', async () => {
  const { run } = fakeRunner(() => 'not json');
  await assert.rejects(searchRepos(run, { topic: 'x' }), ScoutError);
});

test('searchMarketplaceRepos keeps repos whose path is .claude-plugin/marketplace.json, deduplicated', async () => {
  const repo = (n: string) => ({ id: 'x', isFork: false, isPrivate: false, nameWithOwner: n, url: `https://github.com/${n}` });
  const { run, calls } = fakeRunner(() => JSON.stringify([
    { path: '.claude-plugin/marketplace.json', repository: repo('a/b') },
    { path: 'marketplace.json', repository: repo('c/d') },
    { path: 'sub/.claude-plugin/marketplace.json', repository: repo('e/f') },
    { path: '.claude-plugin/marketplace.json', repository: repo('a/b') },
    { path: '.claude-plugin/marketplace.json', repository: repo('-bad/x') },
    { path: '.claude-plugin/marketplace.json', repository: repo('g/h') },
  ]));
  assert.deepEqual(await searchMarketplaceRepos(run, 'skills'), ['a/b', 'g/h']);
  assert.deepEqual(calls[0].args,
    ['search', 'code', 'skills', '--filename', 'marketplace.json', '--limit', '100', '--json', 'path,repository']);
  assert.equal(calls[0].o?.timeoutMs, 30_000);
});

test('searchMarketplaceRepos without a query passes only flags, and refuses an unsafe query', async () => {
  const { run, calls } = fakeRunner(() => '[]');
  await searchMarketplaceRepos(run);
  assert.deepEqual(calls[0].args, ['search', 'code', '--filename', 'marketplace.json', '--limit', '100', '--json', 'path,repository']);
  await assert.rejects(searchMarketplaceRepos(run, '--help'), BadRequest);
  assert.equal(calls.length, 1);
});

test('scout records snapshots and fills growth on a call one day later', async () => {
  let stars = 100;
  const { run } = fakeRunner(() => JSON.stringify([ghHit('a/b', stars)]));
  const snaps = store();
  const first = await scout(run, snaps, { topic: 'x' }, '2026-12-01T00:00:00Z');
  assert.equal(first[0].growth, undefined);
  stars = 150;
  const second = await scout(run, snaps, { topic: 'x' }, '2026-12-02T00:00:00Z');
  assert.deepEqual(second[0].growth, { stars: 50, days: 1 });
  assert.equal(second[0].stars, 150);
});

test('classifyRunError names the cause', () => {
  assert.equal(classifyRunError('ENOENT', '', false), 'gh is not installed');
  assert.equal(classifyRunError('ENOENT', '', false, 0, 'git'), 'git is not installed');
  assert.equal(classifyRunError('ENOENT', '', false, 0, 'git', true), 'working directory missing');
  assert.equal(classifyRunError(4, 'To get started with GitHub CLI, please run:  gh auth login\n', false),
    'gh is not logged in (run gh auth login)');
  assert.equal(classifyRunError(1, 'HTTP 403: API rate limit exceeded for user ID 1.', false), 'GitHub rate limit reached');
  assert.equal(classifyRunError(null, '', true, 30_000), 'timed out after 30s');
  assert.equal(classifyRunError(128, '\nwarning: x\nfatal: repository not found\n', false), 'fatal: repository not found');
  assert.equal(classifyRunError(2, 'first line\nsecond line', false), 'first line');
  assert.equal(classifyRunError(3, '', false), 'exited with code 3');
});

test('realRunner returns stdout, and rejects with ScoutError for a missing binary', async () => {
  assert.equal((await realRunner(process.execPath, ['-e', 'process.stdout.write("hi")'])).trim(), 'hi');
  await assert.rejects(realRunner('definitely-not-a-binary-xyz', []), (e: unknown) =>
    e instanceof ScoutError && e.message === 'definitely-not-a-binary-xyz is not installed');
});

test('realRunner kills the child at timeoutMs', async () => {
  const started = Date.now();
  await assert.rejects(realRunner(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeoutMs: 300 }),
    (e: unknown) => e instanceof ScoutError && e.message === 'timed out after 1s');
  assert.ok(Date.now() - started < 10_000);
});

test('realRunner reports the first stderr line on a non-zero exit', async () => {
  await assert.rejects(realRunner(process.execPath, ['-e', 'console.error("boom here"); process.exit(3)']),
    (e: unknown) => e instanceof ScoutError && e.message === 'boom here');
});

const waitFor = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), 'condition not reached');
};

test('startSweep with everyHours 0 starts nothing', async () => {
  const { run, calls } = fakeRunner(() => '[]');
  const stop = startSweep({ run, snapshots: store(), topics: ['a'], everyHours: 0, log: () => {} });
  await new Promise((r) => setTimeout(r, 30));
  stop();
  assert.equal(calls.length, 0);
});

test('startSweep logs a failing topic once and records the good one', async () => {
  const { run, calls } = fakeRunner((c) => c.args[3] === 'bad' ? new ScoutError('GitHub rate limit reached') : JSON.stringify([ghHit('a/b', 7)]));
  const snaps = store();
  const logs: string[] = [];
  const stop = startSweep({ run, snapshots: snaps, topics: ['bad', 'good'], everyHours: 24, log: (s) => logs.push(s) });
  await waitFor(() => calls.length === 2 && fs.existsSync((snaps as unknown as { file: string }).file));
  stop();
  assert.equal(logs.length, 1);
  assert.match(logs[0], /bad.*GitHub rate limit reached/);
  const recorded = JSON.parse(fs.readFileSync((snaps as unknown as { file: string }).file, 'utf8')) as { repo: string; stars: number }[];
  assert.deepEqual(recorded.map((s) => [s.repo, s.stars]), [['a/b', 7]]);
});

test('realRunner reports a missing cwd, not a missing binary', async () => {
  await assert.rejects(realRunner(process.execPath, ['-e', ''], { cwd: path.join(os.tmpdir(), 'no-such-dir-xyz-123') }),
    (e: unknown) => e instanceof ScoutError && e.message === 'working directory missing');
});

test('realRunner disables prompts and LFS downloads in the child environment', async () => {
  const out = await realRunner(process.execPath, ['-e',
    'const e = process.env; process.stdout.write(JSON.stringify([e.GIT_TERMINAL_PROMPT, e.GH_PROMPT_DISABLED, e.GCM_INTERACTIVE, e.GIT_LFS_SKIP_SMUDGE]))']);
  assert.deepEqual(JSON.parse(out), ['0', '1', 'never', '1']);
});

test('a timeout invokes the tree kill with the child pid', async () => {
  const killed: number[] = [];
  const run = makeRunner((pid) => { killed.push(pid); killTree(pid); });
  await assert.rejects(run(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeoutMs: 200 }),
    (e: unknown) => e instanceof ScoutError && e.message === 'timed out after 1s');
  assert.equal(killed.length, 1);
  assert.ok(Number.isInteger(killed[0]) && killed[0] > 0);
});

// On Windows the grandchild is detached: otherwise libuv's job object takes it down with its parent and a
// parent-only kill would pass this test too. On POSIX it stays in the parent's group, which is what is killed.
test('a timeout kills grandchildren too', async () => {
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tree-')), 'marker');
  const grandchild = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 1500)`;
  const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: 'ignore', detached: process.platform === 'win32' }); setTimeout(() => {}, 20000)`;
  await assert.rejects(realRunner(process.execPath, ['-e', parent], { timeoutMs: 400 }), /timed out/);
  await new Promise((r) => setTimeout(r, 2500));
  assert.ok(!fs.existsSync(marker), 'the grandchild outlived the timeout');
});

test('startSweep keeps going when the logger throws', async () => {
  const { run, calls } = fakeRunner(() => new ScoutError('nope'));
  const stop = startSweep({ run, snapshots: store(), topics: ['a', 'b'], everyHours: 1, log: () => { throw new Error('log broke'); } });
  await waitFor(() => calls.length === 2);
  stop();
});
