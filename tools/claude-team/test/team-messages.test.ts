import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTeamMessage, renderForInput, WORD_LIMIT } from '../src/team/messages.ts';
import type { Message, Persona, Ticket } from '../src/types.ts';

const persona = (id: string, name: string, role: string): Persona => ({
  id, name, role, model: 'sonnet', effort: 'medium', tools: [], uses: [],
  traits: { plan: 'none', selfReview: 'none', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 5, maxActiveTickets: 5 },
  compactFocus: { keep: [], drop: [] }, character: '', duties: '', file: `${id}.md`,
});
const a = persona('a', 'Ala', 'PM');
const b = persona('b', 'Bob', 'Developer');
const personas = [a, b];
const ticket: Ticket = { id: 'gil-006', key: 'GIL-006', title: 't', openedBy: 'a', at: '', status: 'open', members: ['a', 'b'], turnsUsed: 0, turnCap: 60 };
const ctx = (author: Persona, channelLog: Message[] = []) => ({ author, ticket, personas, channelLog });
const words = (n: number) => Array.from({ length: n }, () => 'w').join(' ');
const msg = (o: Partial<Message> & { id: string }): Message =>
  ({ channel: 'gil-006', author: 'a', kind: 'team', text: 't', at: '', ...o });

test('accepts each valid type', () => {
  const cases: unknown[] = [
    { type: 'question', to: 'b', text: 'q?', blocking: true, options: ['x', 'y'] },
    { type: 'question', to: 'you', text: 'q?', blocking: false },
    { type: 'handoff', to: 'b', text: 'go', ref: 'Docs/x.md', open: 'one\ntwo' },
    { type: 'proposal', text: 'p', why: 'because', rejected: 'other' },
    { type: 'decision', text: 'd', why: 'because' },
    { type: 'status', text: 's' },
  ];
  for (const c of cases) {
    const r = validateTeamMessage(c, ctx(a));
    assert.equal(r.ok, true, JSON.stringify(r));
    if (r.ok) {
      assert.equal(r.message.kind, 'team');
      assert.equal(r.message.author, 'a');
      assert.equal(r.message.channel, 'gil-006');
    }
  }
  const ans = validateTeamMessage({ type: 'answer', replyTo: 'q1', text: 'yes' }, ctx(b, [msg({ id: 'q1', type: 'question', to: 'b' })]));
  assert.ok(ans.ok);
  if (ans.ok) { assert.equal(ans.message.to, 'a'); assert.equal(ans.message.thread, 'q1'); }
});

test('ignores backend-owned fields', () => {
  const r = validateTeamMessage({ type: 'status', text: 's', author: 'x', channel: 'z', kind: 'text', thread: 't', escalatedFrom: 'q', extra: 1 }, ctx(a));
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.message.author, 'a');
    assert.equal(r.message.kind, 'team');
    assert.equal(r.message.thread, undefined);
    assert.equal(r.message.escalatedFrom, undefined);
    assert.equal('extra' in r.message, false);
  }
});

test('rejects unknown type with the exact message', () => {
  assert.deepEqual(validateTeamMessage({ type: 'ack', text: 'k' }, ctx(a)),
    { ok: false, error: 'unknown type "ack"; use question, answer, handoff, proposal, decision or status' });
  assert.equal(validateTeamMessage('nope', ctx(a)).ok, false);
});

test('rejects missing field', () => {
  assert.deepEqual(validateTeamMessage({ type: 'handoff', to: 'b', text: 'go' }, ctx(a)), { ok: false, error: 'handoff needs ref' });
  assert.deepEqual(validateTeamMessage({ type: 'question', to: 'b', text: 'q' }, ctx(a)), { ok: false, error: 'question needs blocking' });
  assert.deepEqual(validateTeamMessage({ type: 'decision', text: 'd' }, ctx(a)), { ok: false, error: 'decision needs why' });
  assert.deepEqual(validateTeamMessage({ type: 'status', text: '  ' }, ctx(a)), { ok: false, error: 'status needs text' });
});

test('rejects unknown addressee and self-address', () => {
  assert.deepEqual(validateTeamMessage({ type: 'question', to: 'zed', text: 'q', blocking: true }, ctx(a)), { ok: false, error: 'unknown addressee "zed"; use one of: a, b, you' });
  assert.deepEqual(validateTeamMessage({ type: 'handoff', to: 'you', text: 'q', ref: 'r' }, ctx(a)), { ok: false, error: 'unknown addressee "you"; use one of: a, b' });
  const self = validateTeamMessage({ type: 'question', to: 'a', text: 'q', blocking: true }, ctx(a));
  assert.equal(self.ok, false);
});

test('single line and options rules', () => {
  assert.deepEqual(validateTeamMessage({ type: 'decision', text: 'd', why: 'a\nb' }, ctx(a)), { ok: false, error: 'why must be a single line' });
  assert.deepEqual(validateTeamMessage({ type: 'handoff', to: 'b', text: 'd', ref: 'a\nb' }, ctx(a)), { ok: false, error: 'ref must be a single line' });
  assert.deepEqual(validateTeamMessage({ type: 'question', to: 'b', text: 'q', blocking: true, options: ['a\nb'] }, ctx(a)), { ok: false, error: 'options must be a single line' });
  assert.equal(validateTeamMessage({ type: 'question', to: 'b', text: 'q', blocking: true, options: [] }, ctx(a)).ok, false);
  assert.equal(validateTeamMessage({ type: 'question', to: 'b', text: 'q', blocking: true, options: ['1', '2', '3', '4', '5'] }, ctx(a)).ok, false);
  assert.equal(validateTeamMessage({ type: 'question', to: 'b', text: 'q', blocking: true, options: ['x'.repeat(41)] }, ctx(a)).ok, false);
  assert.equal(validateTeamMessage({ type: 'question', to: 'b', text: 'q', blocking: true, options: ['x'.repeat(40)] }, ctx(a)).ok, true);
});

test('rejects 151 words with the exact message', () => {
  assert.equal(WORD_LIMIT, 150);
  assert.deepEqual(validateTeamMessage({ type: 'status', text: words(151) }, ctx(a)),
    { ok: false, error: 'message has 151 words; the limit is 150 — shorten it and point at files instead of quoting them' });
  assert.deepEqual(validateTeamMessage({ type: 'decision', text: words(100), why: words(51) }, ctx(a)),
    { ok: false, error: 'message has 151 words; the limit is 150 — shorten it and point at files instead of quoting them' });
});

test('accepts 150 words', () => {
  assert.equal(validateTeamMessage({ type: 'status', text: words(150) }, ctx(a)).ok, true);
});

test('answer to a non-question is rejected', () => {
  const log = [msg({ id: 'h1', type: 'handoff', to: 'b' })];
  assert.equal(validateTeamMessage({ type: 'answer', replyTo: 'h1', text: 'x' }, ctx(b, log)).ok, false);
  assert.equal(validateTeamMessage({ type: 'answer', replyTo: 'nope', text: 'x' }, ctx(b, log)).ok, false);
  assert.deepEqual(validateTeamMessage({ type: 'answer', text: 'x' }, ctx(b, log)), { ok: false, error: 'answer needs replyTo' });
});

test('only the addressee may answer', () => {
  const log = [msg({ id: 'q1', type: 'question', to: 'b' })];
  assert.deepEqual(validateTeamMessage({ type: 'answer', replyTo: 'q1', text: 'x' }, ctx(a, log)), { ok: false, error: 'only Bob can answer this question' });
});

test('third question in a thread escalates to the developer', () => {
  const q = (id: string, replyTo?: string, thread?: string) => msg({ id, type: 'question', author: 'a', to: 'b', replyTo, thread });
  const ans = (id: string, replyTo: string) => msg({ id, type: 'answer', author: 'b', to: 'a', replyTo, thread: 'q1' });
  const log = [q('q1'), ans('a1', 'q1'), q('q2', 'a1', 'q1'), ans('a2', 'q2')];
  const second = validateTeamMessage({ type: 'question', to: 'b', text: 'more', blocking: true, replyTo: 'a1' }, ctx(a, log.slice(0, 2)));
  assert.ok(second.ok);
  if (second.ok) { assert.equal(second.message.to, 'b'); assert.equal(second.message.escalatedFrom, undefined); assert.equal(second.message.thread, 'q1'); }
  const third = validateTeamMessage({ type: 'question', to: 'b', text: 'again', blocking: true, replyTo: 'a2' }, ctx(a, log));
  assert.ok(third.ok);
  if (third.ok) { assert.equal(third.message.to, 'you'); assert.equal(third.message.escalatedFrom, 'b'); assert.equal(third.message.thread, 'q1'); }
});

test('renders handoff for the addressee input', () => {
  const m = msg({ id: 'h', type: 'handoff', author: 'a', to: 'b', text: 'Spec is ready.', ref: 'Docs/Specs/GIL-006/spec.md', open: 'naming' });
  assert.equal(renderForInput(m, { personas, ticket }),
    '[GIL-006 · id h · from Ala (PM) · handoff]\nSpec is ready.\nref: Docs/Specs/GIL-006/spec.md\nopen: naming');
});

test('renders question with options and reply context', () => {
  const qm = msg({ id: 'q1', type: 'question', text: 'Which?' });
  const m = msg({ id: 'a1', type: 'answer', author: 'b', text: 'First.', replyTo: 'q1' });
  assert.equal(renderForInput(m, { personas, ticket, question: qm }),
    '[GIL-006 · id a1 · from Bob (Developer) · answer]\nFirst.\nin reply to: "Which?"');
  const q = msg({ id: 'q2', type: 'question', text: 'Pick', blocking: true, options: ['x', 'y'] });
  assert.equal(renderForInput(q, { personas, ticket }),
    '[GIL-006 · id q2 · from Ala (PM) · question]\nPick\nblocking: yes\noptions: x | y');
});

test('renders developer message and developer answer', () => {
  const dev = msg({ id: 'd1', author: 'you', kind: 'text', text: 'Go ahead.' });
  assert.equal(renderForInput(dev, { personas, ticket }), '[GIL-006 · id d1 · from the developer]\nGo ahead.');
  const qm = msg({ id: 'q1', type: 'question', text: 'q'.repeat(100) });
  const ans = msg({ id: 'd2', author: 'you', kind: 'text', text: 'Option 2', replyTo: 'q1' });
  assert.equal(renderForInput(ans, { personas, ticket, question: qm }),
    `[GIL-006 · id d2 · the developer answered your question "${'q'.repeat(80)}"]\nOption 2`);
});

test('proposal and decision accept an optional persona addressee', () => {
  for (const type of ['proposal', 'decision'] as const) {
    const plain = validateTeamMessage({ type, text: 'd', why: 'w' }, ctx(a));
    assert.ok(plain.ok);
    if (plain.ok) assert.equal(plain.message.to, undefined);
    const to = validateTeamMessage({ type, to: 'b', text: 'd', why: 'w' }, ctx(a));
    assert.ok(to.ok);
    if (to.ok) assert.equal(to.message.to, 'b');
    assert.deepEqual(validateTeamMessage({ type, to: 'a', text: 'd', why: 'w' }, ctx(a)), { ok: false, error: `a ${type} cannot be addressed to yourself` });
    assert.equal(validateTeamMessage({ type, to: 'you', text: 'd', why: 'w' }, ctx(a)).ok, false);
    assert.equal(validateTeamMessage({ type, to: 'zed', text: 'd', why: 'w' }, ctx(a)).ok, false);
  }
  // A status never carries an addressee.
  const st = validateTeamMessage({ type: 'status', to: 'b', text: 's' }, ctx(a));
  assert.ok(st.ok);
  if (st.ok) assert.equal(st.message.to, undefined);
});
