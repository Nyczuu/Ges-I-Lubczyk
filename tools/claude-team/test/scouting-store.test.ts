import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScoutingStore } from '../src/state/scouting.ts';
import { AlreadyDecided } from '../src/state/agreements.ts';
import type { SkillSuggestion } from '../src/types.ts';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
const files = (d: string) => ({ sessions: path.join(d, 'sessions.json'), cards: path.join(d, 'cards.json'), skips: path.join(d, 'skips.json'), fetches: path.join(d, 'fetches.json'), reviews: path.join(d, 'reviews.json') });
const store = () => new ScoutingStore(files(dir()));
const open = (s: ScoutingStore) => s.open({ personas: ['bartek'], hr: 'hania', rnd: 'rafal', aie: 'marta', request: 'x', origin: 'developer', includeSkipped: false });
const item = (id: string, uses = id): SkillSuggestion => ({ id, uses, adds: 'a', why: 'w', overlap: 'none', trust: 'installed', install: null, status: 'pending' });

test('open numbers sessions sc-001 and sc-002', () => {
  const s = store();
  const a = open(s);
  const b = open(s);
  assert.deepEqual([a.id, a.key, a.status, a.turnsUsed], ['sc-001', 'SC-001', 'open', 0]);
  assert.deepEqual([b.id, b.key], ['sc-002', 'SC-002']);
  assert.equal(s.get('sc-002')?.key, 'SC-002');
  assert.equal(s.all().length, 2);
  assert.equal(s.countTurn('sc-001').turnsUsed, 1);
});

test('state survives a new store instance on the same directory', () => {
  const d = dir();
  open(new ScoutingStore(files(d)));
  assert.equal(new ScoutingStore(files(d)).get('sc-001')?.id, 'sc-001');
});

test('propose on a closed session throws AlreadyDecided; on an open one it marks the session proposed', () => {
  const s = store();
  const a = open(s);
  const card = s.propose({ session: a.id, persona: 'bartek', items: [item('i1')] });
  assert.equal(card.status, 'pending');
  assert.equal(s.get(a.id)?.status, 'proposed');
  s.setStatus(a.id, 'closed');
  assert.throws(() => s.propose({ session: a.id, persona: 'bartek', items: [item('i1')] }), AlreadyDecided);
  assert.throws(() => s.setStatus(a.id, 'open'), AlreadyDecided);
});

test('a second propose for the same persona supersedes the first; another persona stays pending', () => {
  const s = store();
  const a = open(s);
  const c1 = s.propose({ session: a.id, persona: 'bartek', items: [item('i1')] });
  const k1 = s.propose({ session: a.id, persona: 'kasia', items: [item('i1')] });
  const c2 = s.propose({ session: a.id, persona: 'bartek', items: [item('i2')] });
  assert.equal(s.card(c1.id)?.status, 'superseded');
  assert.equal(s.card(k1.id)?.status, 'pending');
  assert.equal(s.card(c2.id)?.status, 'pending');
  assert.deepEqual(s.pendingCards().map((c) => c.id).sort(), [k1.id, c2.id].sort());
});

test('decideItem is idempotent per status, refuses the opposite and decides the card after the last item', () => {
  const s = store();
  const a = open(s);
  const c = s.propose({ session: a.id, persona: 'bartek', items: [item('i1'), item('i2')] });
  const once = s.decideItem(c.id, 'i1', 'added');
  assert.equal(once.status, 'pending');
  assert.deepEqual(s.decideItem(c.id, 'i1', 'added'), once);
  assert.throws(() => s.decideItem(c.id, 'i1', 'skipped'), AlreadyDecided);
  const done = s.decideItem(c.id, 'i2', 'skipped');
  assert.equal(done.status, 'decided');
  assert.deepEqual(done.items.map((i) => i.status), ['added', 'skipped']);
  assert.throws(() => s.decideItem(c.id, 'i2', 'added'), AlreadyDecided);
  const sup = s.propose({ session: a.id, persona: 'kasia', items: [item('i1')] });
  s.propose({ session: a.id, persona: 'kasia', items: [item('i1')] });
  assert.throws(() => s.decideItem(sup.id, 'i1', 'added'), AlreadyDecided);
});

test('skip is idempotent and skipped lists a persona\'s uses', () => {
  const s = store();
  s.skip('bartek', 'x:y');
  s.skip('bartek', 'x:y');
  s.skip('kasia', 'z');
  assert.deepEqual(s.skipped('bartek'), ['x:y']);
  assert.deepEqual(s.skipped('nobody'), []);
});

test('latestFetch and latestReview return the newest by at', () => {
  const s = store();
  const r = { repo: 'a/b', sha: '1', verdict: 'ok' as const, notes: 'n', by: 'rafal' };
  s.noteReview({ ...r, sha: 'new', at: '2026-12-02T00:00:00Z' });
  s.noteReview({ ...r, sha: 'old', at: '2026-12-01T00:00:00Z' });
  assert.equal(s.latestReview('a/b')?.sha, 'new');
  assert.equal(s.latestReview('x/y'), undefined);
  const f = { repo: 'a/b', path: 'p', risky: [], by: 'rafal' };
  s.noteFetch({ ...f, sha: 'old', at: '2026-12-01T00:00:00Z' });
  s.noteFetch({ ...f, sha: 'new', at: '2026-12-03T00:00:00Z' });
  assert.equal(s.latestFetch('a/b')?.sha, 'new');
});

test('repeating a decision on a single-item card is a no-op; a superseded card refuses', () => {
  const s = store();
  const a = open(s);
  const c = s.propose({ session: a.id, persona: 'bartek', items: [{ ...item('i1'), status: 'added' }] });
  assert.equal(s.card(c.id)?.items[0]!.status, 'pending');
  const done = s.decideItem(c.id, 'i1', 'added');
  assert.equal(done.status, 'decided');
  assert.deepEqual(s.decideItem(c.id, 'i1', 'added'), done);
  assert.throws(() => s.decideItem(c.id, 'i1', 'skipped'), AlreadyDecided);
  const k = s.propose({ session: a.id, persona: 'kasia', items: [item('i1')] });
  s.propose({ session: a.id, persona: 'kasia', items: [item('i1')] });
  assert.throws(() => s.decideItem(k.id, 'i1', 'added'), AlreadyDecided);
});
