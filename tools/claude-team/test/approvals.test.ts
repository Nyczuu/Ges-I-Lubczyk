import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApprovalStore, validateToolRequest } from '../src/state/approvals.ts';
import { AlreadyDecided, NotFound } from '../src/state/agreements.ts';

const store = () => new ApprovalStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'appr-')), 'approvals.json'));

test('approval store round-trips; granted returns approved tools only', () => {
  const s = store();
  const a = s.request({ persona: 'bartek', channel: 'gil-001', tool: 'Bash(npm test:*)', why: 'run tests' });
  const b = s.request({ persona: 'bartek', channel: 'gil-001', tool: 'Bash(git log:*)', why: 'history' });
  const c = s.request({ persona: 'kasia', channel: 'gil-001', tool: 'Edit', why: 'fix' });
  assert.equal(a.status, 'pending');
  assert.equal(s.pending().length, 3);
  assert.deepEqual(s.granted('bartek', 'gil-001'), []);
  assert.equal(s.decide(a.id, 'approved').status, 'approved');
  s.decide(b.id, 'denied');
  s.decide(c.id, 'approved');
  assert.deepEqual(s.granted('bartek', 'gil-001'), ['Bash(npm test:*)']);
  assert.deepEqual(s.granted('bartek', 'dm-bartek'), []);
  assert.deepEqual(s.pending(), []);
  assert.throws(() => s.decide(a.id, 'denied'), AlreadyDecided);
  assert.throws(() => s.decide('nope', 'approved'), NotFound);
});

test('a persona holding a web tool is granted nothing', () => {
  const rafal = { name: 'Rafał', tools: ['WebSearch', 'WebFetch'] };
  for (const tool of ['Read', 'Grep', 'Bash(npm test:*)', 'Edit(src/**)']) {
    assert.equal(validateToolRequest(tool, { holder: rafal }), 'Rafał reads the web and gets no other tools', tool);
  }
  assert.equal(validateToolRequest('Read', { holder: { name: 'Bartek', tools: ['Read', 'Edit'] } }), null);
});

test('tool validation', () => {
  for (const ok of ['Bash(npm test:*)', 'Read', 'Edit(src/**)']) assert.equal(validateToolRequest(ok), null, ok);
  for (const bad of ['Bash(x)\nRead', 'mcp__team__open_ticket', 'bash(x)', '', 5, `Bash(${'x'.repeat(220)})`, 'Read(\u202Ex)', 'Read(\u00e9)']) {
    assert.ok(validateToolRequest(bad), String(bad));
  }
  assert.equal(validateToolRequest('WebFetch'), 'network tools cannot be granted');
  assert.equal(validateToolRequest('WebSearch(x)'), 'network tools cannot be granted');
  assert.equal(validateToolRequest('Bash'), 'Bash needs a command pattern, e.g. Bash(npm test:*)');
  for (const c of [
    'git:*', '*', ':*', 'git -C x push:*', 'sh -c:*', 'bash -c:*', 'env:*', 'env gh pr create', 'GIT_DIR=. git push',
    'git.exe push', '"git" push', '\\gh pr create', 'command gh x', '/usr/bin/git push', 'gh pr create:*', 'git push:*',
    ' GIT   Push origin', 'curl:*', 'wget x', 'gh:*',
  ]) {
    assert.ok(validateToolRequest(`Bash(${c})`), c);
  }
  for (const bad of [
    'PowerShell', 'PowerShell(gh pr create:*)', 'Monitor', 'Agent', 'Bash(npm test; git push)', 'Bash(npm test && gh pr create)',
    'Bash(npm test | sh)', 'Bash(echo `gh x`)', 'Bash(echo $(gh x))', 'Bash(cat < x)', 'Bash(timeout 5 gh pr create)', 'Bash(time git push)',
    'Bash(sudo gh x)', 'Bash(eval gh x)', 'Bash(git send-pack:*)', 'Bash(git fetch:*)', 'Bash(git config:*)', 'Bash(ssh:*)',
    'Bash(nice git pull)', 'Bash(. ./x)', 'Bash(npm x git clone y)',
  ]) {
    assert.ok(validateToolRequest(bad), bad);
  }
  assert.equal(validateToolRequest('PowerShell'), 'this tool cannot be granted');
  assert.equal(validateToolRequest('Bash(npm test; git push)'), 'shell operators cannot be granted');
  for (const ok of ['Bash(git diff:*)', 'Edit', 'Write', 'Glob', 'Grep', 'NotebookEdit']) assert.equal(validateToolRequest(ok), null, ok);
  for (const ok of ['Bash(npm test:*)', 'Bash(git status:*)', 'Bash(git commit:*)', 'Bash(ghc --version)', 'Read', 'Bash(git log:*)']) {
    assert.equal(validateToolRequest(ok), null, ok);
  }
  assert.equal(validateToolRequest('Bash(git log:*)'), null);
});

test('git grep and generic program launchers cannot be granted (R11)', () => {
  for (const bad of ['Bash(git grep:*)', 'Bash(git grep -Ogh x)', 'Bash(find:*)', 'Bash(awk:*)']) assert.ok(validateToolRequest(bad), bad);
  assert.equal(validateToolRequest('Bash(git grep:*)'), 'this git command cannot be granted');
  assert.equal(validateToolRequest('Bash(find:*)'), 'this command cannot be granted');
});

test('tool validation closes env, git-helper and git-subcommand bypasses (R10)', () => {
  for (const bad of [
    'Bash(GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st GIT_CONFIG_VALUE_0=push git st:*)', 'Bash(FOO=1 npm test)', 'Bash(npm test FOO=1)',
    'Bash(git st:*)', 'Bash(/mingw64/libexec/git-core/git-push:*)', 'Bash(git-send-pack x)', 'Bash(git lfs:*)', 'Bash(git credential fill)',
    'Bash(git archive --remote=x)', 'Bash(git -c x=y status)', 'Bash(openssl s_client)', 'Bash(certutil -urlcache x)', 'Bash(git log !gh)',
    'Bash(GIT_CONFIG_VALUE_0=!gh git st)', 'Bash(git-remote-https x)', 'Bash(git send-email:*)', 'Bash(git Push:*)', 'Bash(sftp x)',
  ]) {
    assert.ok(validateToolRequest(bad), bad);
  }
  assert.equal(validateToolRequest('Bash(FOO=1 npm test)'), 'environment assignments cannot be granted');
  assert.equal(validateToolRequest('Bash(npm test FOO=1)'), 'environment assignments cannot be granted');
  assert.equal(validateToolRequest('Bash(git st:*)'), 'this git command cannot be granted');
  assert.equal(validateToolRequest('Bash(git -c x=y status)'), 'environment assignments cannot be granted');
  assert.equal(validateToolRequest('Bash(git -C x status)'), 'this git command cannot be granted');
  assert.equal(validateToolRequest('Bash(git-send-pack x)'), 'this command cannot be granted');
  for (const ok of ['Bash(npm test:*)', 'Bash(git status:*)', 'Bash(git commit:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(ghc --version)', 'Read']) {
    assert.equal(validateToolRequest(ok), null, ok);
  }
});

test('findPending matches only identical pending requests', () => {
  const s = store();
  const a = s.request({ persona: 'bartek', channel: 'gil-001', tool: 'Read', why: 'w' });
  assert.equal(s.findPending('bartek', 'gil-001', 'Read')?.id, a.id);
  assert.equal(s.findPending('bartek', 'dm-bartek', 'Read'), undefined);
  s.decide(a.id, 'denied');
  assert.equal(s.findPending('bartek', 'gil-001', 'Read'), undefined);
});
