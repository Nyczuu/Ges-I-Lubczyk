import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTicketGit, resolveBase, GitError } from '../src/git/ticket-git.ts';
import type { Exec } from '../src/git/ticket-git.ts';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args],
    { cwd, encoding: 'utf8', windowsHide: true }).trim();

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-git-'));
  const remote = path.join(dir, 'remote.git');
  const repo = path.join(dir, 'repo');
  const root = path.join(dir, 'worktrees');
  git(dir, 'init', '--bare', '-b', 'develop', remote);
  git(dir, 'clone', remote, repo);
  git(repo, 'checkout', '-b', 'develop');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  git(repo, 'push', 'origin', 'develop');
  git(repo, 'remote', 'set-head', 'origin', 'develop');
  return { dir, remote, repo, root };
}

function fakeExec(calls: string[][], url = 'https://github.com/o/r/pull/1'): Exec {
  return (cmd, args, cwd) => {
    if (cmd === 'gh') {
      calls.push(args);
      return Promise.resolve({ code: 0, stdout: `Creating...\n${url}\n`, stderr: '' });
    }
    return new Promise((resolve) => {
      execFile(cmd, args, { cwd, windowsHide: true }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      });
    });
  };
}

function setup(over: { pushRemote?: string } = {}) {
  const f = fixture();
  const calls: string[][] = [];
  const tg = createTicketGit({
    repoRoot: f.repo, root: f.root, base: 'develop',
    pushRemote: over.pushRemote ?? f.remote, gh: 'gh', exec: fakeExec(calls),
  });
  return { ...f, calls, tg };
}

test('resolveBase reads origin/HEAD', () => {
  const f = fixture();
  assert.equal(resolveBase(f.repo), 'develop');
  assert.equal(resolveBase(f.repo, 'main'), 'main');
});

test('create makes a worktree on a new branch', () => {
  const s = setup();
  const r = s.tg.create('gil-009');
  assert.ok(fs.existsSync(r.worktree));
  assert.equal(path.resolve(r.worktree), path.resolve(path.join(s.root, 'gil-009')));
  assert.equal(git(r.worktree, 'branch', '--show-current'), 'team/gil-009');
  assert.equal(r.branch, 'team/gil-009');
  assert.equal(r.base, 'develop');
});

test('create fails when the branch exists', () => {
  const s = setup();
  s.tg.create('gil-009');
  fs.rmSync(path.join(s.root, 'gil-009'), { recursive: true, force: true });
  git(s.repo, 'worktree', 'prune');
  assert.throws(() => s.tg.create('gil-009'),
    (e: unknown) => e instanceof GitError && /already exists/.test(e.message));
});

test('create rejects an unsafe ticket id', () => {
  const s = setup();
  assert.throws(() => s.tg.create('../x'), GitError);
  assert.equal(fs.existsSync(s.root), false);
});

test('knownKeys lists origin spec folders and team branches', () => {
  const s = setup();
  fs.mkdirSync(path.join(s.repo, 'Docs', 'Specs', 'GIL-006-origin-only'), { recursive: true });
  fs.writeFileSync(path.join(s.repo, 'Docs', 'Specs', 'GIL-006-origin-only', 'spec.md'), 'x');
  fs.writeFileSync(path.join(s.repo, 'Docs', 'Specs', 'README.md'), 'x');
  git(s.repo, 'add', '.');
  git(s.repo, 'commit', '-m', 'spec');
  git(s.repo, 'push', 'origin', 'develop');
  // The working tree loses the folder; origin/develop still has it.
  git(s.repo, 'reset', '--hard', 'HEAD~1');
  git(s.repo, 'branch', 'team/gil-009');
  git(s.repo, 'branch', 'feature/gil-010');
  assert.deepEqual(s.tg.knownKeys().sort(), ['GIL-006-origin-only', 'GIL-009', 'README.md']);
});

test('knownKeys does not throw without the base ref or the folder', () => {
  const s = setup();
  assert.deepEqual(s.tg.knownKeys(), []);
  git(s.repo, 'branch', 'team/gil-004');
  const noBase = createTicketGit({ repoRoot: s.repo, root: s.root, base: 'no-such-base', pushRemote: s.remote, gh: 'gh' });
  assert.deepEqual(noBase.knownKeys(), ['GIL-004']);
  const noRepo = createTicketGit({ repoRoot: path.join(s.dir, 'missing'), root: s.root, base: 'develop', pushRemote: s.remote, gh: 'gh' });
  assert.deepEqual(noRepo.knownKeys(), []);
});

test('refuses a dirty worktree', async () => {
  const s = setup();
  const r = s.tg.create('gil-009');
  fs.writeFileSync(path.join(r.worktree, 'x.txt'), 'x');
  await assert.rejects(s.tg.openDraftPr({ ...r, title: 't', body: 'b' }),
    (e: unknown) => e instanceof GitError && /uncommitted changes/.test(e.message));
  assert.equal(s.calls.length, 0);
});

test('refuses a branch with no commits', async () => {
  const s = setup();
  const r = s.tg.create('gil-009');
  await assert.rejects(s.tg.openDraftPr({ ...r, title: 't', body: 'b' }),
    (e: unknown) => e instanceof GitError && /no commits ahead of develop/.test(e.message));
});

test('opens a draft PR', async () => {
  const s = setup();
  const r = s.tg.create('gil-009');
  fs.writeFileSync(path.join(r.worktree, 'x.txt'), 'x');
  git(r.worktree, 'add', '.');
  git(r.worktree, 'commit', '-m', 'work');
  const url = await s.tg.openDraftPr({ ...r, title: 'GIL-009 x', body: 'b' });
  assert.equal(url, 'https://github.com/o/r/pull/1');
  assert.match(git(s.remote, 'branch', '--list', 'team/gil-009'), /team\/gil-009/);
  assert.deepEqual(s.calls, [['pr', 'create', '--draft', '--base', 'develop', '--head', 'team/gil-009',
    '--title=GIL-009 x', '--body=b']]);
});

test('a body starting with a dash stays a value', async () => {
  const s = setup();
  const r = s.tg.create('gil-009');
  fs.writeFileSync(path.join(r.worktree, 'x.txt'), 'x');
  git(r.worktree, 'add', '.');
  git(r.worktree, 'commit', '-m', 'work');
  await s.tg.openDraftPr({ ...r, title: '-t', body: '--web' });
  assert.deepEqual(s.calls[0]!.slice(-2), ['--title=-t', '--body=--web']);
});

test('a gh failure after the push says the branch was pushed', async () => {
  const f = fixture();
  const exec: Exec = (cmd, args, cwd) => cmd === 'gh'
    ? Promise.resolve({ code: 1, stdout: '', stderr: 'gh: not logged in\n' })
    : fakeExec([])(cmd, args, cwd);
  const tg = createTicketGit({ repoRoot: f.repo, root: f.root, base: 'develop', pushRemote: f.remote, gh: 'gh', exec });
  const r = tg.create('gil-009');
  fs.writeFileSync(path.join(r.worktree, 'x.txt'), 'x');
  git(r.worktree, 'add', '.');
  git(r.worktree, 'commit', '-m', 'work');
  await assert.rejects(tg.openDraftPr({ ...r, title: 't', body: 'b' }),
    (e: unknown) => e instanceof GitError
      && e.message === `pushed team/gil-009 to ${f.remote}; gh pr create failed: gh: not logged in`);
  assert.match(git(f.remote, 'branch', '--list', 'team/gil-009'), /team\/gil-009/);
});

test('push failure surfaces stderr', async () => {
  const s = setup({ pushRemote: path.join(os.tmpdir(), 'ct-no-such-remote-xyz') });
  const r = s.tg.create('gil-009');
  fs.writeFileSync(path.join(r.worktree, 'x.txt'), 'x');
  git(r.worktree, 'add', '.');
  git(r.worktree, 'commit', '-m', 'work');
  await assert.rejects(s.tg.openDraftPr({ ...r, title: 't', body: 'b' }), GitError);
  assert.equal(s.calls.length, 0);
});
