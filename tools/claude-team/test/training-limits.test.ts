import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dutiesWithAddition, limitError, TRAINING_LIMITS, trainingUsage } from '../src/training/limits.ts';
import type { Persona } from '../src/types.ts';

function persona(o: Partial<Persona> = {}): Persona {
  return {
    id: 'zed', name: 'Zed', role: 'Developer', model: 'sonnet', effort: 'medium', tools: [], uses: [],
    traits: { plan: 'per-unit', selfReview: 'checklist', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 40, maxActiveTickets: 5 },
    compactFocus: { keep: [], drop: [] }, character: 'Short.', duties: 'Does A.', file: 'zed.md', ...o,
  };
}

test('limits are the spec values', () => {
  assert.deepEqual({ ...TRAINING_LIMITS }, { duties: 1500, uses: 10, toolsAdded: 3, tools: 16 });
});

test('dutiesWithAddition puts the function before the handoff contract', () => {
  assert.equal(dutiesWithAddition('Does A.\n\nHandoff contract: to the PM.', 'Also does B.'),
    'Does A.\n\nAlso does B.\n\nHandoff contract: to the PM.');
  assert.equal(dutiesWithAddition('Does A.', 'Also does B.'), 'Does A.\n\nAlso does B.');
});

test('dutiesWithAddition reads CRLF duties and uses the first handoff paragraph', () => {
  assert.equal(dutiesWithAddition('Does A.\r\n\r\nHandoff contract: one.\r\n\r\nHandoff contract: two.', ' Also B. '),
    'Does A.\n\nAlso B.\n\nHandoff contract: one.\n\nHandoff contract: two.');
});

test('limitError names the first exceeded limit and says recruit instead', () => {
  const p = persona({ uses: Array.from({ length: 10 }, (_, i) => `u${i}`), tools: ['Read'] });
  assert.equal(limitError(p, { duties: 'x', uses: ['new'], tools: [] }), 'uses would be 11 of 10; recruit instead');
  assert.equal(limitError(p, { duties: 'x', uses: ['u1'], tools: [] }), null); // already held, not counted
  assert.match(limitError(p, { duties: 'x', uses: [], tools: ['Grep', 'Glob', 'Edit(a/**)', 'Write(a/**)'] })!, /tools added would be 4 of 3; recruit instead/);
});

test('limitError counts total tools and duties characters', () => {
  const many = persona({ tools: Array.from({ length: 15 }, (_, i) => `T${i}`) });
  assert.equal(limitError(many, { duties: 'x', uses: [], tools: ['A', 'B'] }), 'tools would be 17 of 16; recruit instead');
  assert.equal(limitError(many, { duties: 'x', uses: [], tools: ['A', 'T1'] }), null);
  assert.equal(limitError(persona(), { duties: 'x'.repeat(1534), uses: [], tools: [] }), 'duties would be 1534 of 1500 characters; recruit instead');
  assert.equal(limitError(persona(), { duties: 'x'.repeat(1500), uses: [], tools: [] }), null);
});

test('trainingUsage counts after the change without double counting', () => {
  const p = persona({ uses: ['a', 'b'], tools: ['Read', 'Grep'] });
  assert.deepEqual(trainingUsage(p, { duties: 'Does A.\n\nAlso B.', uses: ['b', 'c'], tools: ['Grep', 'Glob'] }),
    { duties: 16, uses: 3, tools: 3, toolsAdded: 1 });
});
