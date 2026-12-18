import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { validateEvidence, validateMemoryCard, validateTuningCard } from '../src/aie/cards.ts';
import { loadPersonas } from '../src/personas.ts';
import { BadRequest } from '../src/team/ticket-router.ts';
import type { Agreement, TeamSettings } from '../src/types.ts';

const personas = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
const bartek = personas.find((p) => p.id === 'bartek')!;
const KB = ['Docs/knowledge-base/01-testing.md', 'Docs/knowledge-base/02-style.md'];

const agreement = (id: string, o: Partial<Agreement> = {}): Agreement => ({
  id, persona: 'bartek', rule: `rule ${id}`, why: `why ${id}`, withWhom: 'you', channel: 'dm-bartek', at: '2026-12-01T00:00:00Z', status: 'accepted', ...o,
});
const accepted = [agreement('a1'), agreement('a2'), agreement('a3'), agreement('a4')];
const memCtx = { persona: bartek, accepted, kbFiles: KB };
const SETTINGS: TeamSettings = { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: 3 };
const tunCtx = { settings: SETTINGS, personas };

const refusesMemory = (items: unknown, message: RegExp | string) =>
  assert.throws(() => validateMemoryCard(items, memCtx), (e) => e instanceof BadRequest && (typeof message === 'string' ? e.message === message : message.test(e.message)));
const refusesTuning = (items: unknown, message: RegExp | string) =>
  assert.throws(() => validateTuningCard(items, tunCtx), (e) => e instanceof BadRequest && (typeof message === 'string' ? e.message === message : message.test(e.message)));

test('a valid memory card gets item ids and pending status', () => {
  const items = validateMemoryCard([
    { action: 'merge', agreements: ['a1', 'a2'], rule: 'One rule', why: 'They say the same' },
    { action: 'retire', agreement: 'a3', why: 'No longer true' },
    { action: 'promote', agreement: 'a4', file: KB[0], why: 'A team rule' },
  ], memCtx);
  assert.deepEqual(items, [
    { id: 'i1', action: 'merge', agreements: ['a1', 'a2'], rule: 'One rule', why: 'They say the same', status: 'pending' },
    { id: 'i2', action: 'retire', agreement: 'a3', why: 'No longer true', status: 'pending' },
    { id: 'i3', action: 'promote', agreement: 'a4', file: KB[0], why: 'A team rule', status: 'pending' },
  ]);
});

test('memory card refusals', () => {
  const merge = { action: 'merge', agreements: ['a1', 'a2'], rule: 'r', why: 'w' };
  refusesMemory([], /1 to 10/);
  refusesMemory(Array.from({ length: 11 }, () => ({ action: 'retire', agreement: 'a1', why: 'w' })), /1 to 10/);
  refusesMemory('x', /1 to 10/);
  refusesMemory([{ action: 'forget', agreement: 'a1', why: 'w' }], /action must be merge, retire or promote/);
  // Another persona's agreement and a pending one are not in this persona's accepted list.
  refusesMemory([{ ...merge, agreements: ['a1', 'kasia-1'] }], 'agreement kasia-1 is not an accepted agreement of Bartek');
  refusesMemory([{ ...merge, agreements: ['a1', 'pending-1'] }], 'agreement pending-1 is not an accepted agreement of Bartek');
  refusesMemory([{ ...merge, agreements: ['a1'] }], /2 to 5 distinct/);
  refusesMemory([{ ...merge, agreements: ['a1', 'a1'] }], /2 to 5 distinct/);
  refusesMemory([{ ...merge, agreements: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] }], /2 to 5 distinct/);
  refusesMemory([{ action: 'retire', agreement: 'nope', why: 'w' }], 'agreement nope is not an accepted agreement of Bartek');
  refusesMemory([{ action: 'promote', agreement: 'a1', file: 'Docs/knowledge-base/99-other.md', why: 'w' }], /file must be one of/);
  refusesMemory([{ action: 'promote', agreement: 'a1', file: '../x.md', why: 'w' }], /file must be one of/);
  // The same agreement in two items.
  refusesMemory([merge, { action: 'retire', agreement: 'a2', why: 'w' }], 'agreement a2 appears in two items');
  refusesMemory([{ action: 'retire', agreement: 'a1', why: 'w' }, { action: 'promote', agreement: 'a1', file: KB[0], why: 'w' }], 'agreement a1 appears in two items');
  refusesMemory([{ ...merge, rule: '' }], /rule must be a single line of 1 to 300/);
  refusesMemory([{ ...merge, rule: 'a\nb' }], /rule must be a single line/);
  refusesMemory([{ ...merge, why: 'x'.repeat(301) }], /why must be a single line of 1 to 300/);
  refusesMemory([{ action: 'retire', agreement: 'a1' }], /why must be a single line/);
  // Unknown keys, including a field from another action.
  refusesMemory([{ ...merge, extra: 1 }], 'unknown field extra');
  refusesMemory([{ action: 'retire', agreement: 'a1', why: 'w', file: KB[0] }], 'unknown field file');
});

test('a valid tuning card fills from with the current values', () => {
  const items = validateTuningCard([
    { target: 'team', key: 'compactAt', value: 0.6, why: '4 re-asks after 3 compactions' },
    { target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: 30, why: 'stopped 5 times at the per-turn limit' },
    { target: 'persona', persona: 'bartek', key: 'compactFocus', value: { keep: ['plan step'], drop: ['raw tool output'] }, why: '3 re-asks about the plan' },
  ], tunCtx);
  assert.deepEqual(items, [
    { id: 'i1', target: 'team', key: 'compactAt', value: 0.6, from: 0.7, why: '4 re-asks after 3 compactions', status: 'pending' },
    { id: 'i2', target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: 30, from: bartek.traits.turnsPerTask, why: 'stopped 5 times at the per-turn limit', status: 'pending' },
    { id: 'i3', target: 'persona', persona: 'bartek', key: 'compactFocus', value: { keep: ['plan step'], drop: ['raw tool output'] }, from: bartek.compactFocus, why: '3 re-asks about the plan', status: 'pending' },
  ]);
});

test('tuning card refusals', () => {
  const team = { target: 'team', key: 'ticketTurnCap', value: 80, why: '3 cap stops' };
  refusesTuning([], /1 to 8/);
  refusesTuning(Array.from({ length: 9 }, () => team), /1 to 8/);
  refusesTuning([{ ...team, key: 'compactAt', value: 0.95 }], 'compactAt must be between 0.5 and 0.9');
  refusesTuning([{ ...team, value: 10.5 }], 'ticketTurnCap must be an integer between 10 and 500');
  refusesTuning([{ ...team, key: 'sweepHours', value: 169 }], 'sweepHours must be an integer between 0 and 168');
  refusesTuning([{ ...team, value: '80' }], 'ticketTurnCap must be an integer between 10 and 500');
  refusesTuning([{ target: 'persona', persona: 'bartek', key: 'maxActiveTickets', value: 21, why: '2 stops' }], 'maxActiveTickets must be an integer between 1 and 20');
  refusesTuning([{ target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: 0, why: '2 stops' }], 'turnsPerTask must be an integer between 1 and 500');
  // A no-op.
  refusesTuning([{ ...team, value: 60 }], 'ticketTurnCap is already 60');
  refusesTuning([{ target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: bartek.traits.turnsPerTask, why: '2 stops' }], `turnsPerTask is already ${bartek.traits.turnsPerTask}`);
  refusesTuning([{ target: 'persona', persona: 'bartek', key: 'compactFocus', value: structuredClone(bartek.compactFocus), why: '2 re-asks' }], /^compactFocus is already /);
  // The stat behind it.
  refusesTuning([{ ...team, why: 'feels too low' }], 'cite the stat behind ticketTurnCap');
  refusesTuning([{ ...team, why: '' }], /why must be a single line of 1 to 300/);
  // Unknown keys and fields.
  refusesTuning([{ ...team, key: 'contextWindow' }], 'unknown setting contextWindow');
  // The developer's cost setting is not a tuning knob.
  refusesTuning([{ ...team, key: 'gapTurnsPerDay', value: 5 }], 'unknown setting gapTurnsPerDay');
  refusesTuning([{ target: 'persona', persona: 'bartek', key: 'model', value: 1, why: '2' }], 'unknown setting model');
  refusesTuning([{ ...team, extra: true }], 'unknown field extra');
  refusesTuning([{ ...team, persona: 'bartek' }], 'unknown field persona');
  refusesTuning([{ ...team, target: 'everyone' }], /target must be team or persona/);
  refusesTuning([{ target: 'persona', persona: 'nobody', key: 'turnsPerTask', value: 3, why: '2' }], 'unknown persona nobody');
  // One item per (target, persona, key).
  refusesTuning([team, { ...team, value: 90 }], 'ticketTurnCap appears twice for the team');
  refusesTuning([
    { target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: 3, why: '2' },
    { target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: 4, why: '2' },
  ], 'turnsPerTask appears twice for bartek');
});

test('compactFocus limits: 1 to 10 single-line entries of at most 120 characters, no other keys', () => {
  const focus = (value: unknown) => [{ target: 'persona', persona: 'bartek', key: 'compactFocus', value, why: '3 re-asks' }];
  refusesTuning(focus({ keep: [], drop: ['x'] }), /compactFocus.keep must be 1 to 10/);
  refusesTuning(focus({ keep: ['x'], drop: Array(11).fill('y') }), /compactFocus.drop must be 1 to 10/);
  refusesTuning(focus({ keep: ['x'.repeat(121)], drop: ['y'] }), /compactFocus.keep entries must be single lines of 1 to 120/);
  refusesTuning(focus({ keep: ['a\nb'], drop: ['y'] }), /compactFocus.keep entries must be single lines/);
  refusesTuning(focus({ keep: ['  '], drop: ['y'] }), /compactFocus.keep entries must be single lines/);
  refusesTuning(focus({ keep: [3], drop: ['y'] }), /compactFocus.keep entries must be single lines/);
  refusesTuning(focus({ keep: ['x'], drop: ['y'], also: [] }), 'unknown field compactFocus.also');
  refusesTuning(focus(['x']), /compactFocus must be \{ keep, drop \}/);
  const ok = validateTuningCard(focus({ keep: Array(10).fill('k'.repeat(120)), drop: ['y'] }), tunCtx);
  assert.equal(ok.length, 1);
});

test('evidence is 1 to 600 characters', () => {
  assert.equal(validateEvidence('  4 re-asks in GIL-007  '), '4 re-asks in GIL-007');
  for (const bad of ['', '   ', 'x'.repeat(601), 3, undefined]) {
    assert.throws(() => validateEvidence(bad), (e) => e instanceof BadRequest && /evidence must be 1 to 600/.test(e.message));
  }
});
