import { NotFound } from '../state/agreements.ts';
import { isActive, nextTicketKey } from '../state/tickets.ts';
import type { RouterDeps } from '../router.ts';
import type { Message, Persona, Ticket } from '../types.ts';
import { renderForInput, validateTeamMessage } from './messages.ts';
import { isCapCard, isOpenQuestionToYou } from './questions.ts';

/** The caller is not allowed to do this (HTTP 403). */
export class Forbidden extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Forbidden';
  }
}

/** The request does not fit the current state (HTTP 409). */
export class Conflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Conflict';
  }
}

export type PostTeamResult =
  | { ok: true; message: Message; escalated: boolean }
  | { ok: false; error: string; status: 400 | 403 };

/** What the desk needs from the Router: storing (and emitting) a message, and queueing a persona turn. */
export interface DeskHost {
  deps: RouterDeps;
  post(m: Omit<Message, 'id' | 'at'>): Message;
  enqueue(persona: Persona, channel: string, input: string): void;
}

const CAP_EXTENSION = 30;
/** Roles that only join a ticket once the developer has approved its spec. */
const GATED_ROLES = ['Developer', 'QA'];
const SPEC_DIR = 'Docs/Specs/';
const READY_FOR_GATE = 'Ready for the spec gate';
// `@ola`, `@Ola,` or `@ola:` at the start; the id is matched case-insensitively.
const MENTION = /^@([a-z0-9][a-z0-9-]*)[,:]?(?:\s+|$)/i;

/** Ticket-channel rules: who a message goes to, membership, questions to the developer, and the turn cap. */
export class TicketDesk {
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

  private emitTicket(ticket: Ticket): void {
    this.d.emit({ type: 'ticket', ticket });
  }

  private system(channel: string, kind: 'system' | 'status', text: string, replyTo?: string): Message {
    return this.host.post({ channel, author: 'system', kind, text, ...(replyTo ? { replyTo } : {}) });
  }

  /** The PM-channel line for a question to the developer, tagged with who asks and the ticket. */
  private mirror(ticket: Ticket, asker: string, text: string): void {
    this.system(`dm-${ticket.members[0]}`, 'status', `${asker} asks you in ${ticket.key}: ${text.slice(0, 120)}`);
  }

  private join(ticket: Ticket, persona: string): Ticket {
    if (ticket.members.includes(persona)) return ticket;
    const updated = this.d.tickets.addMember(ticket.id, persona);
    this.emitTicket(updated);
    return updated;
  }

  private existing(id: string): Ticket {
    const t = this.d.tickets.get(id);
    if (!t) throw new NotFound(id);
    return t;
  }

  open(author: string, title: string): Ticket {
    if (this.persona(author)?.role !== 'PM') throw new Forbidden('only the PM can open a ticket');
    const key = nextTicketKey(this.d.ticketPrefix, this.d.specsDir, this.d.tickets.list());
    // A GitError propagates before anything is stored.
    const git = this.d.git.create(key.toLowerCase());
    const ticket = this.d.tickets.open({ key, title, openedBy: author, turnCap: this.d.ticketTurnCap, ...git });
    this.emitTicket(ticket);
    return ticket;
  }

  /** Developer message: to the asker when it answers an open question, else to a leading `@<id>`, else to the PM. */
  developerMessage(ticket: Ticket, text: string, replyTo?: string): Message {
    const log = this.d.log.list(ticket.id);
    const ref = replyTo ? log.find((m) => m.id === replyTo) : undefined;
    // A reply to the open gate card (asking for changes) goes to the PM and takes the ticket out of the gate.
    if (ref?.card === 'gate' && isOpenQuestionToYou(ref, log) && ticket.status === 'ready-for-gate') {
      this.emitTicket(this.d.tickets.setStatus(ticket.id, 'open'));
    }
    const question = ref && isOpenQuestionToYou(ref, log) && this.persona(ref.author) ? ref : undefined;

    let to = ticket.members[0]!;
    let body = text;
    if (question) {
      to = question.author;
    } else {
      const m = MENTION.exec(text);
      const id = m?.[1]!.toLowerCase();
      if (m && id && this.persona(id)) {
        to = id;
        body = text.slice(m[0].length);
      }
    }
    const persona = this.persona(to);
    if (!persona) throw new Error(`unknown persona: ${to}`);

    const message = this.host.post({
      channel: ticket.id, author: 'you', kind: 'text', text: body, to, ...(replyTo ? { replyTo } : {}),
    });
    const current = this.join(ticket, to);
    this.host.enqueue(persona, ticket.id, renderForInput(message, { personas: this.d.personas, ticket: current, question }));
    return message;
  }

  postTeam(author: string, channel: string, input: unknown): PostTeamResult {
    const ticket = this.d.tickets.get(channel);
    if (!ticket) return { ok: false, status: 400, error: `unknown channel ${channel}` };
    const persona = this.persona(author);
    if (!persona || !ticket.members.includes(author)) {
      return { ok: false, status: 403, error: `not a member of ${ticket.key}` };
    }
    if (ticket.status === 'stopped') return { ok: false, status: 403, error: `${ticket.key} is stopped` };

    const log = this.d.log.list(channel);
    const v = validateTeamMessage(input, { author: persona, ticket, personas: this.d.personas, channelLog: log });
    if (!v.ok) return { ok: false, status: 400, error: v.error };

    const to = v.message.to && v.message.to !== 'you' ? this.persona(v.message.to) : undefined;
    if (to && GATED_ROLES.includes(to.role) && ticket.gate !== 'approved') {
      return { ok: false, status: 403, error: `the spec gate of ${ticket.key} is not approved yet` };
    }

    if (to && to.role !== 'PM' && !ticket.members.includes(to.id)) {
      const held = this.d.tickets.list().filter((t) => t.members.includes(to.id) && isActive(t)).length;
      if (held >= to.traits.maxActiveTickets) {
        return {
          ok: false, status: 403,
          error: `${to.name} already holds ${held} active tickets (limit ${to.traits.maxActiveTickets}); give it to another ${to.role} or wait`,
        };
      }
    }

    // A root question is stored without `thread`; threadOf() reads it as its own id.
    const message = this.host.post(v.message);
    let current = ticket;
    const target = message.to && message.to !== 'you' ? this.persona(message.to) : undefined;
    if (target) {
      current = this.join(current, target.id);
      const question = message.replyTo ? log.find((m) => m.id === message.replyTo) : undefined;
      this.host.enqueue(target, channel, renderForInput(message, { personas: this.d.personas, ticket: current, question }));
    }

    if (message.type === 'question' && message.to === 'you') {
      if (message.escalatedFrom) {
        this.system(channel, 'system', `Escalated to you after two rounds between ${persona.name} and ${this.name(message.escalatedFrom)}.`);
      }
      this.mirror(current, persona.name, message.text);
    }

    if (message.type === 'status' && author === current.members[0] && message.text.startsWith(READY_FOR_GATE)
      && current.status !== 'ready-for-gate') {
      this.gateCard(current, log);
    }
    return { ok: true, message, escalated: message.escalatedFrom !== undefined };
  }

  /** Moves the ticket to the gate: records the newest spec handoff and asks the developer to approve it. */
  private gateCard(ticket: Ticket, log: Message[]): void {
    const spec = log.findLast((m) => m.type === 'handoff' && m.ref?.startsWith(SPEC_DIR))?.ref;
    if (spec) this.d.tickets.setSpec(ticket.id, spec);
    const updated = this.d.tickets.setStatus(ticket.id, 'ready-for-gate');
    const base = `${ticket.key} is ready for the spec gate. Approve the spec, or reply with what to change.`;
    const card = this.host.post({
      channel: ticket.id, author: 'system', kind: 'team', type: 'question', to: 'you', blocking: true, card: 'gate',
      ...(spec ? { ref: spec } : {}), options: ['approve'], text: spec ? base : `${base} (no spec handoff found)`,
    });
    this.mirror(updated, 'Spec gate', card.text);
    this.emitTicket(updated);
  }

  /** Approves the spec gate; throws `Conflict` unless the ticket waits at the gate with its card open. */
  approveGate(id: string): Ticket {
    const t = this.existing(id);
    const log = this.d.log.list(id);
    const card = log.findLast((m) => m.card === 'gate' && isOpenQuestionToYou(m, log));
    if (t.status !== 'ready-for-gate' || !card) throw new Conflict(`${t.key} is not waiting at the spec gate`);
    const updated = this.d.tickets.approveGate(id);
    this.system(id, 'status', 'Spec approved by the developer.', card.id);
    this.emitTicket(updated);
    const pm = this.persona(updated.members[0]!);
    if (pm) {
      this.host.enqueue(pm, id, `[${updated.key} · team note] The developer approved the spec (${updated.spec ?? 'no spec path recorded'}). Assign a Developer with a decision, then hand the work on.`);
    }
    return updated;
  }

  /**
   * Called at the start of every ticket turn. Returns false when the turn must not run: the ticket is
   * stopped, or it has just reached its cap (then it is stopped and the developer asked, once).
   */
  admit(persona: Persona, ticketId: string): boolean {
    const t = this.existing(ticketId);
    if (t.status !== 'stopped' && t.turnsUsed < t.turnCap) return true;
    if (t.status !== 'stopped') {
      const stopped = this.d.tickets.setStatus(t.id, 'stopped');
      const card = this.host.post({
        channel: t.id, author: 'system', kind: 'team', type: 'question', to: 'you', blocking: true,
        text: `${t.key} reached its turn cap (${t.turnCap}). Continue with ${CAP_EXTENSION} more turns, or stop the ticket?`,
        card: 'cap', options: ['continue', 'stop'],
      });
      this.mirror(t, 'Turn cap', card.text);
      this.emitTicket(stopped);
    }
    this.system(t.id, 'system', `Dropped a turn for ${persona.name}: the ticket is stopped.`);
    return false;
  }

  countTurn(ticketId: string): void {
    this.emitTicket(this.d.tickets.countTurn(ticketId));
  }

  /** Reopens any stopped ticket (by the cap or by the developer) with more turns. */
  continueTicket(id: string): Ticket {
    this.stoppedTicket(id);
    const card = this.openCapCard(id);
    const updated = this.d.tickets.extendCap(id, CAP_EXTENSION);
    this.system(id, 'status', `Ticket continued with ${CAP_EXTENSION} more turns.`, card);
    this.emitTicket(updated);
    // Turns dropped while stopped are gone, so the PM picks the work up again.
    const pm = this.persona(updated.members[0]!);
    if (pm) {
      this.host.enqueue(pm, id, `[${updated.key} · team note] The developer continued the ticket after the turn cap. Use read_channel and hand the work on.`);
    }
    return updated;
  }

  /**
   * Stops an open ticket (queued turns are then dropped, as at the cap), or answers an open cap card with stop.
   * A ticket already stopped with no cap card waiting is a conflict.
   */
  stopTicket(id: string): Ticket {
    const t = this.existing(id);
    const card = this.openCapCard(id);
    if (t.status === 'stopped' && !card) throw new Conflict(`${t.key} is already stopped`);
    const stopped = t.status === 'stopped' ? t : this.d.tickets.setStatus(id, 'stopped');
    this.system(id, 'status', 'Ticket stopped by the developer.', card);
    this.emitTicket(stopped);
    return stopped;
  }

  private stoppedTicket(id: string): Ticket {
    const t = this.existing(id);
    if (t.status !== 'stopped') throw new Conflict(`${t.key} is not stopped`);
    return t;
  }

  /** The id of the ticket's unanswered cap card, if any. */
  private openCapCard(id: string): string | undefined {
    const log = this.d.log.list(id);
    return log.findLast((m) => isCapCard(m) && isOpenQuestionToYou(m, log))?.id;
  }
}
