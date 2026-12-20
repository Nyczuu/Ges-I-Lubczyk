import { BRAINSTORM_MAX_EXTRA, validateIdeas, validateLineup, validateOutcome } from '../brainstorm/card.ts';
import { notePath, optionText, renderNote, writeNote } from '../brainstorm/note.ts';
import { AlreadyDecided, NotFound } from '../state/agreements.ts';
import { BRAINSTORM_TURNS_PER_MEMBER } from '../state/brainstorm.ts';
import type { RouterDeps } from '../router.ts';
import type { BrainstormCard, BrainstormSession, Message, Persona, Ticket } from '../types.ts';
import { deliverTeamMessage, openQuestionFor } from './delivery.ts';
import { renderForInput, validateTeamMessage } from './messages.ts';
import { isOpenQuestionToYou, isQuestionToYou } from './questions.ts';
import { BadRequest, Conflict, type DeskHost, type PostTeamResult } from './ticket-router.ts';

export { BRAINSTORM_MAX_EXTRA, BRAINSTORM_TURNS_PER_MEMBER };

const MAX_TOPIC = 300;
const MAX_CONTEXT = 2000;
const MAX_WHY = 500;
const MAX_LINE = 300;
const CARD_TURN_LIMIT = 'Turn limit reached; decide the outcome card.';

type Failure = { ok: false; status: 400 | 403; error: string };
export type BrainstormCardResult = { ok: true; card: BrainstormCard } | Failure;
export type BrainstormSessionResult = { ok: true; session: BrainstormSession } | Failure;

export const isLiveBrainstorm = (s: BrainstormSession): boolean => s.phase !== 'closed';
const singleLine = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && !/[\r\n]/.test(v) && v.trim().length <= max;

function asFailure(e: unknown): Failure {
  if (e instanceof BadRequest) return { ok: false, status: 400, error: e.message };
  throw e;
}

/**
 * Team brainstorms (`bs-NNN` channels): the PO leads, the TechLead and up to four chosen personas take part. A hidden
 * ideas round comes before the discussion, and the session ends in an outcome card: a new ticket through the PM, or
 * the answer to one open question in a ticket.
 */
export class BrainstormDesk {
  private host: DeskHost;
  private answer: (ticket: string, text: string, replyTo: string) => Message;
  /** `<session>:<persona>` for turns admitted in the ideas round: only those can end as a pass. */
  private ideasTurns = new Set<string>();

  constructor(host: DeskHost, o: { answer: (ticket: string, text: string, replyTo: string) => Message }) {
    this.host = host;
    this.answer = o.answer;
  }

  private get d(): RouterDeps {
    return this.host.deps;
  }

  private persona(id: string): Persona | undefined {
    return this.d.personas.find((p) => p.id === id);
  }

  private name(id: string): string {
    return this.persona(id)?.name ?? id;
  }

  private names(ids: string[]): string {
    return ids.map((id) => this.name(id)).join(', ');
  }

  private role(role: string): Persona | undefined {
    return this.d.personas.find((p) => p.role === role);
  }

  private emit(o: { session?: BrainstormSession; card?: BrainstormCard; superseded?: BrainstormCard[] }): void {
    this.d.emit({
      type: 'brainstorm', ...(o.session ? { session: o.session } : {}), ...(o.card ? { card: o.card } : {}),
      ...(o.superseded && o.superseded.length > 0 ? { superseded: o.superseded } : {}),
    });
  }

  private existing(id: string): BrainstormSession {
    const s = this.d.brainstorm.get(id);
    if (!s) throw new NotFound(id);
    return s;
  }

  private inSession(s: BrainstormSession, id: string): boolean {
    return s.members.includes(id);
  }

  /** The session as a ticket, only so the ticket-channel validator and renderer can be reused. */
  private asTicket(s: BrainstormSession): Ticket {
    return {
      id: s.id, key: s.key, title: `Brainstorm: ${s.topic}`, openedBy: s.lead, at: s.at,
      status: 'open', members: s.members, turnsUsed: s.turnsUsed, turnCap: s.turnCap,
    };
  }

  /** The open persona question `message` in ticket `ticket`; throws `Conflict` when it is not one. */
  private openQuestion(ticket: string, message: string): Message {
    if (!this.d.tickets.get(ticket)) throw new NotFound(ticket);
    const log = this.d.log.list(ticket);
    const q = log.find((m) => m.id === message);
    if (!q || !isQuestionToYou(q) || q.author === 'system' || !this.persona(q.author) || !isOpenQuestionToYou(q, log)) {
      throw new Conflict(`${message} is not an open question to the developer in ${ticket}`);
    }
    return q;
  }

  private boundTo(ticket: string, question: string): BrainstormSession | undefined {
    return this.d.brainstorm.all().find((s) => isLiveBrainstorm(s) && s.outcome.kind === 'answer' && s.outcome.ticket === ticket && s.outcome.question === question);
  }

  /** Every check a new session needs, and the session itself; wakes the lead for the line-up. */
  private openSession(o: {
    topic: string; context?: string; origin: BrainstormSession['origin']; proposedBy?: string; source?: string;
    question?: { ticket: string; message: string }; suggested?: string[];
  }): BrainstormSession {
    const topic = typeof o.topic === 'string' ? o.topic.trim() : '';
    if (topic.length < 1 || topic.length > MAX_TOPIC) throw new BadRequest(`topic must be 1 to ${MAX_TOPIC} characters`);
    const context = typeof o.context === 'string' && o.context.trim() !== '' ? o.context.trim() : undefined;
    if (o.context !== undefined && typeof o.context !== 'string') throw new BadRequest('context must be text');
    if (context && context.length > MAX_CONTEXT) throw new BadRequest(`context must be at most ${MAX_CONTEXT} characters`);
    const lead = this.role('PO');
    const techLead = this.role('TechLead');
    if (!lead || !techLead) throw new Conflict('hire a PO and a TechLead persona first');
    let outcome: BrainstormSession['outcome'] = { kind: 'ticket' };
    if (o.question) {
      const q = this.openQuestion(o.question.ticket, o.question.message);
      const bound = this.boundTo(o.question.ticket, q.id);
      if (bound) throw new Conflict(`${q.id} already has brainstorm ${bound.key}`);
      outcome = { kind: 'answer', ticket: o.question.ticket, question: q.id, asker: q.author };
    } else if (!this.role('PM')) {
      throw new Conflict('hire a PM persona first');
    }
    const suggested = (o.suggested ?? []).filter((id) => this.persona(id) && id !== lead.id && id !== techLead.id);
    const session = this.d.brainstorm.open({
      topic, origin: o.origin, outcome, lead: lead.id, techLead: techLead.id, suggested,
      ...(context ? { context } : {}), ...(o.proposedBy ? { proposedBy: o.proposedBy } : {}), ...(o.source ? { source: o.source } : {}),
    });
    this.emit({ session });
    this.host.post(o.origin === 'developer'
      ? { channel: session.id, author: 'you', kind: 'text', text: context ? `${topic}\n\n${context}` : topic, to: lead.id }
      : { channel: session.id, author: 'system', kind: 'status', text: `Brainstorm proposed by ${this.name(o.proposedBy ?? '')}: ${topic}` });
    const input = [
      `[${session.key} · line-up] Topic: ${topic}`,
      ...(context ? [`Context: ${context}`] : []),
      ...(suggested.length > 0 ? [`Suggested: ${this.names(suggested)}`] : []),
      `Call set_lineup with up to ${BRAINSTORM_MAX_EXTRA} members besides you and ${techLead.name}.`,
    ].join('\n');
    this.host.enqueue(lead, session.id, input);
    return session;
  }

  /**
   * The developer's start: a topic, or an open persona question in a ticket (the session then answers it). Throws
   * `BadRequest`, `NotFound` (unknown ticket) or `Conflict` (no PO/TechLead/PM, not an open question, already bound).
   */
  start(o: { topic: string; context?: string; question?: { ticket: string; message: string } }): BrainstormSession {
    return this.openSession({ ...o, origin: o.question ? 'question' : 'developer' });
  }

  /** A persona's propose_brainstorm: a proposal card in the ticket or direct channel it came from. */
  propose(author: string, channel: string, input: unknown): BrainstormCardResult {
    const persona = this.persona(author);
    if (!persona) return { ok: false, status: 403, error: `unknown persona ${author}` };
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const inTicket = this.d.tickets.get(channel) !== undefined;
    if (!inTicket && channel !== `dm-${author}`) return { ok: false, status: 403, error: 'propose a brainstorm from a ticket or your own channel' };
    if (!singleLine(o.topic, MAX_TOPIC)) return { ok: false, status: 400, error: `topic must be a single line of 1 to ${MAX_TOPIC} characters` };
    if (!singleLine(o.why, MAX_WHY)) return { ok: false, status: 400, error: `why must be a single line of 1 to ${MAX_WHY} characters` };
    if (o.members !== undefined && (!Array.isArray(o.members) || o.members.some((m) => typeof m !== 'string' || !this.persona(m)))) {
      return { ok: false, status: 400, error: 'members must be a list of persona ids' };
    }
    let question: string | undefined;
    if (inTicket) {
      if (typeof o.question !== 'string' || o.question === '') return { ok: false, status: 400, error: 'ask the developer first, then propose a brainstorm on that question' };
      const log = this.d.log.list(channel);
      const q = log.find((m) => m.id === o.question);
      if (!q || q.author !== author || !isQuestionToYou(q) || !isOpenQuestionToYou(q, log)) {
        return { ok: false, status: 400, error: `${o.question} is not your open question to the developer` };
      }
      const bound = this.boundTo(channel, q.id);
      if (bound) return { ok: false, status: 400, error: `that question already has brainstorm ${bound.key}` };
      question = q.id;
    } else if (o.question !== undefined) {
      return { ok: false, status: 400, error: 'question is only for a proposal from a ticket' };
    }
    const suggested = [...new Set((o.members as string[] | undefined) ?? [])];
    const { card, superseded } = this.d.brainstorm.addCard({
      kind: 'proposal', channel, by: author, topic: o.topic.trim(), why: o.why.trim(), suggested, ...(question ? { question } : {}),
    });
    for (const c of superseded) this.emit({ card: c });
    this.emit({ card });
    this.host.post({ channel, author, kind: 'brainstorm', text: `Brainstorm proposed: ${card.topic}`, brainstormCardId: card.id });
    return { ok: true, card };
  }

  /** The live session `channel` when `author` is its lead, in one of `phases`. */
  private ownLead(author: string, channel: string, phases: BrainstormSession['phase'][]): BrainstormSession | undefined {
    const s = this.d.brainstorm.get(channel);
    return s && s.lead === author && phases.includes(s.phase) ? s : undefined;
  }

  /** The lead's set_lineup: a line-up card for the developer to confirm. */
  setLineup(author: string, channel: string, input: unknown): BrainstormCardResult {
    const session = this.ownLead(author, channel, ['lineup']);
    if (!session) return { ok: false, status: 403, error: 'only the lead can set the line-up, in its session\'s line-up phase' };
    let lineup;
    try {
      lineup = validateLineup(input, { lead: session.lead, techLead: session.techLead, known: (id) => this.persona(id) !== undefined });
    } catch (e) {
      return asFailure(e);
    }
    const { card, superseded } = this.d.brainstorm.addCard({ kind: 'lineup', channel: session.id, session: session.id, members: lineup.members, why: lineup.why });
    for (const c of superseded) this.emit({ card: c });
    this.emit({ card });
    this.host.post({ channel: session.id, author, kind: 'brainstorm', text: `Line-up for ${session.key}: ${this.names(lineup.members)}`, brainstormCardId: card.id });
    return { ok: true, card };
  }

  /** A member's submit_ideas in the ideas round; stored, not posted, until every member is in. */
  submitIdeas(author: string, channel: string, input: unknown): BrainstormSessionResult {
    const session = this.d.brainstorm.get(channel);
    if (!session || session.phase !== 'ideas' || !this.inSession(session, author)) {
      return { ok: false, status: 403, error: 'only a member can submit ideas, in its session\'s ideas round' };
    }
    if (session.ideas[author] !== undefined) return { ok: false, status: 400, error: 'your ideas are in' };
    let ideas;
    try {
      ideas = validateIdeas(input);
    } catch (e) {
      return asFailure(e);
    }
    this.d.brainstorm.setIdeas(session.id, author, ideas);
    return { ok: true, session: this.ideasIn(session.id) };
  }

  /** After a turn: a member whose ideas-round turn ended without ideas has passed. */
  turnEnded(persona: string, channel: string): void {
    const key = `${channel}:${persona}`;
    if (!this.ideasTurns.delete(key)) return;
    const session = this.d.brainstorm.get(channel);
    if (!session || session.phase !== 'ideas' || session.ideas[persona] !== undefined) return;
    this.d.brainstorm.setIdeas(session.id, persona, 'passed');
    this.ideasIn(session.id);
  }

  /** Counts the ideas in; when every member is in, reveals them all at once and wakes the lead for the discussion. */
  private ideasIn(id: string): BrainstormSession {
    const s = this.existing(id);
    const done = s.members.filter((m) => s.ideas[m] !== undefined).length;
    if (done < s.members.length) {
      this.emit({ session: s });
      this.host.post({ channel: id, author: 'system', kind: 'status', text: `Ideas in: ${done} of ${s.members.length}.` });
      return s;
    }
    const lines = s.members.flatMap((m) => {
      const ideas = s.ideas[m];
      if (ideas === 'passed' || ideas === undefined || ideas.length === 0) return [`${this.name(m)}: passed`];
      return ideas.map((i) => `${this.name(m)}: ${i.title} — ${i.text}`);
    });
    const after = this.d.brainstorm.setPhase(id, 'discussion');
    this.emit({ session: after });
    this.host.post({ channel: id, author: 'system', kind: 'text', text: ['Ideas from the round:', ...lines].join('\n') });
    const lead = this.persona(after.lead);
    if (lead) this.host.enqueue(lead, id, `[${after.key} · discussion] All ideas are in. Lead the discussion; end with propose_outcome or close_brainstorm.`);
    return after;
  }

  /** Developer message: always to the lead; refused in the ideas round, where the lead may get no turn to read it. */
  developerMessage(session: BrainstormSession, text: string, replyTo?: string): Message {
    if (!isLiveBrainstorm(session)) throw new Conflict(`${session.key} is closed`);
    if (session.phase === 'ideas') throw new Conflict(`${session.key} is in its ideas round; write to ${this.name(session.lead)} when the discussion starts`);
    const lead = this.persona(session.lead);
    if (!lead) throw new Error(`unknown persona: ${session.lead}`);
    const log = this.d.log.list(session.id);
    const question = openQuestionFor(log, replyTo, (id) => id === session.lead);
    const message = this.host.post({ channel: session.id, author: 'you', kind: 'text', text, to: lead.id, ...(replyTo ? { replyTo } : {}) });
    this.host.enqueue(lead, session.id, renderForInput(message, { personas: this.d.personas, ticket: this.asTicket(session), question }));
    return message;
  }

  /** A persona's post_message into a brainstorm channel; only the lead addresses the developer. */
  postTeam(author: string, channel: string, input: unknown): PostTeamResult {
    const session = this.d.brainstorm.get(channel);
    if (!session) return { ok: false, status: 400, error: `unknown channel ${channel}` };
    const persona = this.persona(author);
    if (!persona || !this.inSession(session, author)) return { ok: false, status: 403, error: `not a member of ${session.key}` };
    if (!isLiveBrainstorm(session)) return { ok: false, status: 403, error: `${session.key} is closed` };
    if (session.phase === 'ideas') return { ok: false, status: 403, error: 'submit_ideas first; the discussion starts when every member\'s ideas are in' };
    if (session.phase === 'lineup' && author !== session.lead) return { ok: false, status: 403, error: 'the line-up is not confirmed yet' };
    const rawTo = typeof input === 'object' && input !== null ? (input as { to?: unknown }).to : undefined;
    if (rawTo === 'you' && author !== session.lead) return { ok: false, status: 403, error: `ask ${this.name(session.lead)}; the lead talks to the developer` };
    const log = this.d.log.list(channel);
    const members = this.d.personas.filter((p) => this.inSession(session, p.id));
    const v = validateTeamMessage(input, { author: persona, ticket: this.asTicket(session), personas: members, channelLog: log });
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    const { message } = deliverTeamMessage(this.host, {
      ticket: this.asTicket(session), author: persona, log, message: v.message,
      mirror: (_t, asker, text) => this.host.post({
        channel: `dm-${session.lead}`, author: 'system', kind: 'status', text: `${asker} asks you in ${session.key}: ${text.slice(0, 120)}`,
      }),
    });
    return { ok: true, message, escalated: message.escalatedFrom !== undefined };
  }

  /** The lead's propose_outcome: options with supporters and a recommendation. A new card supersedes the pending one. */
  proposeOutcome(author: string, channel: string, input: unknown): BrainstormCardResult {
    const session = this.ownLead(author, channel, ['discussion', 'proposed']);
    if (!session) return { ok: false, status: 403, error: 'only the lead can propose the outcome, in its session\'s discussion' };
    let outcome;
    try {
      outcome = validateOutcome(input, session.members);
    } catch (e) {
      return asFailure(e);
    }
    const { card, superseded } = this.d.brainstorm.addCard({ kind: 'outcome', channel: session.id, session: session.id, ...outcome });
    const after = session.phase === 'proposed' ? session : this.d.brainstorm.setPhase(session.id, 'proposed');
    for (const c of superseded) this.emit({ card: c });
    this.emit({ session: after, card });
    this.host.post({ channel: session.id, author, kind: 'brainstorm', text: `Outcome for ${session.key}: ${outcome.summary}`, brainstormCardId: card.id });
    return { ok: true, card };
  }

  /** The lead ends a session without an outcome; refused while a card waits on the developer. */
  close(author: string, channel: string, reason: unknown): BrainstormSessionResult {
    const session = this.ownLead(author, channel, ['lineup', 'ideas', 'discussion', 'proposed']);
    if (!session) return { ok: false, status: 403, error: 'only the lead can close its own live session' };
    if (this.d.brainstorm.pendingCards().some((c) => c.session === session.id)) {
      return { ok: false, status: 403, error: `${session.key} has a card pending; the developer decides it` };
    }
    if (!singleLine(reason, MAX_LINE)) return { ok: false, status: 400, error: `reason must be a single line of 1 to ${MAX_LINE} characters` };
    return { ok: true, session: this.shut(session.id, `No outcome: ${reason.trim()}`) };
  }

  /** Closes a live session in any phase; pending cards are superseded. Throws `NotFound` or `Conflict`. */
  closeByDeveloper(id: string): BrainstormSession {
    const s = this.existing(id);
    if (!isLiveBrainstorm(s)) throw new Conflict(`${s.key} is closed`);
    return this.shut(id, 'Closed by the developer.');
  }

  /** The developer answered `question` by hand: a live session bound to it has nothing left to answer. */
  questionAnswered(ticket: string, question: string): void {
    const s = this.boundTo(ticket, question);
    if (!s) return;
    const log = this.d.log.list(ticket);
    const q = log.find((m) => m.id === question);
    if (q && isOpenQuestionToYou(q, log)) return;
    this.shut(s.id, 'No outcome: the question was answered by hand');
  }

  /** Supersedes the session's pending cards, closes it and says why. */
  private shut(id: string, reason: string): BrainstormSession {
    const superseded = this.d.brainstorm.supersedePending(id);
    const closed = this.d.brainstorm.setPhase(id, 'closed', reason);
    for (const c of superseded) this.emit({ card: c });
    this.emit({ session: closed });
    this.host.post({ channel: id, author: 'system', kind: 'status', text: reason });
    return closed;
  }

  /**
   * The developer's choice on a pending card: start or decline a proposal, confirm a line-up (optionally with other
   * members), accept (an option) or drop an outcome. Throws `NotFound`, `BadRequest` or `Conflict`.
   */
  decide(cardId: string, action: 'start' | 'decline' | 'confirm' | 'accept' | 'drop', o: { members?: string[]; option?: number } = {}): BrainstormCard {
    const card = this.d.brainstorm.card(cardId);
    if (!card) throw new NotFound(cardId);
    if (card.status !== 'pending') throw new Conflict(`the card is already ${card.status}`);
    const fits = { proposal: ['start', 'decline'], lineup: ['confirm'], outcome: ['accept', 'drop'] }[card.kind];
    if (!fits.includes(action)) throw new Conflict(`a ${card.kind} card cannot be ${action === 'drop' ? 'dropped' : `${action}ed`}`);
    if (card.kind === 'proposal') return action === 'start' ? this.startProposal(card) : this.declineProposal(card);
    const session = this.existing(card.session ?? '');
    if (!isLiveBrainstorm(session)) throw new Conflict(`${session.key} is closed`);
    if (card.kind === 'lineup') return this.confirm(card, session, o.members);
    return this.settleOutcome(card, session, action === 'accept' ? 'accepted' : 'dropped', o.option);
  }

  private settle(id: string, status: 'started' | 'declined' | 'confirmed' | 'accepted' | 'dropped', chosen?: number): BrainstormCard {
    try {
      return this.d.brainstorm.decide(id, status, chosen);
    } catch (e) {
      if (e instanceof AlreadyDecided) throw new Conflict('the card is already decided');
      throw e;
    }
  }

  private startProposal(card: BrainstormCard): BrainstormCard {
    const inTicket = this.d.tickets.get(card.channel) !== undefined;
    const session = this.openSession({
      topic: card.topic ?? '', origin: card.question ? 'question' : 'proposal', proposedBy: card.by, source: card.channel,
      suggested: card.suggested ?? [], ...(inTicket && card.question ? { question: { ticket: card.channel, message: card.question } } : {}),
    });
    this.settle(card.id, 'started');
    const done = this.d.brainstorm.bindSession(card.id, session.id);
    this.emit({ card: done });
    this.host.post({
      channel: card.channel, author: 'system', kind: 'status',
      text: card.question ? `Brainstorm ${session.key} started on this question.` : `Brainstorm ${session.key} started on ${session.topic}.`,
    });
    return done;
  }

  private declineProposal(card: BrainstormCard): BrainstormCard {
    const done = this.settle(card.id, 'declined');
    this.emit({ card: done });
    this.host.post({ channel: card.channel, author: 'system', kind: 'status', text: 'Brainstorm declined.' });
    return done;
  }

  /** Confirms the line-up (the developer's members replace the lead's when given) and starts the ideas round. */
  private confirm(card: BrainstormCard, session: BrainstormSession, extra?: string[]): BrainstormCard {
    if (session.phase !== 'lineup') throw new Conflict(`${session.key} is past its line-up`);
    // A member who left the team since the line-up would never submit or pass: the round would wait forever.
    const members = (extra === undefined
      ? card.members ?? [session.lead, session.techLead]
      : validateLineup({ members: extra, why: card.why ?? 'line-up' }, { lead: session.lead, techLead: session.techLead, known: (id) => this.persona(id) !== undefined }).members)
      .filter((id) => this.persona(id) !== undefined);
    const done = this.settle(card.id, 'confirmed');
    this.d.brainstorm.setMembers(session.id, members);
    const after = this.d.brainstorm.setPhase(session.id, 'ideas');
    this.emit({ session: after, card: done });
    this.host.post({ channel: session.id, author: 'system', kind: 'status', text: `Ideas round: ${this.names(members)}. Ideas stay hidden until everyone is in.` });
    const input = [
      `[${session.key} · ideas] Topic: ${session.topic}`,
      ...(session.context ? [`Context: ${session.context}`] : []),
      'Submit your own ideas with submit_ideas (0-5). You will see the others\' ideas when all are in.',
    ].join('\n');
    for (const m of members) {
      const p = this.persona(m);
      if (p) this.host.enqueue(p, session.id, input);
    }
    return done;
  }

  /** Accept or drop an outcome card: the note is written either way; accept also sends the option where it goes. */
  private settleOutcome(card: BrainstormCard, session: BrainstormSession, status: 'accepted' | 'dropped', option?: number): BrainstormCard {
    const options = card.options ?? [];
    const chosen = status === 'accepted' ? option ?? card.recommended ?? 0 : undefined;
    if (chosen !== undefined && (!Number.isInteger(chosen) || chosen < 0 || chosen >= options.length)) {
      throw new BadRequest('option must be an option index');
    }
    const outcome = session.outcome;
    const pm = this.role('PM');
    if (status === 'accepted') {
      if (outcome.kind === 'answer') {
        const log = this.d.log.list(outcome.ticket);
        const q = log.find((m) => m.id === outcome.question);
        if (!q || !isOpenQuestionToYou(q, log)) throw new Conflict('the question was already answered; drop the card');
      } else if (!pm) {
        throw new Conflict('hire a PM persona first');
      }
    }
    const rel = notePath(session);
    const at = new Date().toISOString();
    const ticketKey = outcome.kind === 'answer' ? this.d.tickets.get(outcome.ticket)?.key : undefined;
    writeNote(this.d.repoRoot, rel, renderNote(session, card, {
      action: status, at, names: (id) => this.name(id), ...(chosen !== undefined ? { option: chosen } : {}), ...(ticketKey ? { ticketKey } : {}),
    }));
    const done = this.settle(card.id, status, chosen);
    const title = chosen !== undefined ? options[chosen]!.title : '';
    const closed = this.d.brainstorm.setPhase(session.id, 'closed', status === 'accepted' ? `Accepted: ${title}` : 'Outcome dropped.');
    this.emit({ session: closed, card: done });
    this.host.post({ channel: session.id, author: 'system', kind: 'status', text: `${rel} written; commit it.` });
    if (status === 'dropped' || chosen === undefined) return done;
    const text = optionText(card, chosen);
    if (outcome.kind === 'answer') {
      this.answer(outcome.ticket, `Answer from ${session.key} (${title}): ${text} Note: ${rel}`, outcome.question);
    } else {
      this.host.enqueue(pm!, `dm-${pm!.id}`, [
        `[${session.key} · ticket] The developer accepted an option from brainstorm ${session.key}: ${text}`,
        `Note: ${rel}`,
        'Open a ticket for it with open_ticket and start it as usual.',
      ].join('\n'));
      this.host.post({ channel: session.id, author: 'system', kind: 'status', text: `Sent to ${pm!.name}: open a ticket from ${session.key}.` });
    }
    return done;
  }

  /**
   * Called at the start of every session turn; false when the turn must not run. Line-up: the lead only; ideas round:
   * members whose ideas are not in; discussion: members; a pending outcome: the lead only. The last turn of the pool is
   * the lead's; at the cap with no card the session closes.
   */
  admit(persona: Persona, id: string): boolean {
    const s = this.existing(id);
    const drop = (why: string): false => {
      this.host.post({ channel: id, author: 'system', kind: 'system', text: `Dropped a turn for ${persona.name}: ${why}` });
      // A member refused in the ideas round gets no other turn there: it passes, so the round can still complete.
      const now = this.d.brainstorm.get(id);
      if (now && now.phase === 'ideas' && this.inSession(now, persona.id) && now.ideas[persona.id] === undefined) {
        this.d.brainstorm.setIdeas(id, persona.id, 'passed');
        this.ideasIn(id);
      }
      return false;
    };
    if (!isLiveBrainstorm(s)) return drop(`${s.key} is closed.`);
    const left = s.turnCap - s.turnsUsed;
    if (left <= 0) {
      if (this.d.brainstorm.pendingCards().some((c) => c.session === id)) {
        if (!this.d.log.list(id).some((m) => m.kind === 'system' && m.text === CARD_TURN_LIMIT)) {
          this.host.post({ channel: id, author: 'system', kind: 'system', text: CARD_TURN_LIMIT });
        }
        return false;
      }
      this.shut(id, 'No outcome: turn cap reached');
      return false;
    }
    if (left === 1 && persona.id !== s.lead) return drop('the last turn is the lead\'s.');
    const allowed = s.phase === 'lineup' || s.phase === 'proposed'
      ? persona.id === s.lead
      : s.phase === 'ideas'
        ? this.inSession(s, persona.id) && s.ideas[persona.id] === undefined
        : this.inSession(s, persona.id);
    if (!allowed) return drop(`not a turn for them in the ${s.phase} phase.`);
    if (s.phase === 'ideas') this.ideasTurns.add(`${id}:${persona.id}`);
    return true;
  }

  countTurn(id: string): void {
    this.emit({ session: this.d.brainstorm.countTurn(id) });
  }

  /** Whether `personaId` may read `channel` as a member of the brainstorm it is. */
  canRead(personaId: string, channel: string): boolean {
    const s = this.d.brainstorm.get(channel);
    return s !== undefined && this.inSession(s, personaId);
  }

  sessions(): BrainstormSession[] {
    return this.d.brainstorm.all();
  }

  session(id: string): BrainstormSession | undefined {
    return this.d.brainstorm.get(id);
  }

  cards(): BrainstormCard[] {
    return this.d.brainstorm.allCards();
  }

  pendingCards(): BrainstormCard[] {
    return this.d.brainstorm.pendingCards();
  }
}
