import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPersonas } from '../src/personas.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { BrainstormStore } from '../src/state/brainstorm.ts';
import { statePaths } from '../src/state/paths.ts';
import { StatsStore } from '../src/state/stats.ts';
import { TicketStore } from '../src/state/tickets.ts';
import { BrainstormDesk } from '../src/team/brainstorm-desk.ts';
import { Conflict, type DeskHost } from '../src/team/ticket-router.ts';
import type { RouterDeps } from '../src/router.ts';
import type { Message, TeamEvent } from '../src/types.ts';

const REAL = fileURLToPath(new URL('../personas', import.meta.url));

/** The desk over temp copies of the persona files, a temp repo root and a temp ticket; turns are recorded, never run. */
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brainstorm-'));
  const p = statePaths(root);
  const personasDir = path.join(root, 'personas');
  fs.mkdirSync(personasDir, { recursive: true });
  for (const f of fs.readdirSync(REAL)) fs.copyFileSync(path.join(REAL, f), path.join(personasDir, f));
  const personas = loadPersonas(personasDir);
  const log = new ChannelLog(p.channelsDir);
  const brainstorm = new BrainstormStore({ sessions: path.join(root, 'bs', 'sessions.json'), cards: path.join(root, 'bs', 'cards.json') });
  const tickets = new TicketStore(p.ticketsFile);
  const events: TeamEvent[] = [];
  const turns: { persona: string; channel: string; input: string }[] = [];
  const answers: { ticket: string; text: string; replyTo: string }[] = [];
  const deps = {
    personas, log, brainstorm, tickets, personasDir, stats: new StatsStore(path.join(root, 'stats.json')), repoRoot: root,
    emit: (e: TeamEvent) => events.push(e),
  } as unknown as RouterDeps;
  const host: DeskHost = {
    deps,
    post: (m) => {
      const message = log.append(m);
      events.push({ type: 'message', message });
      return message;
    },
    enqueue: (persona, channel, input) => turns.push({ persona: persona.id, channel, input }),
    noteAgreement: () => {},
  };
  const desk = new BrainstormDesk(host, {
    answer: (ticket, text, replyTo) => {
      answers.push({ ticket, text, replyTo });
      return log.append({ channel: ticket, author: 'you', kind: 'text', text, replyTo });
    },
  });
  const ticket = tickets.open({ key: 'GIL-012', title: 'Price cache', openedBy: 'piotr', turnCap: 60 });
  return { desk, brainstorm, log, tickets, ticket, turns, events, answers, personas, root };
}
type S = ReturnType<typeof setup>;

const ask = (s: S, author = 'bartek', text = 'Should we cache prices per store?'): Message =>
  s.log.append({ channel: s.ticket.id, author, kind: 'team', type: 'question', to: 'you', blocking: true, text });
const option = (title: string, supporters: string[]) => ({ title, description: `${title} in full.`, pros: 'good', cons: 'bad', supporters });
const outcome = (over: Record<string, unknown> = {}) => ({
  summary: 'Whether to cache.', options: [option('Cache', ['ola']), option('No cache', ['tomek'])], recommended: 0, why: 'reads dominate', consensus: true, ...over,
});
const last = (s: S, channel: string): Message => s.log.list(channel).at(-1)!;
const pending = (s: S, kind: string) => s.brainstorm.pendingCards().find((c) => c.kind === kind)!;
const persona = (s: S, id: string) => s.personas.find((p) => p.id === id)!;

/** A developer-started session taken to the discussion with `extra` members and every member's ideas in. */
function toDiscussion(s: S, extra: string[] = ['kasia'], question?: Message) {
  const session = s.desk.start({ topic: 'Should GIL-012 cache prices?', ...(question ? { question: { ticket: s.ticket.id, message: question.id } } : {}) });
  assert.equal(s.desk.setLineup('ola', session.id, { members: extra, why: 'QA risk' }).ok, true);
  s.desk.decide(pending(s, 'lineup').id, 'confirm');
  for (const m of s.brainstorm.get(session.id)!.members) {
    assert.equal(s.desk.admit(persona(s, m), session.id), true);
    assert.equal(s.desk.submitIdeas(m, session.id, { ideas: [{ title: `${m} idea`, text: 'Text.' }] }).ok, true);
  }
  return s.brainstorm.get(session.id)!;
}

test('start needs a PO and a TechLead, and a PM for a ticket-kind session', () => {
  const s = setup();
  s.personas.splice(s.personas.findIndex((p) => p.role === 'TechLead'), 1);
  assert.throws(() => s.desk.start({ topic: 'T' }), (e) => e instanceof Conflict && e.message === 'hire a PO and a TechLead persona first');
  const t = setup();
  t.personas.splice(t.personas.findIndex((p) => p.role === 'PM'), 1);
  assert.throws(() => t.desk.start({ topic: 'T' }), (e) => e instanceof Conflict && e.message === 'hire a PM persona first');
});

test('start wakes the lead for the line-up', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'How should HR see its work?', context: 'HR has offers and cards.' });
  assert.deepEqual([session.id, session.lead, session.techLead, session.phase, session.outcome], ['bs-001', 'ola', 'tomek', 'lineup', { kind: 'ticket' }]);
  assert.deepEqual([s.log.list('bs-001')[0]!.author, s.log.list('bs-001')[0]!.to], ['you', 'ola']);
  assert.equal(s.turns.length, 1);
  assert.equal(s.turns[0]!.persona, 'ola');
  assert.match(s.turns[0]!.input, /^\[BS-001 · line-up\] Topic: How should HR see its work\?/);
  assert.match(s.turns[0]!.input, /Call set_lineup with up to 4 members besides you and Tomek\./);
});

test('start on a question binds the answer outcome; an answered or already brainstormed question is refused', () => {
  const s = setup();
  const q = ask(s);
  const session = s.desk.start({ topic: 'Cache?', question: { ticket: s.ticket.id, message: q.id } });
  assert.deepEqual(session.outcome, { kind: 'answer', ticket: s.ticket.id, question: q.id, asker: 'bartek' });
  assert.throws(() => s.desk.start({ topic: 'Again', question: { ticket: s.ticket.id, message: q.id } }), (e) => e instanceof Conflict && /already has brainstorm BS-001/.test(e.message));
  const q2 = ask(s, 'bartek', 'Another?');
  s.log.append({ channel: s.ticket.id, author: 'you', kind: 'text', text: 'No.', replyTo: q2.id });
  assert.throws(() => s.desk.start({ topic: 'Late', question: { ticket: s.ticket.id, message: q2.id } }), Conflict);
});

test('propose from a ticket needs the proposer\'s own open question; from a DM it may not carry one', () => {
  const s = setup();
  const noQ = s.desk.propose('bartek', s.ticket.id, { topic: 'Cache?', why: 'several views' });
  assert.deepEqual(noQ, { ok: false, status: 400, error: 'ask the developer first, then propose a brainstorm on that question' });
  const theirs = ask(s, 'kasia', 'Test plan?');
  const r = s.desk.propose('bartek', s.ticket.id, { topic: 'Cache?', why: 'several views', question: theirs.id });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /is not your open question to the developer/);
  const dm = s.desk.propose('kasia', 'dm-kasia', { topic: 'Flaky tests', why: 'recurring', question: theirs.id });
  assert.equal(dm.ok, false);
  assert.equal(s.desk.propose('kasia', 'dm-bartek', { topic: 'x', why: 'y' }).ok, false);
});

test('a second proposal in the same ticket supersedes the first; start opens the session and says so in the ticket', () => {
  const s = setup();
  const q = ask(s);
  const first = s.desk.propose('bartek', s.ticket.id, { topic: 'Cache?', why: 'several views', question: q.id, members: ['kasia'] });
  const second = s.desk.propose('bartek', s.ticket.id, { topic: 'Cache prices?', why: 'several views', question: q.id });
  assert.equal(first.ok && second.ok, true);
  assert.equal(s.brainstorm.card((first as { card: { id: string } }).card.id)?.status, 'superseded');
  assert.equal(last(s, s.ticket.id).kind, 'brainstorm');
  const started = s.desk.decide((second as { card: { id: string } }).card.id, 'start');
  assert.equal(started.session, 'bs-001');
  const session = s.brainstorm.get('bs-001')!;
  assert.deepEqual([session.origin, session.proposedBy, session.source, session.outcome.kind], ['question', 'bartek', s.ticket.id, 'answer']);
  assert.equal(last(s, s.ticket.id).text, 'Brainstorm BS-001 started on this question.');
});

test('decline closes a proposal card and says so in its channel', () => {
  const s = setup();
  const r = s.desk.propose('kasia', 'dm-kasia', { topic: 'Flaky tests', why: 'recurring', members: ['bartek'] });
  assert.equal(r.ok, true);
  const card = s.desk.decide((r as { card: { id: string } }).card.id, 'decline');
  assert.equal(card.status, 'declined');
  assert.equal(last(s, 'dm-kasia').text, 'Brainstorm declined.');
  assert.equal(s.brainstorm.all().length, 0);
});

test('only the lead sets the line-up; confirm sets members, the cap and wakes every member for ideas', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  assert.equal(s.desk.setLineup('tomek', session.id, { members: ['kasia'], why: 'w' }).ok, false);
  assert.equal(s.desk.setLineup('ola', session.id, { members: ['kasia'], why: 'QA risk' }).ok, true);
  s.turns.length = 0;
  s.desk.decide(pending(s, 'lineup').id, 'confirm');
  const after = s.brainstorm.get(session.id)!;
  assert.deepEqual([after.members, after.turnCap, after.phase], [['ola', 'tomek', 'kasia'], 18, 'ideas']);
  assert.deepEqual(s.turns.map((t) => t.persona), ['ola', 'tomek', 'kasia']);
  assert.match(s.turns[0]!.input, /^\[BS-001 · ideas\] Topic: T/);
});

test('confirm with members replaces the lead\'s line-up', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  s.desk.setLineup('ola', session.id, { members: ['kasia'], why: 'QA risk' });
  s.desk.decide(pending(s, 'lineup').id, 'confirm', { members: ['ada', 'bartek'] });
  assert.deepEqual(s.brainstorm.get(session.id)!.members, ['ola', 'tomek', 'ada', 'bartek']);
});

test('ideas stay hidden: posting is refused and nothing shows before the reveal; a turn without ideas passes', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  s.desk.setLineup('ola', session.id, { members: ['kasia'], why: 'QA risk' });
  s.desk.decide(pending(s, 'lineup').id, 'confirm');
  const post = s.desk.postTeam('kasia', session.id, { type: 'proposal', to: 'ola', text: 'Mine first' });
  assert.deepEqual(post, { ok: false, status: 403, error: 'submit_ideas first; the discussion starts when every member\'s ideas are in' });
  s.desk.admit(persona(s, 'tomek'), session.id);
  assert.equal(s.desk.submitIdeas('tomek', session.id, { ideas: [{ title: 'SECRET-IDEA', text: 'Cache in Redis.' }] }).ok, true);
  assert.equal(s.desk.submitIdeas('tomek', session.id, { ideas: [] }).ok, false);
  assert.ok(!s.log.list(session.id).some((m) => m.text.includes('SECRET-IDEA')));
  s.desk.admit(persona(s, 'kasia'), session.id);
  s.desk.turnEnded('kasia', session.id);
  assert.equal(s.brainstorm.get(session.id)!.ideas.kasia, 'passed');
  assert.ok(!s.log.list(session.id).some((m) => m.text.includes('SECRET-IDEA')));
  s.turns.length = 0;
  s.desk.admit(persona(s, 'ola'), session.id);
  s.desk.submitIdeas('ola', session.id, { ideas: [{ title: 'Inbox', text: 'One per team.' }] });
  const reveal = s.log.list(session.id).filter((m) => m.text.startsWith('Ideas from the round:'));
  assert.equal(reveal.length, 1);
  assert.match(reveal[0]!.text, /SECRET-IDEA/);
  assert.match(reveal[0]!.text, /^Kasia: passed$/m);
  assert.ok(!reveal[0]!.text.includes("**"));
  assert.equal(s.brainstorm.get(session.id)!.phase, 'discussion');
  assert.deepEqual(s.turns.map((t) => t.persona), ['ola']);
  assert.match(s.turns[0]!.input, /^\[BS-001 · discussion\] All ideas are in\./);
});

test('a turn that started before the ideas round does not pass the member', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  s.desk.admit(persona(s, 'ola'), session.id);
  s.desk.setLineup('ola', session.id, { members: [], why: 'small' });
  s.desk.decide(pending(s, 'lineup').id, 'confirm');
  s.desk.turnEnded('ola', session.id); // the line-up turn ends after the developer confirmed
  assert.equal(s.brainstorm.get(session.id)!.ideas.ola, undefined);
});

test('in the discussion only the lead addresses the developer, and the developer reaches the lead', () => {
  const s = setup();
  const session = toDiscussion(s);
  const kasia = s.desk.postTeam('kasia', session.id, { type: 'question', to: 'you', blocking: true, text: 'Budget?' });
  assert.deepEqual(kasia, { ok: false, status: 403, error: 'ask Ola; the lead talks to the developer' });
  const ola = s.desk.postTeam('ola', session.id, { type: 'question', to: 'you', blocking: true, text: 'Budget?' });
  assert.equal(ola.ok, true);
  s.turns.length = 0;
  s.desk.developerMessage(session, '@kasia under 100 ms');
  assert.deepEqual(s.turns.map((t) => t.persona), ['ola']);
});

test('accept on a ticket card writes the note, sends the PM the option and closes the session', () => {
  const s = setup();
  const session = toDiscussion(s);
  assert.equal(s.desk.proposeOutcome('ola', session.id, outcome()).ok, true);
  s.turns.length = 0;
  const done = s.desk.decide(pending(s, 'outcome').id, 'accept', { option: 1 });
  assert.deepEqual([done.status, done.chosen], ['accepted', 1]);
  const note = path.join(s.root, 'Docs/Brainstorms/BS-001-should-gil-012-cache-prices.md');
  assert.match(fs.readFileSync(note, 'utf8'), /Accepted: No cache/);
  assert.equal(s.turns.length, 1);
  assert.deepEqual([s.turns[0]!.persona, s.turns[0]!.channel], ['piotr', 'dm-piotr']);
  assert.match(s.turns[0]!.input, /^\[BS-001 · ticket\] The developer accepted an option from brainstorm BS-001: No cache: No cache in full\. Pros: good Cons: bad/);
  assert.match(s.turns[0]!.input, /Open a ticket for it with open_ticket and start it as usual\./);
  assert.ok(s.log.list(session.id).some((m) => m.text === 'Docs/Brainstorms/BS-001-should-gil-012-cache-prices.md written; commit it.'));
  assert.equal(last(s, session.id).text, 'Sent to Piotr: open a ticket from BS-001.');
  assert.equal(s.brainstorm.get(session.id)!.phase, 'closed');
});

test('accept on an answer card answers the bound question', () => {
  const s = setup();
  const q = ask(s);
  const session = toDiscussion(s, [], q);
  s.desk.proposeOutcome('ola', session.id, outcome());
  s.desk.decide(pending(s, 'outcome').id, 'accept');
  assert.equal(s.answers.length, 1);
  assert.deepEqual([s.answers[0]!.ticket, s.answers[0]!.replyTo], [s.ticket.id, q.id]);
  assert.match(s.answers[0]!.text, /^Answer from BS-001 \(Cache\): Cache: Cache in full\. Pros: good Cons: bad Note: Docs\/Brainstorms\/BS-001-/);
});

test('drop writes the note with the decision dropped and closes the session', () => {
  const s = setup();
  const session = toDiscussion(s);
  s.desk.proposeOutcome('ola', session.id, outcome({ consensus: false, dissent: 'Tomek prefers fresh reads' }));
  s.desk.decide(pending(s, 'outcome').id, 'drop');
  const note = fs.readFileSync(path.join(s.root, 'Docs/Brainstorms/BS-001-should-gil-012-cache-prices.md'), 'utf8');
  assert.match(note, /Dropped \(/);
  assert.equal(s.turns.filter((t) => t.persona === 'piotr').length, 0);
  assert.equal(s.brainstorm.get(session.id)!.phase, 'closed');
});

test('answering the bound question by hand closes the session and the pending card cannot be accepted', () => {
  const s = setup();
  const q = ask(s);
  const session = toDiscussion(s, [], q);
  s.desk.proposeOutcome('ola', session.id, outcome());
  const card = pending(s, 'outcome');
  s.log.append({ channel: s.ticket.id, author: 'you', kind: 'text', text: 'Cache it.', replyTo: q.id });
  s.desk.questionAnswered(s.ticket.id, q.id);
  const after = s.brainstorm.get(session.id)!;
  assert.deepEqual([after.phase, after.closedReason], ['closed', 'No outcome: the question was answered by hand']);
  assert.equal(s.brainstorm.card(card.id)?.status, 'superseded');
  assert.throws(() => s.desk.decide(card.id, 'accept'), Conflict);
});

test('accept is refused when the question was answered without the hook', () => {
  const s = setup();
  const q = ask(s);
  const session = toDiscussion(s, [], q);
  s.desk.proposeOutcome('ola', session.id, outcome());
  s.log.append({ channel: s.ticket.id, author: 'you', kind: 'text', text: 'Cache it.', replyTo: q.id });
  assert.throws(() => s.desk.decide(pending(s, 'outcome').id, 'accept'), (e) => e instanceof Conflict && e.message === 'the question was already answered; drop the card');
  assert.equal(fs.existsSync(path.join(s.root, 'Docs/Brainstorms')), false);
});

test('the lead cannot close with a card pending; the developer can close in any phase', () => {
  const s = setup();
  const session = toDiscussion(s);
  s.desk.proposeOutcome('ola', session.id, outcome());
  assert.equal(s.desk.close('ola', session.id, 'nothing useful').ok, false);
  const closed = s.desk.closeByDeveloper(session.id);
  assert.equal(closed.phase, 'closed');
  assert.equal(s.brainstorm.pendingCards().length, 0);
  const t = setup();
  const lineup = t.desk.start({ topic: 'T' });
  assert.equal(t.desk.closeByDeveloper(lineup.id).phase, 'closed');
});

test('the turn pool: the last turn is the lead\'s, and at the cap with no card the session closes', () => {
  const s = setup();
  const session = toDiscussion(s, []); // two members: cap 12, two turns used by the ideas round
  for (let i = s.brainstorm.get(session.id)!.turnsUsed; i < 11; i++) s.desk.countTurn(session.id);
  assert.equal(s.desk.admit(persona(s, 'tomek'), session.id), false);
  assert.equal(s.desk.admit(persona(s, 'ola'), session.id), true);
  s.desk.countTurn(session.id);
  assert.equal(s.desk.admit(persona(s, 'ola'), session.id), false);
  const after = s.brainstorm.get(session.id)!;
  assert.deepEqual([after.phase, after.closedReason], ['closed', 'No outcome: turn cap reached']);
});

test('admit follows the phase: line-up lead only, ideas only members without ideas', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  assert.equal(s.desk.admit(persona(s, 'tomek'), session.id), false);
  assert.equal(s.desk.admit(persona(s, 'ola'), session.id), true);
  s.desk.setLineup('ola', session.id, { members: [], why: 'small' });
  s.desk.decide(pending(s, 'lineup').id, 'confirm');
  s.desk.submitIdeas('tomek', session.id, { ideas: [] });
  assert.equal(s.desk.admit(persona(s, 'tomek'), session.id), false);
  assert.equal(s.desk.canRead('tomek', session.id), true);
  assert.equal(s.desk.canRead('kasia', session.id), false);
});

// ---- final review fixes ----

test('confirm leaves out a member who is no longer hired, so the ideas round can complete', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  s.desk.setLineup('ola', session.id, { members: ['kasia'], why: 'QA risk' });
  s.personas.splice(s.personas.findIndex((p) => p.id === 'kasia'), 1);
  s.desk.decide(pending(s, 'lineup').id, 'confirm');
  assert.deepEqual(s.brainstorm.get(session.id)!.members, ['ola', 'tomek']);
  for (const m of ['ola', 'tomek']) {
    s.desk.admit(persona(s, m), session.id);
    s.desk.submitIdeas(m, session.id, { ideas: [] });
  }
  assert.equal(s.brainstorm.get(session.id)!.phase, 'discussion');
});

test('a member refused in the ideas round passes, so the round still completes', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  s.desk.setLineup('ola', session.id, { members: [], why: 'small' });
  s.desk.decide(pending(s, 'lineup').id, 'confirm'); // cap 12
  for (let i = 0; i < 11; i++) s.desk.countTurn(session.id);
  s.desk.admit(persona(s, 'ola'), session.id);
  s.desk.submitIdeas('ola', session.id, { ideas: [{ title: 'Inbox', text: 'One per team.' }] });
  assert.equal(s.desk.admit(persona(s, 'tomek'), session.id), false); // the last turn is the lead's
  const after = s.brainstorm.get(session.id)!;
  assert.equal(after.ideas.tomek, 'passed');
  assert.equal(after.phase, 'discussion');
});

test('a developer message during the ideas round is refused instead of lost', () => {
  const s = setup();
  const session = s.desk.start({ topic: 'T' });
  s.desk.setLineup('ola', session.id, { members: [], why: 'small' });
  s.desk.decide(pending(s, 'lineup').id, 'confirm');
  assert.throws(() => s.desk.developerMessage(s.brainstorm.get(session.id)!, 'one more thing'),
    (e) => e instanceof Conflict && e.message === 'BS-001 is in its ideas round; write to Ola when the discussion starts');
});
