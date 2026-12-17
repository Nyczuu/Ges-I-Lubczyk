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

test('findPending matches only identical pending requests', () => {
  const s = store();
  const a = s.request({ persona: 'bartek', channel: 'gil-001', tool: 'Read', why: 'w' });
  assert.equal(s.findPending('bartek', 'gil-001', 'Read')?.id, a.id);
  assert.equal(s.findPending('bartek', 'dm-bartek', 'Read'), undefined);
  s.decide(a.id, 'denied');
  assert.equal(s.findPending('bartek', 'gil-001', 'Read'), undefined);
});
