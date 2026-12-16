import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPersonas, parsePersona } from '../src/personas.ts';

const good = `---
id: x
name: X
role: Dev
model: opus
effort: high
tools: [Read]
uses: [a]
traits:
  plan: none
  selfReview: none
  tests: gates
  asksWhen: blocked
  turnsPerTask: 10
  maxActiveTickets: 5
compact_focus:
  keep: [a]
  drop: [b]
---

## Character

Calm.

## Duties

Works.
`;

test('loads repo personas', () => {
  const ps = loadPersonas('personas');
  assert.deepEqual(ps.map((p) => p.id), ['bartek', 'kasia']);
  assert.equal(ps[0].traits.selfReview, 'full-reviewer');
  assert.ok(ps[0].character.includes('Asks why'));
});

test('parses a valid persona', () => {
  const p = parsePersona(good, 'good.md');
  assert.equal(p.compactFocus.keep[0], 'a');
  assert.equal(p.duties, 'Works.');
});

test('rejects invalid persona with file and field', () => {
  assert.throws(() => parsePersona(good.replace('effort: high', 'effort: extreme'), 'bad.md'), /bad\.md.*effort/);
  assert.throws(() => parsePersona(good.replace('  plan: none\n', ''), 'bad.md'), /bad\.md.*traits\.plan/);
  assert.throws(() => parsePersona(good.replace('## Duties\n\nWorks.\n', ''), 'bad.md'), /bad\.md.*duties/);
  assert.throws(() => parsePersona(good.replace('keep: [a]', 'keep: []'), 'bad.md'), /bad\.md.*compact_focus\.keep/);
});
