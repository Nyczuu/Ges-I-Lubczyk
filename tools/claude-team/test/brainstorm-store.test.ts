import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrainstormStore } from '../src/state/brainstorm.ts';
import { AlreadyDecided } from '../src/state/agreements.ts';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bs-'));
const files = (d: string) => ({ sessions: path.join(d, 'sessions.json'), cards: path.join(d, 'cards.json') });
const store = () => new BrainstormStore(files(dir()));
const open = (s: BrainstormStore) => s.open({
  topic: 'How should HR see its work?', origin: 'developer', outcome: { kind: 'ticket' }, lead: 'ola', techLead: 'tomek', suggested: [],
});

test('open numbers sessions bs-001 and bs-002 with the lead and the TechLead as members', () => {
  const s = store();
  const a = open(s);
  const b = open(s);
  assert.deepEqual([a.id, a.key, a.phase, a.turnsUsed, a.turnCap, a.members], ['bs-001', 'BS-001', 'lineup', 0, 6, ['ola', 'tomek']]);
  assert.deepEqual(a.ideas, {});
  assert.deepEqual([b.id, b.key], ['bs-002', 'BS-002']);
  assert.equal(s.all().length, 2);
});

test('setMembers sets the cap to six turns per member and keeps the turns used', () => {
  const s = store();
  const a = open(s);
  s.countTurn(a.id);
  const after = s.setMembers(a.id, ['ola', 'tomek', 'kasia', 'ada']);
  assert.deepEqual([after.turnCap, after.turnsUsed, after.members.length], [24, 1, 4]);
});

test('setIdeas and setPhase are stored', () => {
  const s = store();
  const a = open(s);
  s.setIdeas(a.id, 'ola', [{ title: 'Inbox', text: 'One inbox per team.' }]);
  s.setIdeas(a.id, 'tomek', 'passed');
  s.setPhase(a.id, 'closed', 'No outcome: test');
  const got = s.get(a.id)!;
  assert.deepEqual(got.ideas, { ola: [{ title: 'Inbox', text: 'One inbox per team.' }], tomek: 'passed' });
  assert.deepEqual([got.phase, got.closedReason], ['closed', 'No outcome: test']);
});

test('a second outcome card of a session supersedes the first and returns it', () => {
  const s = store();
  const a = open(s);
  const first = s.addCard({ kind: 'outcome', channel: a.id, session: a.id, summary: 'one' });
  assert.deepEqual(first.superseded, []);
  const second = s.addCard({ kind: 'outcome', channel: a.id, session: a.id, summary: 'two' });
  assert.deepEqual(second.superseded.map((c) => c.id), [first.card.id]);
  assert.equal(s.card(first.card.id)?.status, 'superseded');
  // A pending line-up card of the same session is another kind: untouched.
  const lineup = s.addCard({ kind: 'lineup', channel: a.id, session: a.id, members: ['ola', 'tomek'], why: 'core' });
  s.addCard({ kind: 'outcome', channel: a.id, session: a.id, summary: 'three' });
  assert.equal(s.card(lineup.card.id)?.status, 'pending');
});

test('a second proposal in the same channel supersedes the first; another channel does not', () => {
  const s = store();
  const p1 = s.addCard({ kind: 'proposal', channel: 'gil-012', by: 'bartek', topic: 't1', why: 'w' });
  const p2 = s.addCard({ kind: 'proposal', channel: 'dm-kasia', by: 'kasia', topic: 't2', why: 'w' });
  const p3 = s.addCard({ kind: 'proposal', channel: 'gil-012', by: 'bartek', topic: 't3', why: 'w' });
  assert.deepEqual(p3.superseded.map((c) => c.id), [p1.card.id]);
  assert.equal(s.card(p2.card.id)?.status, 'pending');
  assert.deepEqual(s.pendingCards().map((c) => c.topic), ['t2', 't3']);
});

test('bindSession, supersedePending and decide', () => {
  const s = store();
  const a = open(s);
  const p = s.addCard({ kind: 'proposal', channel: 'gil-012', by: 'bartek', topic: 't', why: 'w' }).card;
  s.decide(p.id, 'started');
  s.bindSession(p.id, a.id);
  assert.equal(s.card(p.id)?.session, a.id);
  assert.throws(() => s.decide(p.id, 'declined'), AlreadyDecided);

  const o = s.addCard({ kind: 'outcome', channel: a.id, session: a.id, summary: 's' }).card;
  assert.deepEqual(s.supersedePending(a.id).map((c) => c.id), [o.id]);
  assert.equal(s.card(o.id)?.status, 'superseded');

  const o2 = s.addCard({ kind: 'outcome', channel: a.id, session: a.id, summary: 's2' }).card;
  const decided = s.decide(o2.id, 'accepted', 1);
  assert.deepEqual([decided.status, decided.chosen], ['accepted', 1]);
});

test('a fresh store over the same files reads everything back', () => {
  const d = dir();
  const s = new BrainstormStore(files(d));
  const a = open(s);
  s.setIdeas(a.id, 'ola', 'passed');
  s.addCard({ kind: 'lineup', channel: a.id, session: a.id, members: ['ola', 'tomek'], why: 'core' });
  const again = new BrainstormStore(files(d));
  assert.deepEqual(again.get(a.id)?.ideas, { ola: 'passed' });
  assert.equal(again.allCards().length, 1);
});
