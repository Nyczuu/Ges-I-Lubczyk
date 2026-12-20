import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiEngineer, cardMessageId, cursorIndex, healthKey, healthQueue, reviewText, type QueueLine } from '../ui/src/health.ts';
import { initialState, type PersonaView, type UiState } from '../ui/src/state.ts';
import type { AieCard, ChangeProposal, FeedbackSession, GapCard, HealthRow, OfferGroup, ScoutingSession, SuggestionCard } from '../src/types.ts';

const at = (h: number): string => `2026-12-19T${String(h).padStart(2, '0')}:00:00.000Z`;
const aie = (id: string, pending: number, h: number): AieCard => ({
  id, key: `TC-${id}`, kind: 'tuning', by: 'marta', channel: 'dm-marta', evidence: 'three cap stops', status: 'pending', at: at(h),
  items: Array.from({ length: pending }, (_, i) => ({ id: `i${i}`, target: 'team' as const, key: 'compactAt' as const, value: 0.6, from: 0.7, why: 'w', status: 'pending' as const })),
});
const state = (o: Partial<UiState>): UiState => ({ ...initialState(), loaded: true, ...o });

test('the health queue lists pending AIE, suggestion, gap, offer and change cards newest first with their channels', () => {
  const sc: ScoutingSession = { id: 'sc-003', key: 'SC-003', personas: ['hania'], hr: 'hania', rnd: 'rafal', aie: 'marta', request: 'r', origin: 'developer', includeSkipped: false, status: 'proposed', turnsUsed: 2, at: at(1) };
  const card: SuggestionCard = { id: 'c1', session: 'sc-003', persona: 'hania', status: 'pending', at: at(2), items: [
    { id: 'x', uses: 'u', adds: 'a', why: 'w', overlap: 'o', trust: 'installed', install: null, status: 'pending' },
    { id: 'y', uses: 'u', adds: 'a', why: 'w', overlap: 'o', trust: 'installed', install: null, status: 'added' }] };
  const gap: GapCard = { id: 'g1', key: 'GC-001', gap: 'G-001', by: 'hania', channel: 'dm-hania', proposal: 'retrain', role: 'QA', team: 'qa', persona: 'kasia', uses: [], why: 'escalations (6)', status: 'pending', at: at(3) };
  const offer: OfferGroup = { id: 'o1', by: 'hania', channel: 'dm-hania', request: 'a QA for payments', candidates: [], status: 'pending', at: at(4) };
  const fb: FeedbackSession = { id: 'fb-004', key: 'FB-004', persona: 'tomek', hr: 'hania', feedback: 'f', status: 'proposed', turnsUsed: 3, at: at(0) };
  const change: ChangeProposal = { id: 'p1', session: 'fb-004', situation: 's', behaviour: 'b', impact: 'i', status: 'pending', at: at(5) };
  const q = healthQueue(state({
    aieCards: { a1: aie('a1', 1, 6), a2: { ...aie('a2', 1, 7), status: 'decided' } },
    scouting: { 'sc-003': sc }, cards: { c1: card }, gapCards: { g1: gap }, offers: { o1: offer }, feedback: { 'fb-004': fb }, proposals: { p1: change },
  }));
  assert.deepEqual(q.map((l) => [l.kind, l.key, l.persona, l.channel]), [
    ['aie', 'TC-a1', undefined, 'dm-marta'],
    ['change', 'FB-004', 'tomek', 'fb-004'],
    ['offer', 'hire', undefined, 'dm-hania'],
    ['gap', 'GC-001', 'kasia', 'dm-hania'],
    ['skills', 'SC-003', 'hania', 'sc-003'],
  ]);
  assert.deepEqual(q[0]!.pendingItems, ['i0']);
  assert.match(q[4]!.text, /1 of 2/);
});

const line = (o: Partial<QueueLine> = {}): QueueLine => ({ kind: 'aie', id: 'a1', key: 'TC-001', text: 't', channel: 'dm-marta', at: at(1), pendingItems: ['i0'], ...o });
const row = { persona: 'tomek' } as HealthRow;
const ctx = (o: Partial<Parameters<typeof healthKey>[1]> = {}): Parameters<typeof healthKey>[1] => ({ cursor: 0, lines: 2, rows: 3, onQueue: null, onRow: null, ...o });
const key = (k: string) => ({ key: k, typing: false, ctrl: false });

test('health keys: j/k clamp to the list, 1/2/3 pick windows, enter toggles a row', () => {
  assert.deepEqual(healthKey(key('j'), ctx({ cursor: 3 })), { type: 'move', to: 4 });
  assert.deepEqual(healthKey(key('j'), ctx({ cursor: 4 })), { type: 'move', to: 4 });
  assert.deepEqual(healthKey(key('k'), ctx({ cursor: 0 })), { type: 'move', to: 0 });
  assert.equal(healthKey(key('j'), ctx({ lines: 0, rows: 0 })), null);
  assert.deepEqual(healthKey(key('1'), ctx()), { type: 'window', window: '7d' });
  assert.deepEqual(healthKey(key('2'), ctx()), { type: 'window', window: '30d' });
  assert.deepEqual(healthKey(key('3'), ctx()), { type: 'window', window: 'all' });
  assert.deepEqual(healthKey(key('Enter'), ctx({ onRow: row })), { type: 'toggle' });
  assert.equal(healthKey(key('Enter'), ctx({ onQueue: line() })), null);
});

test('a and s act only on an AIE line with exactly one pending item; with more they report the count', () => {
  assert.deepEqual(healthKey(key('a'), ctx({ onQueue: line() })), { type: 'aie', action: 'apply', card: 'a1', item: 'i0' });
  assert.deepEqual(healthKey(key('s'), ctx({ onQueue: line() })), { type: 'aie', action: 'skip', card: 'a1', item: 'i0' });
  assert.deepEqual(healthKey(key('a'), ctx({ onQueue: line({ pendingItems: ['i0', 'i1', 'i2'] }) })), { type: 'many', count: 3 });
  assert.equal(healthKey(key('a'), ctx({ onQueue: line({ kind: 'gap', pendingItems: undefined }) })), null);
  assert.equal(healthKey(key('a'), ctx({ onRow: row })), null);
});

test("o opens the line's channel or the row's dm, p the row's profile, r a review of the row's persona", () => {
  assert.deepEqual(healthKey(key('o'), ctx({ onQueue: line({ channel: 'sc-003' }) })), { type: 'open', channel: 'sc-003' });
  assert.deepEqual(healthKey(key('o'), ctx({ onRow: row })), { type: 'open', channel: 'dm-tomek' });
  assert.deepEqual(healthKey(key('p'), ctx({ onRow: row })), { type: 'profile', persona: 'tomek' });
  assert.deepEqual(healthKey(key('r'), ctx({ onRow: row })), { type: 'review', persona: 'tomek' });
  assert.equal(healthKey(key('r'), ctx({ onQueue: line() })), null);
});

test('no health key fires while typing or with ctrl held', () => {
  for (const k of ['j', 'a', 'r', '1', 'Enter', 'o']) {
    assert.equal(healthKey({ key: k, typing: true, ctrl: false }, ctx({ onRow: row, onQueue: line() })), null);
    assert.equal(healthKey({ key: k, typing: false, ctrl: true }, ctx({ onRow: row, onQueue: line() })), null);
  }
});

test('the review text names the persona, and the AI Engineer is found by role', () => {
  assert.equal(reviewText('tomek'), 'Review @tomek: memory (agreements) and tuning (stats in Team Health).');
  const p = (id: string, role: string) => ({ id, role }) as PersonaView;
  assert.equal(aiEngineer([p('ada', 'Architect'), p('marta', 'AI Engineer')])!.id, 'marta');
  assert.equal(aiEngineer([p('ada', 'Architect')]), undefined);
});

test("o's focus is the message that carries the card, empty when it is not loaded", () => {
  const m = (id: string, o: object) => ({ id, channel: 'dm-hania', author: 'hania', kind: 'gap' as const, text: '', at: at(1), ...o });
  const s = state({ messages: { 'dm-hania': [m('m1', { offerGroup: 'o1' }), m('m2', { gapCardId: 'g1' })] } });
  assert.equal(cardMessageId(s, line({ kind: 'gap', id: 'g1', channel: 'dm-hania' })), 'm2');
  assert.equal(cardMessageId(s, line({ kind: 'offer', id: 'o1', channel: 'dm-hania' })), 'm1');
  assert.equal(cardMessageId(s, line({ kind: 'aie', id: 'zz', channel: 'dm-marta' })), '');
});

test('the second key of a g chord (g s, g b, g i, g h) never acts in the health view', () => {
  for (const k of ['s', 'b', 'i', 'h', 'a', 'o']) {
    assert.equal(healthKey({ key: k, typing: false, ctrl: false, chord: true }, ctx({ onRow: row, onQueue: line() })), null);
  }
  assert.notEqual(healthKey({ key: 's', typing: false, ctrl: false, chord: false }, ctx({ onQueue: line() })), null);
});

test('a held key (auto-repeat) never applies, skips, sends a review or opens', () => {
  for (const k of ['a', 's', 'r', 'o']) {
    assert.equal(healthKey({ key: k, typing: false, ctrl: false, repeat: true }, ctx({ onRow: row, onQueue: line() })), null);
  }
  assert.deepEqual(healthKey({ key: 'j', typing: false, ctrl: false, repeat: true }, ctx()), { type: 'move', to: 1 });
});

test('the cursor follows its item when the list shifts, and stays in range when the item is gone', () => {
  assert.equal(cursorIndex(['q:new', 'q:a1', 'r:ada'], 'q:a1', 0), 1);
  assert.equal(cursorIndex(['q:a2', 'r:ada'], 'q:a1', 0), 0);
  assert.equal(cursorIndex(['r:ada'], 'q:a1', 5), 0);
  assert.equal(cursorIndex([], 'q:a1', 2), 0);
});

test('the health queue lists pending training and recruit cards; a, s and r do nothing on them', () => {
  const session = (id: string) => ({ id, key: id.toUpperCase(), persona: 'bartek', request: 'r', origin: 'developer' as const, hr: 'hania', rnd: 'rafal', aie: 'marta', toolReviews: [], status: 'proposed' as const, turnsUsed: 1, at: at(1) });
  const q = healthQueue(state({
    training: { 'tr-001': session('tr-001'), 'tr-002': session('tr-002') },
    trainingCards: {
      t1: { id: 't1', session: 'tr-001', persona: 'bartek', kind: 'training', duties: 'Reviews pull requests from the other developers and keeps notes on what they found.', extension: 'e', status: 'pending', at: at(2) },
      t2: { id: 't2', session: 'tr-002', persona: 'bartek', kind: 'recruit', reason: 'a reviewer role', role: 'Reviewer', team: 'engineering', status: 'pending', at: at(3) },
    },
  }));
  assert.deepEqual(q.map((l) => [l.kind, l.key, l.persona, l.channel]), [['training', 'TR-002', 'bartek', 'tr-002'], ['training', 'TR-001', 'bartek', 'tr-001']]);
  assert.equal(q[0]!.text, 'recruit instead: a reviewer role');
  assert.equal(q[1]!.text, `training: ${'Reviews pull requests from the other developers and keeps notes on what they found.'.slice(0, 80)}`);
  for (const key of ['a', 's', 'r']) assert.equal(healthKey({ key, typing: false, ctrl: false }, ctx({ onQueue: q[1]! })), null, key);
  assert.deepEqual(healthKey({ key: 'o', typing: false, ctrl: false }, ctx({ onQueue: q[1]! })), { type: 'open', channel: 'tr-001' });
});

test('the health queue lists pending brainstorm cards; a, s and r do nothing on them', () => {
  const bs = { id: 'bs-001', key: 'BS-001', topic: 'Cache prices?', origin: 'developer' as const, outcome: { kind: 'ticket' as const }, lead: 'ola', techLead: 'tomek', members: ['ola', 'tomek', 'kasia'], suggested: [], phase: 'proposed' as const, ideas: {}, turnsUsed: 3, turnCap: 18, at: at(1) };
  const q = healthQueue(state({
    brainstorms: { 'bs-001': bs },
    brainstormCards: {
      o1: { id: 'o1', kind: 'outcome', channel: 'bs-001', session: 'bs-001', summary: 'Whether to cache prices per store or read them every time.', status: 'pending', at: at(3) },
      p1: { id: 'p1', kind: 'proposal', channel: 'gil-012', by: 'bartek', topic: 'Flaky tests', why: 'w', status: 'pending', at: at(2) },
    },
  }));
  assert.deepEqual(q.map((l) => [l.kind, l.key, l.persona, l.channel]), [['brainstorm', 'BS-001', 'ola', 'bs-001'], ['brainstorm', 'proposal', 'bartek', 'gil-012']]);
  assert.equal(q[0]!.text, 'outcome: Whether to cache prices per store or read them every time.');
  assert.equal(q[1]!.text, 'proposal: Flaky tests');
  for (const key of ['a', 's', 'r']) assert.equal(healthKey({ key, typing: false, ctrl: false }, ctx({ onQueue: q[0]! })), null, key);
  assert.deepEqual(healthKey({ key: 'o', typing: false, ctrl: false }, ctx({ onQueue: q[0]! })), { type: 'open', channel: 'bs-001' });
});
