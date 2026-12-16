import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce, type PersonaView, type UiState } from '../ui/src/state.ts';
import type { Agreement, Message } from '../src/types.ts';

const persona = (id: string, name: string): PersonaView => ({
  id, name, role: 'developer', model: 'opus', effort: 'high', tools: [], uses: [],
  traits: { plan: 'per-unit', selfReview: 'full-reviewer', tests: 'edge-cases', asksWhen: 'blocked', turnsPerTask: 40, maxActiveTickets: 5 },
  compactFocus: { keep: [], drop: [] }, character: 'calm', duties: 'build', channel: `dm-${id}`,
});

const msg = (id: string, channel: string, author = 'bartek'): Message => ({
  id, channel, author, kind: 'text', text: `text ${id}`, at: '2026-12-16T10:00:00.000Z',
});

const agreement = (id: string, status: Agreement['status']): Agreement => ({
  id, persona: 'bartek', rule: 'Keep units small.', why: 'reviews stay fast', withWhom: 'you',
  channel: 'dm-bartek', at: '2026-12-16T10:00:00.000Z', status,
});

function loaded(): UiState {
  return reduce(initialState(), {
    type: 'loaded',
    personas: [persona('bartek', 'Bartek'), persona('kasia', 'Kasia')],
    messages: { 'dm-bartek': [], 'dm-kasia': [] },
    pending: [],
    accepted: [],
  });
}

test('message event appends and marks unread when not open', () => {
  let s = reduce(loaded(), { type: 'open', channel: 'dm-bartek' });
  s = reduce(s, { type: 'message', message: msg('1', 'dm-kasia', 'kasia') });
  s = reduce(s, { type: 'message', message: msg('2', 'dm-bartek') });

  assert.deepEqual(s.messages['dm-kasia'].map((m) => m.id), ['1']);
  assert.deepEqual(s.messages['dm-bartek'].map((m) => m.id), ['2']);
  assert.equal(s.unread['dm-kasia'], true);
  assert.notEqual(s.unread['dm-bartek'], true);

  // The same message delivered twice (fetch + WS) is kept once.
  s = reduce(s, { type: 'message', message: msg('2', 'dm-bartek') });
  assert.equal(s.messages['dm-bartek'].length, 1);

  // Opening the channel clears its unread mark.
  s = reduce(s, { type: 'open', channel: 'dm-kasia' });
  assert.notEqual(s.unread['dm-kasia'], true);
});

test('status working then idle clears activity', () => {
  let s = reduce(loaded(), { type: 'status', persona: 'bartek', channel: 'dm-bartek', status: 'working' });
  s = reduce(s, { type: 'activity', persona: 'bartek', channel: 'dm-bartek', text: 'Read src/router.ts' });
  assert.deepEqual(s.status.bartek, { status: 'working', channel: 'dm-bartek' });
  assert.equal(s.activity['dm-bartek'], 'Read src/router.ts');

  s = reduce(s, { type: 'status', persona: 'bartek', channel: 'dm-bartek', status: 'idle' });
  assert.deepEqual(s.status.bartek, { status: 'idle', channel: 'dm-bartek' });
  assert.equal(s.activity['dm-bartek'], undefined);
});

test('agreement event moves card out of pending once decided', () => {
  let s = reduce(loaded(), { type: 'agreement', agreement: agreement('a1', 'pending') });
  assert.deepEqual(s.pending.map((a) => a.id), ['a1']);
  assert.equal(s.agreements.a1.status, 'pending');

  // A repeated pending event does not duplicate the card.
  s = reduce(s, { type: 'agreement', agreement: agreement('a1', 'pending') });
  assert.equal(s.pending.length, 1);

  s = reduce(s, { type: 'agreement', agreement: agreement('a1', 'accepted') });
  assert.deepEqual(s.pending, []);
  assert.equal(s.agreements.a1.status, 'accepted');
});

test('pending refetch replaces the pending list', () => {
  let s = reduce(loaded(), { type: 'agreement', agreement: agreement('a1', 'pending') });
  s = reduce(s, { type: 'pending', pending: [agreement('a2', 'pending')] });
  assert.deepEqual(s.pending.map((a) => a.id), ['a2']);
});

test('a reload keeps messages that arrived during the fetch', () => {
  let s = reduce(loaded(), { type: 'message', message: msg('late', 'dm-bartek') });
  s = reduce(s, {
    type: 'loaded',
    personas: s.personas,
    messages: { 'dm-bartek': [msg('early', 'dm-bartek')], 'dm-kasia': [] },
    pending: [],
    accepted: [],
  });
  assert.deepEqual(s.messages['dm-bartek'].map((m) => m.id), ['early', 'late']);
});
