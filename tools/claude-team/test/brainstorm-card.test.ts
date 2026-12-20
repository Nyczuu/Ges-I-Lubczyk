import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateIdeas, validateLineup, validateOutcome } from '../src/brainstorm/card.ts';
import { BadRequest } from '../src/team/ticket-router.ts';

const members = ['ola', 'tomek', 'kasia'];
const option = (title: string, supporters = ['ola']) => ({ title, description: `${title} in full`, pros: 'fast', cons: 'narrow', supporters });
const valid = () => ({
  summary: 'How HR and AI see their work.', options: [option('Inbox'), option('Board', ['tomek', 'kasia'])],
  recommended: 1, why: 'reuses the board', consensus: true,
});

test('validateOutcome round-trips a valid card with why stored as recommendWhy', () => {
  const v = validateOutcome(valid(), members);
  assert.equal(v.recommendWhy, 'reuses the board');
  assert.equal(v.recommended, 1);
  assert.deepEqual(v.options?.map((o) => o.title), ['Inbox', 'Board']);
  assert.equal(v.consensus, true);
  assert.equal(v.dissent, undefined);
});

test('validateOutcome needs 2 to 4 options', () => {
  assert.throws(() => validateOutcome({ ...valid(), options: [option('A')], recommended: 0 }, members), BadRequest);
  assert.throws(() => validateOutcome({ ...valid(), options: ['A', 'B', 'C', 'D', 'E'].map((t) => option(t)) }, members), BadRequest);
});

test('validateOutcome refuses a supporter who is not a member', () => {
  assert.throws(() => validateOutcome({ ...valid(), options: [option('A'), option('B', ['bartek'])] }, members), /bartek is not a member/);
});

test('validateOutcome ties dissent to consensus', () => {
  assert.throws(() => validateOutcome({ ...valid(), consensus: false }, members), BadRequest);
  assert.throws(() => validateOutcome({ ...valid(), consensus: true, dissent: 'Kasia disagrees' }, members), BadRequest);
  assert.equal(validateOutcome({ ...valid(), consensus: false, dissent: 'Kasia disagrees' }, members).dissent, 'Kasia disagrees');
});

test('validateOutcome refuses an out-of-range recommendation and unknown keys', () => {
  assert.throws(() => validateOutcome({ ...valid(), recommended: 2 }, members), /recommended must be an option index/);
  assert.throws(() => validateOutcome({ ...valid(), extra: 1 }, members), /unknown field extra/);
});

test('validateLineup adds the lead and the TechLead and allows four others', () => {
  const known = (id: string) => ['ola', 'tomek', 'ada', 'bartek', 'kasia', 'marta', 'rafal'].includes(id);
  const o = { lead: 'ola', techLead: 'tomek', known };
  assert.deepEqual(validateLineup({ members: ['kasia', 'ola'], why: 'QA view' }, o), { members: ['ola', 'tomek', 'kasia'], why: 'QA view' });
  assert.throws(() => validateLineup({ members: ['ada', 'bartek', 'kasia', 'marta', 'rafal'], why: 'all' }, o), /at most 4 members besides the lead and the TechLead/);
  assert.throws(() => validateLineup({ members: ['zenon'], why: 'w' }, o), /unknown persona zenon/);
});

test('validateIdeas takes 0 to 5 ideas', () => {
  assert.deepEqual(validateIdeas({ ideas: [] }), []);
  assert.deepEqual(validateIdeas({ ideas: [{ title: 'Inbox', text: 'One per team.' }] }), [{ title: 'Inbox', text: 'One per team.' }]);
  const six = Array.from({ length: 6 }, (_, i) => ({ title: `I${i}`, text: 't' }));
  assert.throws(() => validateIdeas({ ideas: six }), BadRequest);
  assert.throws(() => validateIdeas({ ideas: [{ title: 'x'.repeat(81), text: 't' }] }), BadRequest);
});
