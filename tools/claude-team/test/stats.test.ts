import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StatsStore, isReask } from '../src/state/stats.ts';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-')), 'stats.json');
const Q = 'Which test framework do we use for plugins?';

test('isReask matches near-identical questions only', () => {
  assert.equal(isReask(Q, 'which test framework do we use for the plugins'), true);
  assert.equal(isReask('Which test framework?', 'Which database?'), false);
  assert.equal(isReask('Which framework?', 'Which framework?'), false);
});

test('turn, ask, capStop and turnsPerTaskStop count per persona and ticket', () => {
  const s = new StatsStore(file());
  s.turn('bartek', 'gil-001');
  s.turn('bartek', 'gil-001');
  s.turn('bartek');
  s.ask('bartek', 'gil-001');
  s.capStop('bartek');
  s.turnsPerTaskStop('bartek');
  assert.deepEqual(s.get('bartek'), { persona: 'bartek', turns: 3, tickets: { 'gil-001': 2 }, asks: { 'gil-001': 1 }, compactions: 0, reasked: 0, capStops: 1, turnsPerTaskStops: 1 });
  assert.equal(s.get('kasia').turns, 0);
  assert.deepEqual(s.all().map((r) => r.persona), ['bartek']);
});

test('a question before any compaction is never counted', () => {
  const s = new StatsStore(file());
  assert.equal(s.noteQuestion('bartek', 'gil-001', Q), false);
  assert.equal(s.noteQuestion('bartek', 'gil-001', Q), false);
  assert.equal(s.get('bartek').reasked, 0);
});

test('after a compaction a near-identical question in the same channel counts once; another channel does not', () => {
  const s = new StatsStore(file());
  s.noteQuestion('bartek', 'gil-001', Q);
  s.noteQuestion('bartek', 'gil-002', Q);
  s.compaction('bartek', 'gil-001');
  assert.equal(s.get('bartek').compactions, 1);
  assert.equal(s.noteQuestion('bartek', 'gil-001', 'which test framework do we use for the plugins'), true);
  assert.equal(s.get('bartek').reasked, 1);
  assert.equal(s.noteQuestion('bartek', 'gil-003', Q), false);
  assert.equal(s.noteQuestion('bartek', 'gil-002', Q), false);
  assert.equal(s.noteQuestion('kasia', 'gil-001', Q), false);
  assert.equal(s.get('bartek').reasked, 1);
});

test('history survives a new store and is capped', () => {
  const f = file();
  const a = new StatsStore(f);
  for (let i = 0; i < 60; i++) a.noteQuestion('bartek', 'c', `aa${i}x bb${i}x cc${i}x`);
  a.compaction('bartek', 'c');
  const b = new StatsStore(f);
  assert.equal(b.noteQuestion('bartek', 'c', 'aa59x bb59x cc59x'), true);
  assert.equal(b.noteQuestion('bartek', 'c', 'aa0x bb0x cc0x'), false);
});
