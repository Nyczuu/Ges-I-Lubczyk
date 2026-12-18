import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closesQuestion, isCapCard, isOpenQuestionToYou, isQuestionToYou } from '../src/team/questions.ts';
import type { Message } from '../src/types.ts';

const m = (id: string, o: Partial<Message> = {}): Message =>
  ({ id, channel: 'gil-001', author: 'ola', kind: 'team', text: id, at: '', ...o });
const q = m('q', { type: 'question', to: 'you', blocking: true });
const cap = m('cap', { author: 'system', type: 'question', to: 'you', blocking: true });

test('recognises questions to you and the cap card', () => {
  assert.equal(isQuestionToYou(q), true);
  assert.equal(isQuestionToYou(m('x', { type: 'question', to: 'tomek' })), false);
  assert.equal(isCapCard(cap), true);
  assert.equal(isCapCard(q), false);
});

test('a question to you closes on your reply or an answer only', () => {
  assert.equal(isOpenQuestionToYou(q, [q]), true);
  assert.equal(isOpenQuestionToYou(q, [q, m('r', { author: 'you', kind: 'text', replyTo: 'q' })]), false);
  assert.equal(isOpenQuestionToYou(q, [q, m('r', { author: 'tomek', type: 'answer', replyTo: 'q' })]), false);
  // A persona's follow-up question or a system line pointing at it leaves it open.
  assert.equal(isOpenQuestionToYou(q, [q, m('r', { author: 'tomek', type: 'question', to: 'ola', replyTo: 'q' })]), true);
  assert.equal(isOpenQuestionToYou(q, [q, m('r', { author: 'system', kind: 'status', replyTo: 'q' })]), true);
  // A reply to another message does not count.
  assert.equal(isOpenQuestionToYou(q, [q, m('r', { author: 'you', kind: 'text', replyTo: 'other' })]), true);
});

test('the cap card also closes on a system line that replies to it', () => {
  assert.equal(isOpenQuestionToYou(cap, [cap]), true);
  const line = m('s', { author: 'system', kind: 'status', replyTo: 'cap' });
  assert.equal(closesQuestion(line, cap), true);
  assert.equal(isOpenQuestionToYou(cap, [cap, line]), false);
});

test('a message that is not a question to you is never open', () => {
  assert.equal(isOpenQuestionToYou(m('h', { type: 'handoff', to: 'tomek' }), []), false);
});

test('isCapCard ignores gate and overlap cards', () => {
  assert.equal(isCapCard(m('g', { author: 'system', type: 'question', to: 'you', card: 'gate' })), false);
  assert.equal(isCapCard(m('o', { author: 'system', type: 'question', to: 'you', card: 'overlap' })), false);
  assert.equal(isCapCard(m('c', { author: 'system', type: 'question', to: 'you', card: 'cap' })), true);
  assert.equal(isCapCard(m('n', { author: 'system', type: 'question', to: 'you' })), true);
});

test('a system line closes any system card, but not a persona\'s question', () => {
  const gate = m('gate', { author: 'system', type: 'question', to: 'you', card: 'gate' });
  const line = m('s', { author: 'system', kind: 'status', replyTo: 'gate' });
  assert.equal(closesQuestion(line, gate), true);
  assert.equal(isOpenQuestionToYou(gate, [gate, line]), false);
  const own = m('q2', { type: 'question', to: 'you' });
  assert.equal(closesQuestion(m('s2', { author: 'system', kind: 'status', replyTo: 'q2' }), own), false);
});
