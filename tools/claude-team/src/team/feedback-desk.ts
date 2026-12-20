import path from 'node:path';
import { AlreadyDecided, NotFound } from '../state/agreements.ts';
import { applyPersonaEdit, applyPersonaSections, personaEvent, repoRelative, UnsupportedLayout } from '../personas-edit.ts';
import { validateProposal } from '../feedback/proposal.ts';
import type { RouterDeps } from '../router.ts';
import type { Change, ChangeProposal, FeedbackSession, Message, Persona, Ticket } from '../types.ts';
import { splitMention } from './mention.ts';
import { renderForInput, validateTeamMessage } from './messages.ts';
import { deliverTeamMessage, openQuestionFor } from './delivery.ts';
import { BadRequest, Conflict, type DeskHost, type PostTeamResult } from './ticket-router.ts';

export const FEEDBACK_TURN_CAP = 16;
/** Rounds the subject persona takes part in before HR has to propose or close. */
const MAX_SUBJECT_MESSAGES = 2;
const MAX_FEEDBACK = 1000;
const MAX_REASON = 300;
const TWO_ROUNDS = 'two rounds are done; propose the change with propose_change or close with close_feedback';

type Failure = { ok: false; status: 400 | 403; error: string };
export type ProposeResult = { ok: true; proposal: ChangeProposal } | Failure;
export type CloseResult = { ok: true; session: FeedbackSession } | Failure;

const isLive = (s: FeedbackSession): boolean => s.status === 'open' || s.status === 'proposed';

/** Feedback-session rules (`fb-NNN` channels): who a message goes to, the two rounds, the turn cap, the change card. */
export class FeedbackDesk {
  private host: DeskHost;

  constructor(host: DeskHost) {
    this.host = host;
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

  private emit(session: FeedbackSession, proposal?: ChangeProposal): void {
    this.d.emit({ type: 'feedback', session, ...(proposal ? { proposal } : {}) });
  }

  /** The session as a ticket, only so the ticket-channel validator and renderer can be reused: members are HR and the subject. */
  private asTicket(s: FeedbackSession): Ticket {
    return {
      id: s.id, key: s.key, title: `Feedback on ${this.name(s.persona)}`, openedBy: s.hr, at: s.at,
      status: 'open', members: [s.hr, s.persona], turnsUsed: s.turnsUsed, turnCap: FEEDBACK_TURN_CAP,
    };
  }

  private existing(id: string): FeedbackSession {
    const s = this.d.feedback.get(id);
    if (!s) throw new NotFound(id);
    return s;
  }

  /** Opens a session about `personaId` from the developer's feedback and wakes HR. */
  start(personaId: string, rawText: string): FeedbackSession {
    const subject = this.persona(personaId);
    if (!subject) throw new NotFound(personaId);
    const text = rawText.trim();
    if (text.length < 1 || text.length > MAX_FEEDBACK) throw new BadRequest(`feedback must be 1 to ${MAX_FEEDBACK} characters`);
    const hr = this.d.personas.find((p) => p.role === 'HR');
    if (!hr) throw new Conflict('hire an HR persona first');
    if (hr.id === subject.id) throw new Conflict(`${hr.name} runs the feedback sessions and cannot be their subject`);
    // A feedback card replaces Duties text, so it could erase a training addition written meanwhile.
    const training = this.d.training.all().find((s) => s.persona === subject.id && (s.status === 'open' || s.status === 'proposed'));
    if (training) throw new Conflict(`${subject.name} has training session ${training.key} live`);
    const session = this.d.feedback.open({ persona: subject.id, hr: hr.id, feedback: text });
    this.emit(session);
    this.host.post({ channel: session.id, author: 'you', kind: 'text', text, to: hr.id });
    this.host.enqueue(hr, session.id, `[${session.key} · feedback] Feedback about ${subject.name} from the developer: ${text}`);
    return session;
  }

  /** Developer message: to the asker when it answers an open question, else to a leading `@<id>` (HR or the subject), else to HR. */
  developerMessage(session: FeedbackSession, text: string, replyTo?: string): Message {
    if (!isLive(session)) throw new Conflict(`${session.key} is ${session.status}`);
    const log = this.d.log.list(session.id);
    const question = openQuestionFor(log, replyTo, (id) => this.inSession(session, id));

    let to = session.hr;
    let body = text;
    if (question) {
      to = question.author;
    } else {
      const m = splitMention(text, (id) => this.inSession(session, id));
      if (m) {
        to = m.id;
        body = m.body;
      }
    }
    const target = this.persona(to);
    if (!target) throw new Error(`unknown persona: ${to}`);
    const message = this.host.post({
      channel: session.id, author: 'you', kind: 'text', text: body, to, ...(replyTo ? { replyTo } : {}),
    });
    this.host.enqueue(target, session.id, renderForInput(message, { personas: this.d.personas, ticket: this.asTicket(session), question }));
    return message;
  }

  private inSession(s: FeedbackSession, id: string): boolean {
    return id === s.hr || id === s.persona;
  }

  /** A persona's post_message into a session channel. */
  postFeedback(author: string, channel: string, input: unknown): PostTeamResult {
    const session = this.d.feedback.get(channel);
    if (!session) return { ok: false, status: 400, error: `unknown channel ${channel}` };
    const persona = this.persona(author);
    if (!persona || !this.inSession(session, author)) return { ok: false, status: 403, error: `not a member of ${session.key}` };
    if (!isLive(session)) return { ok: false, status: 403, error: `${session.key} is ${session.status}` };

    const log = this.d.log.list(channel);
    const members = this.d.personas.filter((p) => this.inSession(session, p.id));
    // The limit binds what HR sends to the subject, so it reads the raw `to`: validation rewrites a threaded third question's `to` to `you`.
    const rawTo = typeof input === 'object' && input !== null ? (input as { to?: unknown }).to : undefined;
    if (author === session.hr && rawTo === session.persona) {
      const sent = log.filter((m) => m.kind === 'team' && m.author === session.hr && m.to === session.persona).length;
      if (sent >= MAX_SUBJECT_MESSAGES) return { ok: false, status: 403, error: TWO_ROUNDS };
    }
    const v = validateTeamMessage(input, { author: persona, ticket: this.asTicket(session), personas: members, channelLog: log });
    if (!v.ok) return { ok: false, status: 400, error: v.error };

    const { message } = deliverTeamMessage(this.host, {
      ticket: this.asTicket(session), author: persona, log, message: v.message,
      mirror: (_t, asker, text) => this.host.post({
        channel: `dm-${session.hr}`, author: 'system', kind: 'status', text: `${asker} asks you in ${session.key}: ${text.slice(0, 120)}`,
      }),
    });
    return { ok: true, message, escalated: message.escalatedFrom !== undefined };
  }

  /** HR's change card: validated against the subject's current file, stored, and posted into the session channel. */
  propose(author: string, channel: string, input: unknown): ProposeResult {
    const session = this.ownLive(author, channel);
    if (!session) return { ok: false, status: 403, error: 'only HR can propose a change, in its own open feedback session' };
    const subject = this.persona(session.persona);
    if (!subject) return { ok: false, status: 400, error: `unknown persona ${session.persona}` };
    const v = validateProposal(subject, input);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    const proposal = this.d.feedback.propose({ session: session.id, ...v.proposal });
    // The session and proposal first, so the card never arrives before what it shows.
    this.emit(this.existing(session.id), proposal);
    this.host.post({ channel, author, kind: 'feedback', text: `Change proposal for ${subject.name}`, proposalId: proposal.id });
    return { ok: true, proposal };
  }

  /** HR ends its session without a change. */
  close(author: string, channel: string, reason: unknown): CloseResult {
    const session = this.ownLive(author, channel);
    if (!session) return { ok: false, status: 403, error: 'only HR can close its own open feedback session' };
    // A pending change card stays the developer's to apply, edit or drop.
    if (session.status !== 'open') return { ok: false, status: 403, error: `${session.key} is ${session.status}; the developer decides its change card` };
    if (typeof reason !== 'string' || reason.trim() === '' || /[\r\n]/.test(reason) || reason.length > MAX_REASON) {
      return { ok: false, status: 400, error: `reason must be a single line of 1 to ${MAX_REASON} characters` };
    }
    const closed = this.d.feedback.setStatus(session.id, 'closed');
    this.emit(closed);
    this.host.post({ channel, author: 'system', kind: 'status', text: `No change: ${reason.trim()}` });
    return { ok: true, session: closed };
  }

  /** The pending card and its still-proposed session, or `NotFound` / `Conflict`. */
  private pending(id: string): { proposal: ChangeProposal; session: FeedbackSession } {
    const proposal = this.d.feedback.getProposal(id);
    if (!proposal) throw new NotFound(id);
    const session = this.existing(proposal.session);
    if (proposal.status !== 'pending' || session.status !== 'proposed') throw new Conflict(`the change proposal is already ${proposal.status}`);
    return { proposal, session };
  }

  private decide(id: string, status: 'applied' | 'dropped'): ChangeProposal {
    try {
      return this.d.feedback.decideProposal(id, status);
    } catch (e) {
      if (e instanceof AlreadyDecided) throw new Conflict('the change proposal is already decided');
      throw e;
    }
  }

  /**
   * Writes the pending card to the subject's file: knobs, then Character/Duties text, then the agreement. A step
   * that throws stops the rest, leaves the card pending and names itself in the message; what earlier steps wrote
   * stays written (and logged). A value that already matches is a no-op, so a retry is safe.
   */
  apply(id: string): ChangeProposal {
    const { proposal, session } = this.pending(id);
    const d = this.d;
    const persona = this.persona(session.persona);
    if (!persona) throw new Error(`unknown persona: ${session.persona}`);
    const by = `feedback ${session.key}`;
    const file = path.join(d.personasDir, persona.file);
    const changes: Change[] = [];
    const shown = repoRelative(d.repoRoot, file);
    const emitPersona = (): void => d.emit({ type: 'persona', persona: personaEvent(persona) });
    const step = <T>(name: string, run: () => T): T => {
      try {
        return run();
      } catch (e) {
        let message = `apply failed at ${name}: ${e instanceof Error ? e.message : String(e)}`;
        if (changes.length > 0) {
          // What earlier steps wrote stays written: tell the developer and the UI.
          message += ` (already written: ${changes.map((c) => c.field).join(', ')}; commit ${shown})`;
          emitPersona();
        }
        throw e instanceof UnsupportedLayout ? new UnsupportedLayout(message) : new Error(message);
      }
    };
    const written = (c: Change[]): void => {
      // Logged as soon as the file holds them, so the log never misses a step that ran before a later one failed.
      if (c.length > 0) d.changes.append(c);
      changes.push(...c);
    };
    if (proposal.edit) written(step('edit', () => applyPersonaEdit(file, persona, proposal.edit!, by)));
    if (proposal.character !== undefined || proposal.duties !== undefined) {
      written(step('sections', () => applyPersonaSections(file, persona, {
        ...(proposal.character !== undefined ? { character: proposal.character } : {}),
        ...(proposal.duties !== undefined ? { duties: proposal.duties } : {}),
      }, by)));
    }
    let agreed = false;
    if (proposal.agreement) {
      const { rule, why } = proposal.agreement;
      agreed = true;
      step('agreement', () => {
        // A retry after a failure later on finds its own accepted agreement and does not add a second one.
        if (d.agreements.accepted(persona.id).some((x) => x.channel === session.id && x.rule === rule)) return;
        const a = d.agreements.decide(d.agreements.propose({ persona: persona.id, rule, why, withWhom: 'you', channel: session.id }).id, 'accepted');
        d.emit({ type: 'agreement', agreement: a });
        this.host.noteAgreement(a);
      });
    }

    const decided = this.decide(id, 'applied');
    if (changes.length > 0) emitPersona();
    this.emit(this.existing(session.id), decided);
    const fields = [...changes.map((c) => c.field), ...(agreed ? ['agreement'] : [])];
    this.host.post({
      channel: session.id, author: 'system', kind: 'status',
      text: fields.length === 0
        ? 'Applied: nothing changed (the persona already matches).'
        : `Applied: ${fields.join(', ')}.${changes.length > 0 ? ` ${shown} changed; commit it.` : ''}`,
    });
    return decided;
  }

  /** The developer drops the pending card: no file is touched and the session ends. */
  drop(id: string): ChangeProposal {
    const { session } = this.pending(id);
    const decided = this.decide(id, 'dropped');
    this.emit(this.existing(session.id), decided);
    this.host.post({ channel: session.id, author: 'system', kind: 'status', text: 'Change proposal dropped.' });
    return decided;
  }

  private ownLive(author: string, channel: string): FeedbackSession | undefined {
    const session = this.d.feedback.get(channel);
    return session && session.hr === author && this.persona(author)?.role === 'HR' && isLive(session) ? session : undefined;
  }

  /** Called at the start of every session turn; false when the turn must not run. */
  admit(persona: Persona, id: string): boolean {
    const s = this.existing(id);
    if (!isLive(s)) {
      // Applied and dropped sessions are decided by the developer, so nothing is said there.
      if (s.status === 'closed') {
        this.host.post({ channel: id, author: 'system', kind: 'system', text: `Dropped a turn for ${persona.name}: ${s.key} is closed.` });
      }
      return false;
    }
    if (s.turnsUsed < FEEDBACK_TURN_CAP) return true;
    if (s.status === 'proposed') {
      // The developer's pending card is not ours to supersede: drop the turn and say so once.
      const line = 'Turn limit reached; apply or drop the change card.';
      if (!this.d.log.list(id).some((m) => m.kind === 'system' && m.text === line)) {
        this.host.post({ channel: id, author: 'system', kind: 'system', text: line });
      }
      return false;
    }
    const closed = this.d.feedback.setStatus(id, 'closed');
    this.emit(closed);
    this.host.post({ channel: id, author: 'system', kind: 'system', text: 'Feedback session closed: turn limit reached.' });
    return false;
  }

  countTurn(id: string): void {
    this.d.feedback.countTurn(id);
    this.emit(this.existing(id));
  }

  /** Whether `personaId` may read `channel` through a session: the session channel, or HR reading the subject's channels. */
  canRead(personaId: string, channel: string): boolean {
    const own = this.d.feedback.get(channel);
    if (own) return this.inSession(own, personaId);
    for (const s of this.d.feedback.list()) {
      if (s.hr !== personaId || !isLive(s)) continue;
      if (channel === `dm-${s.persona}`) return true;
      if (this.d.tickets.get(channel)?.members.includes(s.persona)) return true;
    }
    return false;
  }

  sessions(): FeedbackSession[] {
    return this.d.feedback.list();
  }

  pendingProposals(): ChangeProposal[] {
    return this.d.feedback.pendingProposals();
  }

  session(id: string): FeedbackSession | undefined {
    return this.d.feedback.get(id);
  }
}
