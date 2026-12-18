import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FeedbackStore } from '../src/state/feedback.ts';
import { AlreadyDecided } from '../src/state/agreements.ts';
import { Conflict } from '../src/team/ticket-router.ts';

const store = () => new FeedbackStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-')), 'feedback.json'));
const base = { situation: 's', behaviour: 'b', impact: 'i' };

test('opening a session numbers it and refuses a second open one for the persona', () => {
  const s = store();
  const a = s.open({ persona: 'bartek', hr: 'hania', feedback: 'too chatty' });
  assert.equal(a.id, 'fb-001');
  assert.equal(a.key, 'FB-001');
  assert.equal(a.status, 'open');
  assert.equal(a.turnsUsed, 0);
  assert.throws(() => s.open({ persona: 'bartek', hr: 'hania', feedback: 'again' }),
    (e: Error) => e instanceof Conflict && /bartek already has an open feedback session \(FB-001\)/.test(e.message));
  const b = s.open({ persona: 'kasia', hr: 'hania', feedback: 'x' });
  assert.equal(b.id, 'fb-002');
  assert.equal(s.openFor('bartek')?.id, 'fb-001');
  s.setStatus('fb-001', 'closed');
  assert.equal(s.openFor('bartek'), undefined);
  assert.equal(s.open({ persona: 'bartek', hr: 'hania', feedback: 'later' }).id, 'fb-003');
  assert.equal(s.list().length, 3);
  assert.equal(s.countTurn('fb-003'), 1);
  assert.equal(s.get('fb-003')?.turnsUsed, 1);
});

test('a new proposal supersedes the pending one and marks the session proposed', () => {
  const s = store();
  const a = s.open({ persona: 'bartek', hr: 'hania', feedback: 'f' });
  const p1 = s.propose({ session: a.id, ...base, duties: 'one' });
  assert.equal(p1.status, 'pending');
  assert.equal(s.get(a.id)?.status, 'proposed');
  const p2 = s.propose({ session: a.id, ...base, duties: 'two' });
  assert.notEqual(p1.id, p2.id);
  assert.equal(s.getProposal(p1.id)?.status, 'superseded');
  assert.equal(s.pendingProposal(s.get(a.id)!)?.id, p2.id);
});

test('deciding a proposal closes the session', () => {
  const s = store();
  const a = s.open({ persona: 'bartek', hr: 'hania', feedback: 'f' });
  const p = s.propose({ session: a.id, ...base });
  assert.equal(s.decideProposal(p.id, 'applied').status, 'applied');
  assert.equal(s.get(a.id)?.status, 'applied');
  assert.throws(() => s.decideProposal(p.id, 'dropped'), AlreadyDecided);
  const b = s.open({ persona: 'bartek', hr: 'hania', feedback: 'g' });
  const q = s.propose({ session: b.id, ...base });
  s.decideProposal(q.id, 'dropped');
  assert.equal(s.get(b.id)?.status, 'dropped');
  assert.equal(s.pendingProposal(s.get(b.id)!), undefined);
});

test('state survives a reload from disk', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-')), 'feedback.json');
  new FeedbackStore(file).open({ persona: 'bartek', hr: 'hania', feedback: 'f' });
  assert.equal(new FeedbackStore(file).list().length, 1);
});

test('a proposal cannot be decided after its session is closed', () => {
  const s = store();
  const a = s.open({ persona: 'bartek', hr: 'hania', feedback: 'f' });
  const p = s.propose({ session: a.id, ...base });
  s.setStatus(a.id, 'closed');
  assert.equal(s.getProposal(p.id)?.status, 'superseded');
  assert.throws(() => s.decideProposal(p.id, 'applied'), AlreadyDecided);
  assert.equal(s.get(a.id)?.status, 'closed');
});

test('propose on an applied, dropped or closed session throws', () => {
  const s = store();
  for (const end of ['applied', 'dropped', 'closed'] as const) {
    const a = s.open({ persona: `p-${end}`, hr: 'hania', feedback: 'f' });
    if (end === 'closed') s.setStatus(a.id, 'closed');
    else s.decideProposal(s.propose({ session: a.id, ...base }).id, end);
    assert.throws(() => s.propose({ session: a.id, ...base }), Conflict);
    assert.equal(s.get(a.id)?.status, end);
  }
});
