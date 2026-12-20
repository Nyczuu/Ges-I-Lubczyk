import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { nextOpenTab, recruitmentFor, tabMessages, aieItemOutcome, boardPeople, aieWhyLabel, canPromote, pendingGaps, refetchesGaps, waitingPersonas, promoteLine, asksPerTicket, profileAgreements, avgTurnsPerTicket, boardCards, cardOutcome, mergedRules, pendingAie, personaStatRows, tuningRow, itemOutcome, feedbackSessions, feedMode, formatCost, formatDuration, formatTokens, initialState, isCapCard, mirrorTicket, pendingApprovals, pendingCards, pendingOffers, pendingProposals, proposalOutcome, proposalRows, personaStats, reduce, scoutingSessions, visibleMessages, waitsOnYou, type PersonaView, type UiState } from '../ui/src/state.ts';
import type { Recruitment, AieCard, Agreement, Approval, GapCard, GapRecord, PersonaStatsRecord, TeamSettings, ChangeProposal, FeedbackSession, Message, OfferGroup, ScoutingSession, SuggestionCard, Ticket } from '../src/types.ts';
import type { OrgView } from '../src/team/gap-desk.ts';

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
    tickets: [],
    questions: [],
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
    tickets: [],
    questions: [],
  });
  assert.deepEqual(s.messages['dm-bartek'].map((m) => m.id), ['early', 'late']);
});

const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  id: 'gil-006', key: 'GIL-006', title: 'Allergen badges', openedBy: 'ola', at: '2026-12-16T10:00:00.000Z',
  status: 'open', members: ['ola', 'bartek'], turnsUsed: 3, turnCap: 60, ...over,
});

const question = (id: string, over: Partial<Message> = {}): Message => ({
  id, channel: 'gil-006', author: 'bartek', kind: 'team', type: 'question', to: 'you', blocking: true,
  text: 'Keep the preview endpoint?', options: ['keep it', 'remove'], at: '2026-12-16T11:00:00.000Z', ...over,
});

test('ticket event upserts ticket', () => {
  let s = reduce(loaded(), { type: 'ticket', ticket: ticket() });
  assert.equal(s.tickets['gil-006'].turnsUsed, 3);

  s = reduce(s, { type: 'ticket', ticket: ticket({ turnsUsed: 4, status: 'stopped' }) });
  assert.deepEqual(Object.keys(s.tickets), ['gil-006']);
  assert.equal(s.tickets['gil-006'].turnsUsed, 4);
  assert.equal(s.tickets['gil-006'].status, 'stopped');

  // A reload replaces the tickets with the fetched list.
  s = reduce(s, { type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [ticket({ turnsUsed: 9 })], questions: [] });
  assert.equal(s.tickets['gil-006'].turnsUsed, 9);
});

test('question to you appears in questions until answered', () => {
  let s = reduce(loaded(), { type: 'ticket', ticket: ticket() });
  s = reduce(s, { type: 'message', message: question('q1') });
  // A question between personas is not one for the developer.
  s = reduce(s, { type: 'message', message: question('q2', { to: 'ola' }) });
  assert.deepEqual(s.questions.map((q) => q.id), ['q1']);
  assert.equal(waitsOnYou(s, 'gil-006'), true);

  // The same question delivered twice is listed once.
  s = reduce(s, { type: 'message', message: question('q1') });
  assert.equal(s.questions.length, 1);

  // A developer message that replies to it closes it.
  s = reduce(s, { type: 'message', message: { ...msg('r1', 'gil-006', 'you'), replyTo: 'q1', to: 'bartek' } });
  assert.deepEqual(s.questions, []);
  assert.equal(waitsOnYou(s, 'gil-006'), false);
});

test('a ticket waits on you only while a cap card or a question is open, not merely because it is stopped', () => {
  let s = reduce(loaded(), { type: 'ticket', ticket: ticket({ status: 'stopped' }) });
  assert.deepEqual(s.questions, []);
  assert.equal(waitsOnYou(s, 'gil-006'), false);
  s = reduce(s, { type: 'message', message: question('cap', { author: 'system', options: ['continue', 'stop'] }) });
  assert.equal(waitsOnYou(s, 'gil-006'), true);
  s = reduce(s, { type: 'message', message: { ...msg('st', 'gil-006', 'system'), kind: 'status', replyTo: 'cap' } });
  assert.equal(waitsOnYou(s, 'gil-006'), false);
});

test('loaded questions drop the ones already answered in the fetched log', () => {
  let s = reduce(loaded(), { type: 'message', message: question('q3') });
  s = reduce(s, {
    type: 'loaded', personas: s.personas, pending: [], accepted: [], tickets: [ticket()],
    messages: { 'gil-006': [question('q1'), question('q3'), { ...msg('r3', 'gil-006', 'you'), replyTo: 'q3' }] },
    questions: [question('q1')],
  });
  assert.deepEqual(s.questions.map((q) => q.id), ['q1']);
});

test('only your reply, an answer, or a system line on the cap card closes a question (same rule as the server)', () => {
  let s = reduce(loaded(), { type: 'ticket', ticket: ticket() });
  s = reduce(s, { type: 'message', message: question('q1') });
  // A system line or a persona's follow-up pointing at a persona's question leaves it open.
  s = reduce(s, { type: 'message', message: { ...msg('s1', 'gil-006', 'system'), kind: 'status', replyTo: 'q1' } });
  s = reduce(s, { type: 'message', message: question('f1', { author: 'ola', to: 'bartek', replyTo: 'q1' }) });
  assert.deepEqual(s.questions.map((q) => q.id), ['q1']);
  s = reduce(s, { type: 'message', message: { ...question('a1', { author: 'ola', to: 'bartek' }), type: 'answer', replyTo: 'q1' } });
  assert.deepEqual(s.questions, []);

  // The cap card closes on the system line that answers it.
  s = reduce(s, { type: 'message', message: question('cap', { author: 'system', options: ['continue', 'stop'] }) });
  assert.deepEqual(s.questions.map((q) => q.id), ['cap']);
  s = reduce(s, { type: 'message', message: { ...msg('s2', 'gil-006', 'system'), kind: 'status', replyTo: 'cap' } });
  assert.deepEqual(s.questions, []);

  // A reload applies the same rule to the fetched log.
  s = reduce(s, {
    type: 'loaded', personas: s.personas, pending: [], accepted: [], tickets: [ticket()],
    messages: { 'gil-006': [question('q9'), { ...msg('s9', 'gil-006', 'system'), kind: 'status', replyTo: 'q9' }] },
    questions: [question('q9')],
  });
  assert.deepEqual(s.questions.map((q) => q.id), ['q9']);
});

test('feed mode toggles per channel', () => {
  let s = loaded();
  assert.equal(feedMode(s, 'gil-006'), 'timeline');
  s = reduce(s, { type: 'feed', channel: 'gil-006' });
  assert.equal(feedMode(s, 'gil-006'), 'transcript');
  assert.equal(feedMode(s, 'gil-007'), 'timeline');
  s = reduce(s, { type: 'feed', channel: 'gil-006' });
  assert.equal(feedMode(s, 'gil-006'), 'timeline');
});

test('timeline filter hides activity', () => {
  const log: Message[] = [
    { ...msg('t', 'gil-006'), kind: 'text' },
    question('q'),
    { ...msg('a', 'gil-006'), kind: 'activity', text: 'Read src/router.ts' },
    { ...msg('s', 'gil-006', 'system'), kind: 'system' },
    { ...msg('st', 'gil-006', 'system'), kind: 'status' },
  ];
  assert.deepEqual(visibleMessages(log, 'timeline').map((m) => m.id), ['t', 'q', 's', 'st']);
  assert.deepEqual(visibleMessages(log, 'transcript').map((m) => m.id), ['t', 'q', 'a', 's', 'st']);
});

test('activity messages do not mark a channel unread', () => {
  const s = reduce(loaded(), { type: 'message', message: { ...msg('a', 'gil-006'), kind: 'activity' } });
  assert.notEqual(s.unread['gil-006'], true);
});

test('cap card and mirror line are recognised', () => {
  const cap = question('cap', { author: 'system', options: ['continue', 'stop'] });
  assert.equal(isCapCard(cap), true);
  assert.equal(isCapCard(question('q')), false);

  const s = reduce(loaded(), { type: 'ticket', ticket: ticket() });
  const mirror: Message = { ...msg('mr', 'dm-ola', 'system'), kind: 'status', text: 'Bartek asks you in GIL-006: Keep the preview endpoint?' };
  assert.equal(mirrorTicket(mirror, s.tickets)?.id, 'gil-006');
  assert.equal(mirrorTicket({ ...mirror, text: 'Compacted the context.' }, s.tickets), undefined);
  assert.equal(mirrorTicket({ ...mirror, kind: 'text', author: 'ola' }, s.tickets), undefined);
});

const approval = (id: string, status: Approval['status'] = 'pending'): Approval => ({
  id, persona: 'bartek', channel: 'gil-006', tool: 'Bash(npm test:*)', why: 'run the suite', at: '2026-12-17T10:00:00.000Z', status,
});

test('approval events upsert and count in Needs you', () => {
  let s = reduce(loaded(), { type: 'approval', approval: approval('a1') });
  s = reduce(s, { type: 'approval', approval: approval('a2') });
  assert.deepEqual(pendingApprovals(s).map((a) => a.id), ['a1', 'a2']);
  // The same approval delivered twice is kept once.
  s = reduce(s, { type: 'approval', approval: approval('a1') });
  assert.equal(pendingApprovals(s).length, 2);
  assert.equal(Object.keys(s.approvals).length, 2);

  // A reload takes the fetched pending list: a1 and a2 were decided while disconnected, so they leave Needs you.
  s = reduce(s, {
    type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [], approvals: [approval('a3')],
  });
  assert.deepEqual(pendingApprovals(s).map((a) => a.id), ['a3']);
});

test('a decided approval leaves Needs you', () => {
  let s = reduce(loaded(), { type: 'approval', approval: approval('a1') });
  s = reduce(s, { type: 'approval', approval: approval('a1', 'approved') });
  assert.deepEqual(pendingApprovals(s), []);
  // It stays known so its inline card shows the outcome.
  assert.equal(s.approvals.a1.status, 'approved');
  s = reduce(s, { type: 'approvals', approvals: [] });
  assert.deepEqual(pendingApprovals(s), []);
});

const offerGroup = (id: string, status: OfferGroup['status'] = 'pending'): OfferGroup => ({
  id, by: 'hania', channel: 'dm-hania', request: 'a second developer', candidates: [], status, at: '2026-12-17T10:00:00.000Z',
});

test('offer events upsert and pending groups count in Needs you', () => {
  let s = reduce(loaded(), { type: 'offer', group: offerGroup('o1') });
  s = reduce(s, { type: 'offer', group: offerGroup('o2') });
  s = reduce(s, { type: 'offer', group: offerGroup('o1') });
  assert.deepEqual(pendingOffers(s).map((g) => g.id), ['o1', 'o2']);
  assert.equal(Object.keys(s.offers).length, 2);

  // A reload takes the fetched pending list: o1 and o2 were decided while disconnected.
  s = reduce(s, {
    type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [], offers: [offerGroup('o3')],
  });
  assert.deepEqual(pendingOffers(s).map((g) => g.id), ['o3']);
});

test('the loaded flag is set by the loaded action only', () => {
  assert.equal(initialState().loaded, false);
  assert.equal(loaded().loaded, true);
});

test('a decided group leaves Needs you', () => {
  let s = reduce(loaded(), { type: 'offer', group: offerGroup('o1') });
  s = reduce(s, { type: 'offer', group: { ...offerGroup('o1', 'hired'), hired: 'ada-2' } });
  assert.deepEqual(pendingOffers(s), []);
  // It stays known so its inline card shows the outcome.
  assert.equal(s.offers.o1.status, 'hired');
  s = reduce(s, { type: 'offer', group: offerGroup('o2') });
  s = reduce(s, { type: 'offer', group: offerGroup('o2', 'superseded') });
  assert.deepEqual(pendingOffers(s), []);
});

const fbSession = (n: number, status: FeedbackSession['status'] = 'open', persona = 'bartek'): FeedbackSession => ({
  id: `fb-00${n}`, key: `FB-00${n}`, persona, hr: 'hania', feedback: 'He skipped the review.', status, turnsUsed: 0, at: `2026-12-17T10:0${n}:00.000Z`,
});
const fbProposal = (id: string, session: string, status: ChangeProposal['status'] = 'pending'): ChangeProposal => ({
  id, session, situation: 's', behaviour: 'b', impact: 'i', edit: { traits: { asksWhen: 'blocked' } }, status, at: '2026-12-17T10:05:00.000Z',
});

test('feedback events upsert sessions and proposals; pending proposals count in Needs you', () => {
  let s = reduce(loaded(), { type: 'feedback', session: fbSession(1) });
  assert.deepEqual(Object.keys(s.feedback), ['fb-001']);
  assert.deepEqual(pendingProposals(s), []);
  s = reduce(s, { type: 'feedback', session: fbSession(1, 'proposed'), proposal: fbProposal('p1', 'fb-001') });
  s = reduce(s, { type: 'feedback', session: fbSession(1, 'proposed'), proposal: fbProposal('p1', 'fb-001') });
  assert.equal(Object.keys(s.feedback).length, 1);
  assert.equal(s.feedback['fb-001'].status, 'proposed');
  assert.deepEqual(pendingProposals(s).map((p) => p.id), ['p1']);

  // A reload takes the fetched pending list: p1 was decided while disconnected, p2 is new.
  s = reduce(s, {
    type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [],
    feedback: [fbSession(1, 'applied'), fbSession(2, 'proposed', 'kasia')], proposals: [fbProposal('p2', 'fb-002')],
  });
  assert.deepEqual(pendingProposals(s).map((p) => p.id), ['p2']);
  assert.equal(s.feedback['fb-001'].status, 'applied');
});

test('a decided proposal leaves Needs you', () => {
  let s = reduce(loaded(), { type: 'feedback', session: fbSession(1, 'proposed'), proposal: fbProposal('p1', 'fb-001') });
  s = reduce(s, { type: 'feedback', session: fbSession(1, 'applied'), proposal: fbProposal('p1', 'fb-001', 'applied') });
  assert.deepEqual(pendingProposals(s), []);
  // It stays known so its inline card shows the outcome.
  assert.equal(s.proposals.p1.status, 'applied');
  s = reduce(s, { type: 'feedback', session: fbSession(2, 'proposed', 'kasia'), proposal: fbProposal('p2', 'fb-002') });
  // A session closed without a card decision no longer waits, even if no event carried the superseded card.
  s = reduce(s, { type: 'feedback', session: fbSession(2, 'closed', 'kasia') });
  assert.deepEqual(pendingProposals(s), []);
});

test('feedback channels appear newest first', () => {
  let s = reduce(loaded(), { type: 'feedback', session: fbSession(1) });
  s = reduce(s, { type: 'feedback', session: fbSession(3, 'open', 'kasia') });
  s = reduce(s, { type: 'feedback', session: fbSession(2, 'applied') });
  assert.deepEqual(feedbackSessions(s).map((x) => x.id), ['fb-003', 'fb-002', 'fb-001']);
});

test('proposalRows diffs a pending card against the current persona and shows a decided card as proposed', () => {
  const bartek = persona('bartek', 'Bartek');
  const p: ChangeProposal = { ...fbProposal('p1', 'fb-001'), edit: { effort: 'high', traits: { tests: 'gates' } }, duties: 'build', character: 'blunt' };
  const pending = proposalRows(p, bartek, false);
  // effort already equals the proposal (no-op); tests changes edge-cases -> gates.
  assert.deepEqual(pending.knobs, [
    { field: 'effort', from: 'high', to: 'high', already: true },
    { field: 'tests', from: 'edge-cases', to: 'gates', already: false },
  ]);
  assert.deepEqual(pending.texts, [
    { field: 'character', old: 'calm', new: 'blunt', already: false },
    { field: 'duties', old: 'build', new: 'build', already: true },
  ]);
  // Decided: no comparison with the persona, which may already hold the new values.
  const decided = proposalRows({ ...p, status: 'applied' }, bartek, true);
  assert.deepEqual(decided.knobs, [{ field: 'effort', to: 'high', already: false }, { field: 'tests', to: 'gates', already: false }]);
  assert.deepEqual(decided.texts, [{ field: 'character', new: 'blunt', already: false }, { field: 'duties', new: 'build', already: false }]);
});

test('proposalOutcome falls back to the session status', () => {
  let s = reduce(loaded(), { type: 'feedback', session: fbSession(1, 'applied') });
  s = reduce(s, { type: 'feedback', session: fbSession(2, 'dropped') });
  s = reduce(s, { type: 'feedback', session: fbSession(3, 'closed') });
  s = reduce(s, { type: 'feedback', session: fbSession(4, 'proposed') });
  assert.equal(proposalOutcome(s, 'fb-001'), 'applied');
  assert.equal(proposalOutcome(s, 'fb-002'), 'dropped');
  assert.equal(proposalOutcome(s, 'fb-003'), 'closed (no change)');
  assert.equal(proposalOutcome(s, 'fb-004'), undefined);
  assert.equal(proposalOutcome(s, 'fb-009'), undefined);
});

test('a persona event for a new id adds the persona and its channel', () => {
  const { channel: _c, ...view } = persona('hania', 'Hania');
  let s = reduce(loaded(), { type: 'persona', persona: { ...view, file: '' } });
  assert.equal(s.personas.length, 3);
  assert.equal(s.personas[2].channel, 'dm-hania');
  assert.deepEqual(s.messages['dm-hania'], []);
  // A known id is replaced in place, keeping its channel and messages.
  s = reduce(s, { type: 'message', message: msg('m1', 'dm-hania', 'hania') });
  s = reduce(s, { type: 'persona', persona: { ...view, name: 'Hania K', file: '' } });
  assert.equal(s.personas.length, 3);
  assert.equal(s.personas[2].name, 'Hania K');
  assert.equal(s.messages['dm-hania'].length, 1);
});

test('gate and overlap cards count as waiting until answered', () => {
  let s = reduce(loaded(), { type: 'ticket', ticket: ticket({ status: 'ready-for-gate' }) });
  s = reduce(s, { type: 'message', message: question('g1', { author: 'system', card: 'gate', options: ['approve'] }) });
  assert.equal(waitsOnYou(s, 'gil-006'), true);
  assert.equal(isCapCard(s.questions[0]), false);
  s = reduce(s, { type: 'message', message: { ...msg('st', 'gil-006', 'system'), kind: 'status', replyTo: 'g1' } });
  assert.equal(waitsOnYou(s, 'gil-006'), false);

  s = reduce(s, { type: 'message', message: question('o1', { author: 'system', card: 'overlap', options: ['parallel', 'hold'] }) });
  assert.equal(waitsOnYou(s, 'gil-006'), true);
  s = reduce(s, { type: 'message', message: { ...msg('st2', 'gil-006', 'system'), kind: 'status', replyTo: 'o1' } });
  assert.equal(waitsOnYou(s, 'gil-006'), false);
});

test('an approval message shows in the ticket timeline', () => {
  const a: Message = { ...msg('ap', 'gil-006', 'bartek'), kind: 'approval', approvalId: 'a1' };
  const list = [msg('t', 'gil-006'), a, { ...msg('x', 'gil-006'), kind: 'activity' as const }];
  assert.deepEqual(visibleMessages(list, 'timeline').map((m) => m.id), ['t', 'ap']);
});

function boardState(): UiState {
  let s = loaded();
  s = { ...s, personas: [{ ...persona('ola', 'Ola'), role: 'PM' }, ...s.personas] };
  s = reduce(s, { type: 'ticket', ticket: ticket({ id: 'gil-001', key: 'GIL-001', members: ['ola', 'kasia'] }) });
  s = reduce(s, { type: 'ticket', ticket: ticket({ id: 'gil-002', key: 'GIL-002', members: ['ola', 'bartek'], gate: 'approved', files: ['a.ts'] }) });
  s = reduce(s, { type: 'ticket', ticket: ticket({ id: 'gil-003', key: 'GIL-003', members: ['ola', 'bartek'], status: 'stopped', pr: 'https://github.com/x/y/pull/1' }) });
  return s;
}

const ids = (cards: { ticket: Ticket }[]): string[] => cards.map((c) => c.ticket.id);

test('board puts tickets in their stage columns', () => {
  const cols = boardCards(boardState(), { kind: 'all' });
  assert.deepEqual(Object.keys(cols), ['spec', 'refine', 'plan', 'build', 'review', 'draft pr']);
  assert.deepEqual(ids(cols.spec), ['gil-001']);
  assert.deepEqual(ids(cols.build), ['gil-002']);
  assert.deepEqual(ids(cols['draft pr']), ['gil-003']);
  assert.deepEqual(cols.refine, []);
  assert.deepEqual(cols['draft pr'][0]!.flags, ['stopped']);
});

test('waits filter keeps only tickets waiting on you', () => {
  let s = boardState();
  s = reduce(s, { type: 'message', message: question('q1', { channel: 'gil-002' }) });
  s = reduce(s, { type: 'message', message: question('g1', { channel: 'gil-001', author: 'system', card: 'gate' }) });
  const cols = boardCards(s, { kind: 'waits' });
  assert.deepEqual(Object.values(cols).flat().map((c) => c.ticket.id).sort(), ['gil-001', 'gil-002']);
});

test('person filter keeps tickets with that member', () => {
  const cols = boardCards(boardState(), { kind: 'person', id: 'kasia' });
  assert.deepEqual(Object.values(cols).flat().map((c) => c.ticket.id), ['gil-001']);
});

test('card counts asks and marks an open gate', () => {
  let s = boardState();
  s = reduce(s, { type: 'message', message: question('q1', { channel: 'gil-001' }) });
  s = reduce(s, { type: 'message', message: question('cap', { channel: 'gil-001', author: 'system' }) });
  s = reduce(s, { type: 'message', message: question('g1', { channel: 'gil-001', author: 'system', card: 'gate' }) });
  s = reduce(s, { type: 'status', persona: 'kasia', channel: 'gil-001', status: 'working' });
  const card = boardCards(s, { kind: 'all' }).spec[0]!;
  assert.equal(card.asks, 2);
  assert.equal(card.gate, true);
  assert.deepEqual(card.workers, ['kasia']);
  assert.equal(boardCards(boardState(), { kind: 'all' }).spec[0]!.gate, false);
});

test('progress grows with the stage', () => {
  const cols = boardCards(boardState(), { kind: 'all' });
  assert.equal(cols.spec[0]!.progress, 1 / 6);
  assert.equal(cols.build[0]!.progress, 4 / 6);
  assert.equal(cols['draft pr'][0]!.progress, 1);
});

test('an overlap-only ticket waits, passes the waits filter, and flags overlap', () => {
  let s = boardState();
  s = reduce(s, { type: 'message', message: question('o1', { channel: 'gil-002', author: 'system', card: 'overlap' }) });
  const card = boardCards(s, { kind: 'waits' }).build[0]!;
  assert.equal(card.ticket.id, 'gil-002');
  assert.equal(card.waits, true);
  assert.equal(card.asks, 0);
  assert.deepEqual(card.flags, ['overlap']);
  assert.equal(boardCards(boardState(), { kind: 'all' }).build[0]!.waits, false);
});

test('formatCost and formatTokens', () => {
  assert.equal(formatCost(0), '$0.00');
  assert.equal(formatCost(0.004), '$0.00');
  assert.equal(formatCost(0.005), '$0.01');
  assert.equal(formatCost(1.234), '$1.23');
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(1234), '1.2k');
  assert.equal(formatTokens(1234567), '1.2m');
});

test('formatDuration', () => {
  assert.equal(formatDuration(5000), '5s');
  assert.equal(formatDuration(184000), '3m 4s');
  assert.equal(formatDuration(3720000), '1h 2m');
  assert.equal(formatDuration(0), '0s');
});

test('persona event replaces the persona', () => {
  let s = loaded();
  const edited = { ...persona('bartek', 'Bartek'), model: 'sonnet', effort: 'max' as const };
  const { channel: _channel, ...wire } = edited;
  s = reduce(s, { type: 'persona', persona: { ...wire, file: 'bartek.md' } });
  const b = s.personas.find((p) => p.id === 'bartek')!;
  assert.equal(b.model, 'sonnet');
  assert.equal(b.effort, 'max');
  assert.equal(b.channel, 'dm-bartek');
  assert.equal('file' in b, false);
  assert.equal(s.personas.length, 2);
  assert.equal(s.personas.find((p) => p.id === 'kasia')!.model, 'opus');
});

test('personaStats counts active tickets, PRs, asks and agreements', () => {
  let s = loaded();
  s = reduce(s, {
    type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [agreement('a1', 'accepted'), agreement('a2', 'accepted')],
    tickets: [
      ticket({ id: 'gil-001', key: 'GIL-001' }),
      ticket({ id: 'gil-002', key: 'GIL-002', status: 'stopped' }),
      ticket({ id: 'gil-003', key: 'GIL-003', pr: 'https://github.com/x/y/pull/1' }),
      ticket({ id: 'gil-004', key: 'GIL-004', members: ['ola', 'kasia'] }),
    ],
    questions: [question('q1'), question('q2', { author: 'kasia' }), question('q3', { channel: 'gil-001' })],
  });
  assert.deepEqual(personaStats(s, 'bartek'), { active: 1, withPr: 1, asks: 2, agreements: 2 });
  assert.deepEqual(personaStats(s, 'kasia'), { active: 1, withPr: 0, asks: 1, agreements: 0 });
});

test('a pending tool approval makes the card wait and flags it', () => {
  let s = boardState();
  s = reduce(s, { type: 'approval', approval: { ...approval('a1'), channel: 'gil-002' } });
  s = reduce(s, { type: 'approval', approval: { ...approval('a2', 'approved'), channel: 'gil-001' } });
  const cols = boardCards(s, { kind: 'waits' });
  assert.deepEqual(Object.values(cols).flat().map((c) => c.ticket.id), ['gil-002']);
  const card = cols.build[0]!;
  assert.equal(card.waits, true);
  assert.ok(card.flags.includes('approval'));
  assert.equal(card.asks, 0);
});

test('the session-status to outcome-label mapping lives only in state.ts', () => {
  const chat = fs.readFileSync(new URL('../ui/src/components/Chat.tsx', import.meta.url), 'utf8');
  assert.ok(!chat.includes('closed (no change)'));
  assert.ok(chat.includes('proposalOutcome('));
});

const scSession = (n: number, status: ScoutingSession['status'] = 'open'): ScoutingSession => ({
  id: `sc-00${n}`, key: `SC-00${n}`, personas: ['bartek'], hr: 'hania', rnd: 'rafal', aie: 'marta', request: 'needs a linter',
  origin: 'developer', includeSkipped: false, status, turnsUsed: 0, at: `2026-12-17T10:0${n}:00.000Z`,
});
const scCard = (id: string, session: string, statuses: ('pending' | 'added' | 'skipped')[] = ['pending']): SuggestionCard => ({
  id, session, persona: 'bartek', status: statuses.includes('pending') ? 'pending' : 'decided', at: '2026-12-17T10:05:00.000Z',
  items: statuses.map((status, i) => ({ id: `i${i}`, uses: `skill-${i}`, adds: 'a', why: 'w', overlap: 'none', trust: 'installed' as const, install: null, status })),
});

test('scouting events upsert sessions and cards; a card with a pending item counts in Needs you', () => {
  let s = reduce(loaded(), { type: 'scouting', session: scSession(1) });
  assert.deepEqual(Object.keys(s.scouting), ['sc-001']);
  assert.deepEqual(pendingCards(s), []);
  s = reduce(s, { type: 'scouting', session: scSession(1, 'proposed'), card: scCard('c1', 'sc-001', ['pending', 'added']) });
  s = reduce(s, { type: 'scouting', session: scSession(1, 'proposed'), card: scCard('c1', 'sc-001', ['pending', 'added']) });
  assert.equal(Object.keys(s.scouting).length, 1);
  assert.equal(s.scouting['sc-001'].status, 'proposed');
  assert.deepEqual(pendingCards(s).map((c) => c.id), ['c1']);
  s = reduce(s, { type: 'scouting', session: scSession(1, 'proposed'), card: scCard('c1', 'sc-001', ['skipped', 'added']) });
  assert.deepEqual(pendingCards(s), []);
  assert.equal(s.cards.c1.status, 'decided');
});

test('a card of a closed session does not count; a reload keeps it and takes the server\'s copy', () => {
  let s = reduce(loaded(), { type: 'scouting', session: scSession(1, 'proposed'), card: scCard('c1', 'sc-001') });
  s = reduce(s, { type: 'scouting', session: scSession(1, 'closed') });
  assert.deepEqual(pendingCards(s), []);
  s = reduce(loaded(), { type: 'scouting', session: scSession(2, 'proposed'), card: scCard('c2', 'sc-002') });
  s = reduce(s, {
    type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [],
    scouting: [scSession(2, 'closed')], cards: [scCard('c2', 'sc-002', ['skipped'])],
  });
  assert.equal(s.cards.c2!.status, 'decided');
  assert.deepEqual(pendingCards(s), []);
  assert.equal(s.scouting['sc-002'].status, 'closed');
  s = reduce(s, { type: 'scouting', session: scSession(3, 'proposed'), card: scCard('c3', 'sc-003') });
  s = reduce(s, {
    type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [],
    scouting: [scSession(3, 'proposed')], cards: [scCard('c3', 'sc-003')],
  });
  assert.deepEqual(pendingCards(s).map((c) => c.id), ['c3']);
});

test('a superseded card leaves Needs you even with pending items', () => {
  let s = reduce(loaded(), { type: 'scouting', session: scSession(1, 'proposed'), card: scCard('c1', 'sc-001') });
  assert.deepEqual(pendingCards(s).map((c) => c.id), ['c1']);
  s = reduce(s, { type: 'scouting', session: scSession(1, 'proposed'), card: { ...scCard('c1', 'sc-001'), status: 'superseded' } });
  assert.deepEqual(pendingCards(s), []);
});

test('scouting channels appear newest first', () => {
  let s = reduce(loaded(), { type: 'scouting', session: scSession(1) });
  s = reduce(s, { type: 'scouting', session: scSession(3) });
  s = reduce(s, { type: 'scouting', session: scSession(2, 'closed') });
  assert.deepEqual(scoutingSessions(s).map((x) => x.id), ['sc-003', 'sc-002', 'sc-001']);
});

test('cardOutcome maps a closed session to closed and says nothing for a live one', () => {
  let s = reduce(loaded(), { type: 'scouting', session: scSession(1, 'closed') });
  s = reduce(s, { type: 'scouting', session: scSession(2, 'proposed') });
  assert.equal(cardOutcome(s, 'sc-001'), 'closed');
  assert.equal(cardOutcome(s, 'sc-002'), undefined);
  assert.equal(cardOutcome(s, 'sc-009'), undefined);
});

test('the scouting outcome label mapping lives only in state.ts', () => {
  const chat = fs.readFileSync(new URL('../ui/src/components/Chat.tsx', import.meta.url), 'utf8');
  assert.ok(chat.includes('cardOutcome('));
});

test('a reload loads every card: decided and superseded ones stay in state, only pending ones count', () => {
  const decided = scCard('d1', 'sc-001', ['added', 'skipped']);
  const superseded: SuggestionCard = { ...scCard('s1', 'sc-001'), status: 'superseded' };
  const live = scCard('p1', 'sc-001', ['pending', 'added']);
  const s = reduce(loaded(), {
    type: 'loaded', personas: [], messages: {}, pending: [], accepted: [], tickets: [], questions: [],
    scouting: [scSession(1, 'proposed')], cards: [decided, superseded, live],
  });
  assert.deepEqual(Object.keys(s.cards).sort(), ['d1', 'p1', 's1']);
  assert.deepEqual(pendingCards(s).map((c) => c.id), ['p1']);
});

test('itemOutcome: a decided row keeps its status; a pending row of a superseded card shows none', () => {
  const card = scCard('c1', 'sc-001', ['added', 'skipped', 'pending']);
  const superseded: SuggestionCard = { ...card, status: 'superseded' };
  assert.deepEqual(superseded.items.map((i) => itemOutcome(i)), ['added', 'skipped', undefined]);
  assert.deepEqual(card.items.map((i) => itemOutcome(i)), ['added', 'skipped', undefined]);
});

test('the UI loads every suggestion card, not only pending ones', () => {
  const api = fs.readFileSync(new URL('../ui/src/api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes("'/api/scouting/cards')"));
  assert.ok(!api.includes('/api/scouting/cards?status=pending'));
  const row = fs.readFileSync(new URL('../ui/src/components/SuggestionCard.tsx', import.meta.url), 'utf8');
  assert.ok(!row.includes("item.status === 'pending' ? 'superseded'"));
});

// ---- AI Engineer cards, settings and stats (slice 5) ----

const aieCard = (id: string, statuses: ('pending' | 'applied' | 'skipped')[], status: AieCard['status'] = 'pending', at = '2026-12-17T10:05:00.000Z'): AieCard => ({
  id, key: `MC-${id}`, kind: 'memory', by: 'marta', channel: 'dm-marta', persona: 'bartek', evidence: 'three overlapping rules', status, at,
  items: statuses.map((st, i) => ({ id: `i${i}`, action: 'retire' as const, agreement: 'a1', why: 'w', status: st })),
});
const SETTINGS: TeamSettings = { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: 3 };
const record = (o: Partial<PersonaStatsRecord> = {}): PersonaStatsRecord => ({
  persona: 'bartek', turns: 0, tickets: {}, asks: {}, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0, costed: 0, costUsd: 0, ...o,
});

test('aie events upsert a card by id; settings events replace the settings and keep the defaults', () => {
  let s = reduce(loaded(), { type: 'aie', card: aieCard('c1', ['pending']) });
  s = reduce(s, { type: 'aie', card: aieCard('c1', ['pending']) });
  assert.deepEqual(Object.keys(s.aieCards), ['c1']);
  s = reduce(s, { type: 'aie', card: aieCard('c1', ['applied'], 'decided') });
  assert.equal(s.aieCards.c1!.status, 'decided');
  assert.equal(s.settings, null);
  s = reduce(s, { type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [], settings: SETTINGS, defaults: SETTINGS, stats: [record({ turns: 3 })] });
  assert.deepEqual(s.defaults, SETTINGS);
  s = reduce(s, { type: 'settings', settings: { ...SETTINGS, compactAt: 0.8 } });
  assert.equal(s.settings!.compactAt, 0.8);
  assert.deepEqual(s.defaults, SETTINGS);
  assert.equal(s.stats.bartek!.turns, 3);
});

test('loaded keeps an aie card that arrived over the socket during the fetch and adds the fetched ones', () => {
  let s = reduce(loaded(), { type: 'aie', card: aieCard('live', ['pending']) });
  s = reduce(s, { type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [], aieCards: [aieCard('old', ['applied'], 'decided')] });
  assert.deepEqual(Object.keys(s.aieCards).sort(), ['live', 'old']);
});

test('loaded keeps retired and promoted agreements so a merge card can show the rules it merged', () => {
  const s = reduce(loaded(), {
    type: 'loaded', personas: [persona('bartek', 'Bartek')], messages: {}, pending: [], accepted: [agreement('a2', 'accepted')],
    inactive: [agreement('a1', 'retired'), agreement('a3', 'promoted')], tickets: [], questions: [],
  });
  assert.deepEqual(Object.keys(s.agreements).sort(), ['a1', 'a2', 'a3']);
  assert.equal(s.agreements.a1!.status, 'retired');
});

test('pendingAie counts a card only while it is pending and has a pending item', () => {
  let s = loaded();
  const add = (c: AieCard): void => { s = reduce(s, { type: 'aie', card: c }); };
  add(aieCard('live', ['pending', 'applied'], 'pending', '2026-12-17T10:07:00.000Z'));
  add(aieCard('older', ['skipped', 'pending'], 'pending', '2026-12-17T10:06:00.000Z'));
  add(aieCard('done', ['applied', 'skipped'], 'decided'));
  add(aieCard('sup', ['pending'], 'superseded'));
  add(aieCard('stale', ['applied'], 'pending'));
  assert.deepEqual(pendingAie(s).map((c) => c.id), ['older', 'live']);
});

test('aieItemOutcome labels a decided item and says nothing for a pending one', () => {
  assert.equal(aieItemOutcome({ status: 'applied' }), 'applied');
  assert.equal(aieItemOutcome({ status: 'skipped' }), 'skipped');
  assert.equal(aieItemOutcome({ status: 'pending' }), undefined);
});

test('mergedRules looks the merged agreements up in every status, retired ones included', () => {
  const s = reduce(loaded(), {
    type: 'loaded', personas: [persona('bartek', 'Bartek')], messages: {}, pending: [], accepted: [],
    inactive: [{ ...agreement('a1', 'retired'), rule: 'Rule one.' }, { ...agreement('a2', 'retired'), rule: 'Rule two.' }], tickets: [], questions: [],
  });
  assert.deepEqual(mergedRules(s.agreements, ['a2', 'a1', 'gone']), [
    { id: 'a2', rule: 'Rule two.', status: 'retired' }, { id: 'a1', rule: 'Rule one.', status: 'retired' }, { id: 'gone', rule: undefined, status: undefined },
  ]);
});

test('tuningRow describes a team setting, a persona setting and a compactFocus change', () => {
  assert.deepEqual(tuningRow({ id: 'i', target: 'team', key: 'compactAt', value: 0.8, from: 0.7, why: 'w', status: 'pending' }), { scope: 'team', key: 'compactAt', from: '0.7', to: '0.8' });
  assert.deepEqual(tuningRow({ id: 'i', target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: 50, from: 40, why: 'w', status: 'pending' }), { scope: 'bartek', key: 'turnsPerTask', from: '40', to: '50' });
  const focus = tuningRow({ id: 'i', target: 'persona', persona: 'bartek', key: 'compactFocus', value: { keep: ['a'], drop: ['b'] }, from: { keep: [], drop: ['b', 'c'] }, why: 'w', status: 'pending' });
  assert.deepEqual(focus, { scope: 'bartek', key: 'compactFocus', lists: true, keep: ['a'], drop: ['b'], wasKeep: [], wasDrop: ['b', 'c'] });
});

test('avgTurnsPerTicket and asksPerTicket average over the tickets the persona worked on', () => {
  assert.equal(avgTurnsPerTicket(undefined), undefined);
  assert.equal(avgTurnsPerTicket(record()), undefined);
  assert.equal(avgTurnsPerTicket(record({ tickets: { 'GIL-1': 10, 'GIL-2': 5 } })), 7.5);
  assert.equal(asksPerTicket(record({ tickets: { 'GIL-1': 10, 'GIL-2': 5 }, asks: { 'GIL-1': 3 } })), 1.5);
  assert.equal(asksPerTicket(record({ asks: { 'GIL-9': 2 } })), undefined);
});

test('personaStatRows is the five profile numbers in order, with a dash for a persona with no tickets', () => {
  assert.deepEqual(personaStatRows(undefined).map((r) => r.value), ['0', '0', '–', '–', '0']);
  const rows = personaStatRows(record({ tickets: { 'GIL-1': 10, 'GIL-2': 5 }, asks: { 'GIL-1': 3 }, compactions: 2, reasked: 1, capStops: 4 }));
  assert.deepEqual(rows.map((r) => [r.label, r.value]), [
    ['compactions', '2'], ['re-asked', '1'], ['avg turns per ticket', '7.5'], ['asks per ticket', '1.5'], ['cap stops', '4'],
  ]);
});

test('profileAgreements lists accepted agreements first, then retired and promoted ones, never pending or rejected', () => {
  const a = (id: string, status: Agreement['status'], at: string): Agreement => ({ ...agreement(id, status), at });
  const rec = Object.fromEntries([a('r', 'retired', '2026-12-01T00:00:00.000Z'), a('p', 'pending', '2026-12-02T00:00:00.000Z'), a('x', 'rejected', '2026-12-02T00:00:00.000Z'),
    a('b', 'accepted', '2026-12-04T00:00:00.000Z'), a('a', 'accepted', '2026-12-03T00:00:00.000Z'), a('m', 'promoted', '2026-12-05T00:00:00.000Z'),
    { ...a('o', 'accepted', '2026-12-01T00:00:00.000Z'), persona: 'kasia' }].map((x) => [x.id, x]));
  assert.deepEqual(profileAgreements(rec, 'bartek').map((x) => x.id), ['a', 'b', 'r', 'm']);
});

test('the UI loads every AI Engineer card and every agreement status, not only pending or accepted ones', () => {
  const api = fs.readFileSync(new URL('../ui/src/api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes("'/api/aie/cards')"));
  assert.ok(!api.includes('/api/aie/cards?status=pending'));
  assert.ok(api.includes('agreements?status=all'));
});

test('a merge row labels its why as the reason that goes into the prompt; other rows say why', () => {
  assert.equal(aieWhyLabel({ id: 'i', action: 'merge', agreements: ['a1', 'a2'], rule: 'r', why: 'w', status: 'pending' }), 'because (goes into the prompt)');
  assert.equal(aieWhyLabel({ id: 'i', action: 'retire', agreement: 'a1', why: 'w', status: 'pending' }), 'why');
  assert.equal(aieWhyLabel({ id: 'i', action: 'promote', agreement: 'a1', file: 'f', why: 'w', status: 'pending' }), 'why');
  assert.equal(aieWhyLabel({ id: 'i', target: 'team', key: 'compactAt', value: 0.8, from: 0.7, why: 'w', status: 'pending' }), 'why');
  const src = fs.readFileSync(new URL('../ui/src/components/AieCard.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes('aieWhyLabel(item)'));
});

test('a promote row shows the exact line that lands, from the agreement and not the item\'s why', () => {
  const agreements: Record<string, Agreement> = { a1: { ...agreement('a1', 'accepted'), rule: 'E2E only for critical paths', why: 'they are slow' } };
  const personas = [persona('bartek', 'Bartek')];
  const item = { id: 'i', action: 'promote' as const, agreement: 'a1', file: 'Docs/knowledge-base/01-testing.md', why: 'everyone follows it', status: 'pending' as const };
  assert.equal(promoteLine(item, 'bartek', agreements, personas, '2026-12-17T10:00:00.000Z'),
    '- E2E only for critical paths (because they are slow; promoted from Bartek\'s agreement, 2026-12-17)');
  assert.equal(promoteLine(item, 'bartek', {}, personas, '2026-12-17T10:00:00.000Z'), undefined);
  const src = fs.readFileSync(new URL('../ui/src/components/AieCard.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes('promoteLine('));
});

test('the Settings hint for sweepHours names the scouting sweep', () => {
  const src = fs.readFileSync(new URL('../ui/src/components/Settings.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes("hint: 'how often the scouting sweep snapshots GitHub stars (0 = off)'"));
  assert.ok(!src.includes('AI Engineer sweeps'));
});

test('the profile promote picker starts empty and promote waits for a chosen file', () => {
  const files = ['Docs/knowledge-base/00-index.md', 'Docs/knowledge-base/01-testing.md'];
  assert.equal(canPromote(files, ''), false);
  assert.equal(canPromote(files, 'Docs/knowledge-base/gone.md'), false);
  assert.equal(canPromote(files, files[1]!), true);
  const src = fs.readFileSync(new URL('../ui/src/components/Profile.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes('<option value="">choose a file</option>'));
  assert.ok(src.includes('useState(\'\')'));
  assert.ok(src.includes('disabled={busy || !canPromote(files, file)}'));
});

const gapCard = (id: string, status: GapCard['status'] = 'pending'): GapCard => ({
  id, key: id.toUpperCase(), gap: 'G-001', by: 'hania', channel: 'dm-hania', proposal: 'hire', role: 'Data Analyst', team: 'analytics',
  uses: [], why: 'the analytics team has 0 members', status, at: '2026-12-18T10:00:00.000Z',
});

const gapRecord = (id: string): GapRecord => ({
  id, key: 'empty-team:analytics', kind: 'empty-team', measure: 0, detail: 'the analytics team has 0 members', team: 'analytics', wakes: true,
  firstSeen: '2026-12-18T09:00:00.000Z', status: 'open', offers: 0,
});

const orgView = (): OrgView => ({ teams: [{ id: 'eng', name: 'Engineering', lead: 'bartek', members: ['bartek'] }], noTeam: ['kasia'], gaps: [] });

test('a gap event upserts the card by id', () => {
  let s = reduce(loaded(), { type: 'gap', card: gapCard('gc1') });
  s = reduce(s, { type: 'gap', card: gapCard('gc1') });
  assert.deepEqual(Object.keys(s.gapCards), ['gc1']);
  s = reduce(s, { type: 'gap', card: gapCard('gc1', 'recruited') });
  assert.equal(s.gapCards.gc1!.status, 'recruited');
});

test('loaded keeps a gap card that arrived over the socket during the fetch and adds the fetched ones', () => {
  let s = reduce(loaded(), { type: 'gap', card: gapCard('live') });
  s = reduce(s, { type: 'loaded', personas: s.personas, messages: {}, pending: [], accepted: [], tickets: [], questions: [], gapCards: [gapCard('old', 'dismissed')] });
  assert.deepEqual(Object.keys(s.gapCards).sort(), ['live', 'old']);
});

test('an org event marks the org data stale; the org action stores an OrgView and clears the mark', () => {
  let s = loaded();
  assert.equal(s.org, null);
  s = reduce(s, { type: 'org', org: orgView() });
  assert.equal(s.org!.teams[0]!.id, 'eng');
  assert.equal(s.orgStale, false);
  s = reduce(s, { type: 'org' });
  assert.equal(s.orgStale, true);
  assert.equal(s.org!.teams[0]!.id, 'eng');
  s = reduce(s, { type: 'org', org: orgView() });
  assert.equal(s.orgStale, false);
  s = reduce(s, { type: 'org', org: { ...orgView(), gaps: [gapRecord('G-001')] } });
  assert.equal(s.gaps['G-001']!.detail, 'the analytics team has 0 members');
});

test('a gaps action merges the fetched records by id and keeps the others', () => {
  let s = reduce(loaded(), { type: 'org', org: { ...orgView(), gaps: [gapRecord('G-001'), gapRecord('G-002')] } });
  s = reduce(s, { type: 'gaps', gaps: [{ ...gapRecord('G-001'), status: 'resolved' }, gapRecord('G-003')] });
  assert.deepEqual(Object.keys(s.gaps).sort(), ['G-001', 'G-002', 'G-003']);
  assert.equal(s.gaps['G-001']!.status, 'resolved');
});

test('an org or gap event in any view refetches every gap record, resolved ones included', () => {
  assert.equal(refetchesGaps({ type: 'org' }), true);
  assert.equal(refetchesGaps({ type: 'gap', card: gapCard('gc1') }), true);
  assert.equal(refetchesGaps({ type: 'aie', card: aieCard('c1', ['pending']) }), false);
  const api = fs.readFileSync(new URL('../ui/src/api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes("call<GapRecord[]>('GET', '/api/gaps?status=all')"));
  const main = fs.readFileSync(new URL('../ui/src/main.tsx', import.meta.url), 'utf8');
  assert.ok(main.includes('refetchesGaps(e)'));
});

test('pending gap cards wait on the developer and mark their HR persona as waiting, as AI Engineer cards do', () => {
  let s = loaded();
  s = reduce(s, { type: 'gap', card: { ...gapCard('later'), at: '2026-12-18T11:00:00.000Z' } });
  s = reduce(s, { type: 'gap', card: gapCard('first') });
  for (const status of ['recruited', 'applied', 'dismissed', 'superseded'] as const) s = reduce(s, { type: 'gap', card: gapCard(status, status) });
  assert.deepEqual(pendingGaps(s).map((c) => c.id), ['first', 'later']);
  s = reduce(s, { type: 'aie', card: aieCard('c1', ['pending']) });
  assert.deepEqual([...waitingPersonas(s)].sort(), ['hania', 'marta']);
  const inbox = fs.readFileSync(new URL('../ui/src/components/Inbox.tsx', import.meta.url), 'utf8');
  assert.ok(inbox.includes('<GapCard'));
});

test('the org chart links only reviewed gaps to HR, mutes chart-only flags and leaves dismissed gaps off', () => {
  const src = fs.readFileSync(new URL('../ui/src/components/OrgChart.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes("g.wakes && (g.status === 'open' || g.status === 'proposed')"));
  assert.ok(src.includes('<span class="gapb note mono">{gap.detail}</span>'));
  assert.ok(src.includes("org.gaps.filter((g) => g.status !== 'dismissed' && g.status !== 'resolved')"));
  assert.ok(!src.includes('dangerouslySetInnerHTML'));
});

// ---- recruitment interviews ----

const recruitment = (o: Partial<Recruitment> = {}): Recruitment => ({
  id: 'iv-001', key: 'IV-001', hr: 'hania', hrChannel: 'dm-hania', role: 'QA', groups: ['g1'], status: 'open', at: 't',
  candidates: [
    { draft: 'a', name: 'A', group: 'g1', status: 'open', turnsUsed: 0 },
    { draft: 'b', name: 'B', group: 'g1', status: 'rejected', turnsUsed: 1 },
    { draft: 'c', name: 'C', group: 'g1', status: 'open', turnsUsed: 0 },
  ],
  ...o,
});

test('interview event upserts a recruitment', () => {
  const s1 = reduce(initialState(), { type: 'interview', recruitment: recruitment() });
  assert.equal(s1.interviews['iv-001']!.status, 'open');
  const s2 = reduce(s1, { type: 'interview', recruitment: recruitment({ status: 'hired' }) });
  assert.equal(s2.interviews['iv-001']!.status, 'hired');
  const s3 = reduce(initialState(), {
    type: 'loaded', personas: [], messages: {}, pending: [], accepted: [], tickets: [], questions: [], interviews: [recruitment()],
  });
  assert.equal(s3.interviews['iv-001']!.key, 'IV-001');
  assert.equal(recruitmentFor(s3, 'g1')?.id, 'iv-001');
  assert.equal(recruitmentFor(s3, 'g9'), undefined);
});

test('tabMessages keeps the tab\'s and recruitment-wide lines', () => {
  const m = (id: string, candidate?: string): Message => ({ id, channel: 'iv-001', author: 'system', kind: 'status', text: id, at: 't', ...(candidate ? { candidate } : {}) });
  const list = [m('wide'), m('a1', 'a'), m('b1', 'b'), m('a2', 'a')];
  assert.deepEqual(tabMessages(list, 'a').map((x) => x.id), ['wide', 'a1', 'a2']);
});

test('nextOpenTab skips rejected and wraps', () => {
  const r = recruitment();
  assert.equal(nextOpenTab(r, 'c'), 'a');
  assert.equal(nextOpenTab(r, 'a'), 'c');
  assert.equal(nextOpenTab(r, 'b'), 'c');
  const only = recruitment({ candidates: [r.candidates[0]!, { ...r.candidates[2]!, status: 'withdrawn' }] });
  assert.equal(nextOpenTab(only, 'a'), undefined);
});

test('board people are only personas on some ticket, in persona order', () => {
  const s: UiState = { ...initialState(), personas: [persona('ada', 'Ada'), persona('bartek', 'Bartek'), persona('hania', 'Hania'), persona('kasia', 'Kasia')],
    tickets: { t1: ticket({ id: 't1', members: ['kasia', 'ada'] }) } };
  assert.deepEqual(boardPeople(s).map((p) => p.id), ['ada', 'kasia']);
});

test('a persona whose only ticket is stopped still has a chip', () => {
  const s: UiState = { ...initialState(), personas: [persona('ada', 'Ada'), persona('hania', 'Hania')],
    tickets: { t1: ticket({ id: 't1', members: ['ada'], status: 'stopped' }) } };
  assert.deepEqual(boardPeople(s).map((p) => p.id), ['ada']);
});

// ---- persona training ----

const trSession = (id: string, status: 'open' | 'proposed' | 'closed', h = 1) => ({
  id, key: id.toUpperCase(), persona: 'bartek', request: 'r', origin: 'developer' as const, hr: 'hania', rnd: 'rafal', aie: 'marta',
  toolReviews: [], status, turnsUsed: 1, at: `2026-12-19T0${h}:00:00.000Z`,
});
const trCard = (id: string, session: string, status: 'pending' | 'superseded' | 'applied', h = 2, kind: 'training' | 'recruit' = 'training') => ({
  id, session, persona: 'bartek', kind, duties: 'Reviews pull requests.', extension: 'e', status, at: `2026-12-19T0${h}:00:00.000Z`,
});

test('the reducer merges training events and the initial load', async () => {
  const { trainingSessions } = await import('../ui/src/state.ts');
  let s = reduce(initialState(), { type: 'training', session: trSession('tr-001', 'open') });
  assert.equal(s.training['tr-001']!.status, 'open');
  s = reduce(s, { type: 'training', session: trSession('tr-001', 'proposed'), card: trCard('c1', 'tr-001', 'pending') });
  assert.equal(s.training['tr-001']!.status, 'proposed');
  assert.equal(s.trainingCards.c1!.status, 'pending');
  s = reduce(s, { type: 'loaded', personas: [], messages: {}, pending: [], accepted: [], tickets: [], questions: [], training: [trSession('tr-002', 'open', 3)], trainingCards: [trCard('c2', 'tr-002', 'pending', 4)] });
  assert.deepEqual(Object.keys(s.trainingCards).sort(), ['c1', 'c2']);
  assert.deepEqual(trainingSessions(s).map((x) => x.id), ['tr-002', 'tr-001']);
});

test('pendingTraining skips superseded cards and closed sessions; HR waits while one is pending', async () => {
  const { pendingTraining } = await import('../ui/src/state.ts');
  let s = initialState();
  s = reduce(s, { type: 'training', session: trSession('tr-001', 'proposed'), card: trCard('old', 'tr-001', 'superseded', 2) });
  s = reduce(s, { type: 'training', session: trSession('tr-001', 'proposed'), card: trCard('new', 'tr-001', 'pending', 3) });
  s = reduce(s, { type: 'training', session: trSession('tr-002', 'closed'), card: trCard('gone', 'tr-002', 'pending', 1) });
  assert.deepEqual(pendingTraining(s).map((c) => c.id), ['new']);
  assert.deepEqual([...waitingPersonas(s)], ['hania']);
  s = reduce(s, { type: 'training', session: trSession('tr-001', 'closed'), card: trCard('new', 'tr-001', 'applied', 3) });
  assert.deepEqual([...waitingPersonas(s)], []);
  const inbox = fs.readFileSync(new URL('../ui/src/components/Inbox.tsx', import.meta.url), 'utf8');
  assert.ok(inbox.includes('<TrainingCard'));
});

// ---- team brainstorm ----

const bsSession = (id: string, phase: 'lineup' | 'ideas' | 'discussion' | 'proposed' | 'closed', h = 1) => ({
  id, key: id.toUpperCase(), topic: 'Cache prices?', origin: 'developer' as const, outcome: { kind: 'ticket' as const },
  lead: 'ola', techLead: 'tomek', members: ['ola', 'tomek'], suggested: [], phase, ideas: {}, turnsUsed: 1, turnCap: 12, at: `2026-12-20T0${h}:00:00.000Z`,
});
const bsCard = (id: string, kind: 'proposal' | 'lineup' | 'outcome', status: 'pending' | 'superseded' | 'accepted', o: { session?: string; channel?: string; by?: string; h?: number } = {}) => ({
  id, kind, channel: o.channel ?? o.session ?? 'gil-012', ...(o.session ? { session: o.session } : {}), ...(o.by ? { by: o.by } : {}),
  topic: 'Cache prices?', summary: 'Whether to cache.', members: ['ola', 'tomek'], status, at: `2026-12-20T0${o.h ?? 2}:00:00.000Z`,
});

test('the reducer merges brainstorm events, superseded cards and the initial load', async () => {
  const { brainstormSessions } = await import('../ui/src/state.ts');
  let s = reduce(initialState(), { type: 'brainstorm', session: bsSession('bs-001', 'lineup') });
  assert.equal(s.brainstorms['bs-001']!.phase, 'lineup');
  s = reduce(s, { type: 'brainstorm', card: bsCard('l1', 'lineup', 'pending', { session: 'bs-001' }) });
  assert.equal(s.brainstormCards.l1!.status, 'pending');
  s = reduce(s, { type: 'brainstorm', card: bsCard('l2', 'lineup', 'pending', { session: 'bs-001', h: 3 }), superseded: [bsCard('l1', 'lineup', 'superseded', { session: 'bs-001' })] });
  assert.equal(s.brainstormCards.l1!.status, 'superseded');
  s = reduce(s, { type: 'loaded', personas: [], messages: {}, pending: [], accepted: [], tickets: [], questions: [], brainstorms: [bsSession('bs-002', 'closed', 3)], brainstormCards: [bsCard('o1', 'outcome', 'accepted', { session: 'bs-002' })] });
  assert.deepEqual(Object.keys(s.brainstormCards).sort(), ['l1', 'l2', 'o1']);
  assert.deepEqual(brainstormSessions(s).map((x) => x.id), ['bs-001', 'bs-002']);
});

test('pendingBrainstorm skips superseded cards and closed sessions; the lead and the proposer wait', async () => {
  const { pendingBrainstorm } = await import('../ui/src/state.ts');
  let s = initialState();
  s = reduce(s, { type: 'brainstorm', session: bsSession('bs-001', 'lineup'), card: bsCard('l1', 'lineup', 'pending', { session: 'bs-001', h: 3 }) });
  s = reduce(s, { type: 'brainstorm', card: bsCard('p1', 'proposal', 'pending', { by: 'bartek', h: 2 }) });
  s = reduce(s, { type: 'brainstorm', card: bsCard('old', 'lineup', 'superseded', { session: 'bs-001', h: 1 }) });
  s = reduce(s, { type: 'brainstorm', session: bsSession('bs-002', 'closed'), card: bsCard('gone', 'outcome', 'pending', { session: 'bs-002', h: 1 }) });
  assert.deepEqual(pendingBrainstorm(s).map((c) => c.id), ['p1', 'l1']);
  assert.deepEqual([...waitingPersonas(s)].sort(), ['bartek', 'ola']);
  const inbox = fs.readFileSync(new URL('../ui/src/components/Inbox.tsx', import.meta.url), 'utf8');
  assert.ok(inbox.includes('<BrainstormCard'));
});
