import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferPrefix, inImplementation, isActive, nextTicketKey, TicketStore } from '../src/state/tickets.ts';
import { NotFound } from '../src/state/agreements.ts';
import type { Ticket } from '../src/types.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'claude-team-tk-'));
const specs = (names: string[]) => {
  const dir = tmp();
  for (const n of names) fs.mkdirSync(path.join(dir, n));
  fs.writeFileSync(path.join(dir, 'README.md'), 'x');
  return dir;
};
const open = (s: TicketStore, key = 'GIL-006') => s.open({ key, title: 't', openedBy: 'pm', turnCap: 60 });

test('infers prefix from spec folders', () => {
  assert.equal(inferPrefix(specs(['GIL-001-a', 'GIL-005-b'])), 'GIL');
  assert.equal(inferPrefix(tmp()), null);
  assert.equal(inferPrefix(path.join(tmp(), 'missing')), null);
  assert.equal(inferPrefix(specs(['ZZ-001-a', 'AA-002-b'])), 'AA');
});

test('next key is one past the highest folder or ticket', () => {
  const dir = specs(['GIL-001-a', 'GIL-005-b']);
  const t = { key: 'GIL-007' } as Ticket;
  assert.equal(nextTicketKey('GIL', dir, [t]), 'GIL-008');
  assert.equal(nextTicketKey('GIL', tmp(), []), 'GIL-001');
});

test('next key counts names known only to git: origin folders and team branches', () => {
  const dir = specs(['GIL-001-a']);
  // A folder that exists only on origin/<base>.
  assert.equal(nextTicketKey('GIL', dir, [], ['GIL-006-origin-only']), 'GIL-007');
  // A leftover team/<id> branch, mapped back to its key.
  assert.equal(nextTicketKey('GIL', dir, [], ['GIL-009']), 'GIL-010');
  // Other prefixes and unrelated names are ignored.
  assert.equal(nextTicketKey('GIL', dir, [], ['ABC-050-x', 'README.md', 'TEMPLATE-task.md']), 'GIL-002');
});

test('ticket store round-trips and counts turns', () => {
  const file = path.join(tmp(), 'tickets.json');
  const s = new TicketStore(file);
  const t = open(s);
  assert.equal(t.id, 'gil-006');
  assert.deepEqual(t.members, ['pm']);
  assert.equal(t.status, 'open');
  s.countTurn('gil-006');
  assert.equal(s.countTurn('gil-006').turnsUsed, 2);
  assert.equal(new TicketStore(file).get('gil-006')?.turnsUsed, 2);
  assert.equal(new TicketStore(file).list().length, 1);
  assert.throws(() => s.countTurn('nope'), NotFound);
  // Shared by agreements and tickets, so the message names neither.
  assert.throws(() => s.countTurn('nope'), { message: 'not found: nope' });
});

test('addMember is idempotent', () => {
  const s = new TicketStore(path.join(tmp(), 'tickets.json'));
  open(s);
  s.addMember('gil-006', 'dev');
  assert.deepEqual(s.addMember('gil-006', 'dev').members, ['pm', 'dev']);
});

test('extendCap reopens a stopped ticket', () => {
  const s = new TicketStore(path.join(tmp(), 'tickets.json'));
  open(s);
  assert.equal(s.setStatus('gil-006', 'stopped').status, 'stopped');
  const t = s.extendCap('gil-006', 30);
  assert.equal(t.turnCap, 90);
  assert.equal(t.status, 'open');
});

test('open stores worktree fields', () => {
  const s = new TicketStore(path.join(tmp(), 'tickets.json'));
  const t = s.open({ key: 'GIL-006', title: 't', openedBy: 'pm', turnCap: 60, worktree: '/w/gil-006', branch: 'team/gil-006', base: 'develop' });
  assert.equal(t.worktree, '/w/gil-006');
  assert.equal(t.branch, 'team/gil-006');
  assert.equal(t.base, 'develop');
  assert.equal(s.get('gil-006')?.base, 'develop');
});

test('setSpec, setFiles and setPr store their fields; unknown ids throw', () => {
  const s = new TicketStore(path.join(tmp(), 'tickets.json'));
  open(s);
  assert.equal(s.setSpec('gil-006', 'Docs/Specs/x.md').spec, 'Docs/Specs/x.md');
  assert.deepEqual(s.setFiles('gil-006', ['a.ts', 'b.ts']).files, ['a.ts', 'b.ts']);
  assert.deepEqual(s.setFiles('gil-006', ['c.ts']).files, ['c.ts']);
  assert.equal(s.setPr('gil-006', 'https://x/pr/1').pr, 'https://x/pr/1');
  assert.throws(() => s.setSpec('nope', 'x'), NotFound);
  assert.throws(() => s.setFiles('nope', []), NotFound);
  assert.throws(() => s.setPr('nope', 'x'), NotFound);
  assert.throws(() => s.approveGate('nope'), NotFound);
  assert.throws(() => s.hold('nope', 'a'), NotFound);
  assert.throws(() => s.release('nope'), NotFound);
});

test('approveGate reopens a ready ticket with the gate approved', () => {
  const s = new TicketStore(path.join(tmp(), 'tickets.json'));
  open(s);
  s.setStatus('gil-006', 'ready-for-gate');
  const t = s.approveGate('gil-006');
  assert.equal(t.gate, 'approved');
  assert.equal(t.status, 'open');
});

test('extendCap keeps the gate', () => {
  const s = new TicketStore(path.join(tmp(), 'tickets.json'));
  open(s);
  s.approveGate('gil-006');
  s.setStatus('gil-006', 'stopped');
  const t = s.extendCap('gil-006', 30);
  assert.equal(t.gate, 'approved');
  assert.equal(t.status, 'open');
});

test('hold and release', () => {
  const s = new TicketStore(path.join(tmp(), 'tickets.json'));
  open(s);
  const h = s.hold('gil-006', 'gil-007');
  assert.equal(h.status, 'held');
  assert.equal(h.heldBy, 'gil-007');
  const r = s.release('gil-006');
  assert.equal(r.status, 'open');
  assert.equal('heldBy' in r, false);
  assert.equal('heldBy' in (s.get('gil-006') as object), false);
});

test('isActive and inImplementation', () => {
  const base = { id: 'a', key: 'A-1', title: 't', openedBy: 'pm', at: '', members: ['pm'], turnsUsed: 0, turnCap: 60 };
  const cases: Array<[string, Ticket, boolean, boolean]> = [
    ['stopped', { ...base, status: 'stopped', gate: 'approved' }, false, false],
    ['with a PR', { ...base, status: 'open', gate: 'approved', pr: 'https://x/1' }, false, false],
    ['held', { ...base, status: 'held', gate: 'approved' }, true, false],
    ['not approved', { ...base, status: 'open' }, true, false],
    ['approved and open', { ...base, status: 'open', gate: 'approved' }, true, true],
  ];
  for (const [name, t, active, impl] of cases) {
    assert.equal(isActive(t), active, `isActive: ${name}`);
    assert.equal(inImplementation(t), impl, `inImplementation: ${name}`);
  }
});
