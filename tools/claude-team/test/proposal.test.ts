import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePersona } from '../src/personas.ts';
import { validateProposal } from '../src/feedback/proposal.ts';

const FIXTURE = `---
id: zed
name: Zed
role: Developer
model: sonnet
effort: medium
tools: ["Read"]
uses:
  - unit-implementer
traits:
  plan: per-unit
  selfReview: checklist
  tests: gates
  asksWhen: blocked
  turnsPerTask: 40
  maxActiveTickets: 5
compact_focus:
  keep:
    - decisions
  drop:
    - raw tool output
---

## Character

Short and direct.

## Duties

Writes code.
`;
const p = parsePersona(FIXTURE, 'zed.md');
const sbi = { situation: 'In gil-004 the plan was skipped', behaviour: 'Started coding without a plan', impact: 'Rework on two units' };
const err = (input: unknown) => { const r = validateProposal(p, input); return r.ok ? null : r.error; };

test('a knob change with SBI passes', () => {
  const r = validateProposal(p, { ...sbi, edit: { effort: 'high' } });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.proposal, { ...sbi, edit: { effort: 'high' } });
});

test('an agreement alone passes', () => {
  const r = validateProposal(p, { ...sbi, agreement: { rule: 'Plan before coding', why: 'Rework in gil-004' } });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.proposal.agreement, { rule: 'Plan before coding', why: 'Rework in gil-004' });
});

test('a proposal must change a knob, a section or add an agreement', () => {
  const msg = 'a proposal must change a knob, a section or add an agreement';
  assert.equal(err({}), msg);
  assert.equal(err(sbi), msg);
  assert.equal(err({ ...sbi, edit: { traits: { asksWhen: 'sometimes' } } }), 'traits.asksWhen must be one of blocked, any-ambiguity');
  assert.equal(err({ ...sbi, edit: {} }), 'nothing to change');
  assert.equal(err({ ...sbi, bogus: 1 }), 'unknown field: bogus');
  assert.equal(err({ ...sbi, agreement: { rule: 'x', why: 'y', extra: 1 } }), 'unknown field: agreement.extra');
  assert.equal(err('nope'), 'proposal must be an object');
});

test('SBI fields are required and single-line', () => {
  for (const k of ['situation', 'behaviour', 'impact'] as const) {
    assert.ok(err({ ...sbi, [k]: undefined, agreement: { rule: 'a', why: 'b' } }), `${k} missing`);
    assert.ok(err({ ...sbi, [k]: 'two\nlines', agreement: { rule: 'a', why: 'b' } }), `${k} multiline`);
    assert.ok(err({ ...sbi, [k]: 'x'.repeat(301), agreement: { rule: 'a', why: 'b' } }), `${k} long`);
    assert.ok(err({ ...sbi, [k]: '   ', agreement: { rule: 'a', why: 'b' } }), `${k} blank`);
  }
  assert.ok(err({ ...sbi, agreement: { rule: 'two\nlines', why: 'b' } }));
  assert.ok(err({ ...sbi, agreement: { rule: 'a', why: 'x'.repeat(301) } }));
  assert.ok(err({ ...sbi, agreement: { rule: 'a' } }));
});

test('section text with a heading is refused', () => {
  assert.ok(err({ ...sbi, character: 'Calm.\n# Heading\nmore' }));
  assert.ok(err({ ...sbi, duties: '## Duties\nWrites tests.' }));
  assert.ok(err({ ...sbi, character: '' }));
  assert.ok(err({ ...sbi, character: 'x'.repeat(601) }));
  assert.ok(err({ ...sbi, duties: 'x'.repeat(1501) }));
  const ok = validateProposal(p, { ...sbi, character: 'Calm.', duties: 'Writes tests.' });
  assert.ok(ok.ok);
});

test('an edit to the current value is refused', () => {
  assert.equal(err({ ...sbi, edit: { effort: 'medium' } }), 'the edit changes nothing');
  assert.equal(err({ ...sbi, edit: { model: 'sonnet', traits: { turnsPerTask: 40, plan: 'per-unit' } } }), 'the edit changes nothing');
  assert.ok(validateProposal(p, { ...sbi, edit: { effort: 'medium', traits: { turnsPerTask: 41 } } }).ok);
  assert.ok(err({ ...sbi, character: 'Short and direct.' }));
  assert.ok(err({ ...sbi, duties: '  Writes code.\r\n' }));
});
