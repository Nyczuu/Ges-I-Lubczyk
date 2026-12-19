import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { InterviewStore } from '../src/state/interviews.ts';
import { NotFound } from '../src/state/agreements.ts';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'iv-')), 'interviews.json');
const base = { hr: 'hania', hrChannel: 'dm-hania', role: 'QA', group: 'g1', candidates: [{ draft: 'qa-two', name: 'Zosia' }, { draft: 'qa-three', name: 'Basia' }] };

test('open numbers recruitments iv-001, iv-002 and starts candidates open', () => {
  const s = new InterviewStore(file());
  const a = s.open(base);
  assert.equal(a.id, 'iv-001');
  assert.equal(a.key, 'IV-001');
  assert.equal(a.status, 'open');
  assert.equal(a.role, 'QA');
  assert.deepEqual(a.groups, ['g1']);
  assert.deepEqual(a.candidates[0], { draft: 'qa-two', name: 'Zosia', group: 'g1', status: 'open', turnsUsed: 0 });
  assert.equal(a.candidates.length, 2);
  assert.equal(s.open({ ...base, group: 'g2' }).id, 'iv-002');
});

test('forGroup finds a recruitment by any of its groups', () => {
  const s = new InterviewStore(file());
  const a = s.open(base);
  s.update(a.id, (r) => { r.groups.push('g2'); });
  assert.equal(s.forGroup('g1')?.id, 'iv-001');
  assert.equal(s.forGroup('g2')?.id, 'iv-001');
  assert.equal(s.forGroup('g3'), undefined);
});

test('update persists and returns a copy', () => {
  const f = file();
  const s = new InterviewStore(f);
  const a = s.open(base);
  const changed = s.update(a.id, (r) => { r.candidates[0]!.status = 'rejected'; });
  assert.equal(changed.candidates[0]!.status, 'rejected');
  changed.status = 'closed';
  assert.equal(new InterviewStore(f).get(a.id)!.status, 'open');
  assert.equal(new InterviewStore(f).get(a.id)!.candidates[0]!.status, 'rejected');
  assert.equal(new InterviewStore(f).list().length, 1);
});

test('update of an unknown id throws NotFound', () => {
  assert.throws(() => new InterviewStore(file()).update('iv-009', () => {}), NotFound);
});
