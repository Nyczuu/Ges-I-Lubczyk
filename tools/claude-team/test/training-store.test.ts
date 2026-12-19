import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TrainingStore } from '../src/state/training.ts';
import { AlreadyDecided } from '../src/state/agreements.ts';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tr-'));
const files = (d: string) => ({ sessions: path.join(d, 'sessions.json'), cards: path.join(d, 'cards.json') });
const store = () => new TrainingStore(files(dir()));
const open = (s: TrainingStore) => s.open({ persona: 'bartek', request: 'learn reviews', origin: 'developer', hr: 'hania', rnd: 'rafal', aie: 'marta', lead: 'tomek' });
const card = (session: string) => ({ session, persona: 'bartek', kind: 'training' as const, duties: 'Also reviews.', extension: 'still a developer' });
const at = '2026-12-19T00:00:00.000Z';

test('open numbers sessions tr-001 and tr-002', () => {
  const s = store();
  const a = open(s);
  const b = open(s);
  assert.deepEqual([a.id, a.key, a.status, a.turnsUsed, a.toolReviews], ['tr-001', 'TR-001', 'open', 0, []]);
  assert.equal(a.fit, undefined);
  assert.deepEqual([b.id, b.key], ['tr-002', 'TR-002']);
  assert.equal(s.all().length, 2);
  assert.equal(s.countTurn('tr-001').turnsUsed, 1);
  assert.equal(s.setStatus('tr-002', 'closed').status, 'closed');
});

test('setFit replaces the earlier verdict', () => {
  const s = store();
  const a = open(s);
  s.setFit(a.id, { verdict: 'outside', reason: 'no', by: 'tomek', at });
  s.setFit(a.id, { verdict: 'fits', reason: 'yes', by: 'tomek', at });
  assert.equal(s.get(a.id)?.fit?.verdict, 'fits');
});

test('addToolReview replaces by exact tool string only', () => {
  const s = store();
  const a = open(s);
  s.addToolReview(a.id, { tool: 'Bash(git diff:*)', verdict: 'reject', notes: 'n1', by: 'marta', at });
  s.addToolReview(a.id, { tool: 'Bash(git log:*)', verdict: 'ok', notes: 'n2', by: 'marta', at });
  s.addToolReview(a.id, { tool: 'Bash(git diff:*)', verdict: 'ok', notes: 'n3', by: 'marta', at });
  assert.deepEqual(s.get(a.id)!.toolReviews.map((r) => [r.tool, r.verdict, r.notes]), [['Bash(git log:*)', 'ok', 'n2'], ['Bash(git diff:*)', 'ok', 'n3']]);
});

test('propose twice leaves the first superseded and marks the session proposed', () => {
  const s = store();
  const a = open(s);
  const first = s.propose(card(a.id));
  const second = s.propose(card(a.id));
  assert.equal(s.card(first.id)?.status, 'superseded');
  assert.equal(second.status, 'pending');
  assert.equal(s.get(a.id)?.status, 'proposed');
  assert.deepEqual(s.pendingCards().map((c) => c.id), [second.id]);
  assert.equal(s.allCards().length, 2);
});

test('decide on a decided card throws AlreadyDecided', () => {
  const s = store();
  const a = open(s);
  const c = s.propose(card(a.id));
  assert.equal(s.decide(c.id, 'applied').status, 'applied');
  assert.throws(() => s.decide(c.id, 'dropped'), AlreadyDecided);
});

test('propose on a closed session throws AlreadyDecided', () => {
  const s = store();
  const a = open(s);
  s.setStatus(a.id, 'closed');
  assert.throws(() => s.propose(card(a.id)), AlreadyDecided);
});

test('a fresh store over the same files reads everything back', () => {
  const d = dir();
  const s = new TrainingStore(files(d));
  const a = open(s);
  s.setFit(a.id, { verdict: 'sharpen', specialty: 'backend and reviews', reason: 'r', by: 'tomek', at });
  s.addToolReview(a.id, { tool: 'Grep', verdict: 'ok', notes: 'fine', by: 'marta', at });
  const c = s.propose(card(a.id));
  const again = new TrainingStore(files(d));
  assert.equal(again.get(a.id)?.fit?.specialty, 'backend and reviews');
  assert.equal(again.get(a.id)?.toolReviews.length, 1);
  assert.equal(again.card(c.id)?.duties, 'Also reviews.');
});
