import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AieCardStore } from '../src/state/aie-cards.ts';
import { AlreadyDecided, NotFound } from '../src/state/agreements.ts';
import type { MemoryItem, TuningItem } from '../src/types.ts';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aie-')), 'cards.json');
const mem = (id: string): MemoryItem => ({ id, action: 'retire', agreement: 'a1', why: 'w', status: 'applied' });
const tune = (id: string): TuningItem => ({ id, target: 'team', key: 'compactAt', value: 0.7, from: 0.8, why: 'w', status: 'pending' });
const memCard = (persona: string, items = [mem('i1')]) => ({ kind: 'memory' as const, by: 'marta', channel: 'dm-marta', persona, evidence: 'e', items });
const tuneCard = (items = [tune('i1')]) => ({ kind: 'tuning' as const, by: 'marta', channel: 'dm-marta', evidence: 'e', items });

test('propose numbers MC- and TC- separately and forces items pending', () => {
  const s = new AieCardStore(file());
  const a = s.propose(memCard('bartek'));
  const t = s.propose(tuneCard());
  const b = s.propose(memCard('kasia'));
  assert.deepEqual([a.key, t.key, b.key], ['MC-001', 'TC-001', 'MC-002']);
  assert.equal(a.items[0].status, 'pending');
  assert.equal(a.status, 'pending');
  assert.equal('persona' in t, false);
});

test('a pending card of the same kind and persona is superseded; other personas and kinds stay pending', () => {
  const s = new AieCardStore(file());
  const m1 = s.propose(memCard('bartek'));
  const k1 = s.propose(memCard('kasia'));
  const t1 = s.propose(tuneCard());
  const m2 = s.propose(memCard('bartek'));
  const t2 = s.propose(tuneCard());
  assert.equal(s.get(m1.id)?.status, 'superseded');
  assert.equal(s.get(t1.id)?.status, 'superseded');
  assert.deepEqual(s.pending().map((c) => c.id).sort(), [k1.id, m2.id, t2.id].sort());
  assert.equal(s.all().length, 5);
});

test('decideItem: repeat returns unchanged, opposite throws, card decided after the last item', () => {
  const s = new AieCardStore(file());
  const c = s.propose(memCard('bartek', [mem('i1'), mem('i2')]));
  const once = s.decideItem(c.id, 'i1', 'applied');
  assert.equal(once.status, 'pending');
  assert.deepEqual(s.decideItem(c.id, 'i1', 'applied'), once);
  assert.throws(() => s.decideItem(c.id, 'i1', 'skipped'), AlreadyDecided);
  const done = s.decideItem(c.id, 'i2', 'skipped');
  assert.equal(done.status, 'decided');
  assert.equal(s.get(c.id)?.status, 'decided');
  assert.throws(() => s.decideItem(c.id, 'zz', 'applied'), NotFound);
  assert.throws(() => s.decideItem('nope', 'i1', 'applied'), NotFound);
});

test('a single-item card is decided at once and a repeat is a no-op', () => {
  const s = new AieCardStore(file());
  const c = s.propose(tuneCard());
  assert.equal(s.decideItem(c.id, 'i1', 'applied').status, 'decided');
  assert.equal(s.decideItem(c.id, 'i1', 'applied').status, 'decided');
  assert.throws(() => s.decideItem(c.id, 'i1', 'skipped'), AlreadyDecided);
});

test('a superseded card refuses decisions', () => {
  const s = new AieCardStore(file());
  const old = s.propose(tuneCard());
  s.propose(tuneCard());
  assert.throws(() => s.decideItem(old.id, 'i1', 'applied'), AlreadyDecided);
});

test('state survives a new store on the same file', () => {
  const f = file();
  const c = new AieCardStore(f).propose(tuneCard());
  assert.equal(new AieCardStore(f).get(c.id)?.key, 'TC-001');
});

test('propose refuses duplicate item ids and a memory card without a persona', () => {
  const s = new AieCardStore(file());
  assert.throws(() => s.propose(memCard('bartek', [mem('i1'), mem('i1')])), /duplicate/);
  assert.throws(() => s.propose({ ...memCard('bartek'), persona: undefined }), /persona/);
  assert.equal(s.all().length, 0);
});
