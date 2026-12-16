import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferPrefix, nextTicketKey, TicketStore } from '../src/state/tickets.ts';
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
