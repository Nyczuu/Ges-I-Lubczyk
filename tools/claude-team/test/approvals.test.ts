import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApprovalStore, TOOL, validWhy } from '../src/state/approvals.ts';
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

test('tool and why validation', () => {
  for (const ok of ['Bash(npm test:*)', 'Read', 'WebFetch']) assert.ok(TOOL.test(ok), ok);
  for (const bad of ['Bash(x)\nRead', 'mcp__team__open_ticket', 'bash(x)', '']) assert.ok(!TOOL.test(bad), bad);
  assert.ok(validWhy('because'));
  assert.ok(!validWhy('a\nb'));
  assert.ok(!validWhy(''));
  assert.ok(!validWhy('x'.repeat(301)));
});
