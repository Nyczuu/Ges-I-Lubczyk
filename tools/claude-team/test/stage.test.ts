import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STAGES, ticketStage } from '../src/team/stage.ts';
import { inImplementation, isActive } from '../src/team/ticket-state.ts';
import * as tickets from '../src/state/tickets.ts';
import type { Message, Ticket } from '../src/types.ts';

const ROLES: Record<string, string> = { pm: 'PM', po: 'PO', tl: 'TechLead', ar: 'Architect', dev: 'Developer', qa: 'QA' };
const roleOf = (id: string) => ROLES[id];
const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  id: 'gil-006', key: 'GIL-006', title: 't', openedBy: 'pm', at: '2026-12-17T10:00:00Z', status: 'open',
  members: ['pm'], turnsUsed: 0, turnCap: 60, ...over,
});
let n = 0;
const handoff = (to: string): Message => ({
  id: `m${++n}`, channel: 'gil-006', author: 'pm', kind: 'team', type: 'handoff', to, text: 'h', at: '2026-12-17T10:00:00Z',
});

test('STAGES are the board columns in order', () => {
  assert.deepEqual([...STAGES], ['spec', 'refine', 'plan', 'build', 'review', 'draft pr']);
});

test('a ticket with a PR is in draft pr', () => {
  assert.equal(ticketStage(ticket({ pr: 'https://x/pr/1', gate: 'approved' }), [], roleOf), 'draft pr');
});

test('approved with a QA handoff is in review', () => {
  assert.equal(ticketStage(ticket({ gate: 'approved', files: ['a.ts'] }), [handoff('qa')], roleOf), 'review');
});

test('approved with declared files is in build', () => {
  assert.equal(ticketStage(ticket({ gate: 'approved', files: ['a.ts'] }), [handoff('dev')], roleOf), 'build');
});

test('approved without files is in plan', () => {
  assert.equal(ticketStage(ticket({ gate: 'approved' }), [], roleOf), 'plan');
});

test('ready for gate is in refine', () => {
  assert.equal(ticketStage(ticket({ status: 'ready-for-gate' }), [], roleOf), 'refine');
});

test('a handoff to the TechLead is in refine', () => {
  assert.equal(ticketStage(ticket(), [handoff('tl')], roleOf), 'refine');
  assert.equal(ticketStage(ticket(), [handoff('ar')], roleOf), 'refine');
});

test('a new ticket with an empty log is in spec', () => {
  assert.equal(ticketStage(ticket(), [], roleOf), 'spec');
});

test('only the newest handoff counts', () => {
  assert.equal(ticketStage(ticket(), [handoff('tl'), handoff('po')], roleOf), 'spec');
});

test('ticket-state predicates are re-exported from the store module', () => {
  assert.equal(tickets.isActive, isActive);
  assert.equal(tickets.inImplementation, inImplementation);
});
