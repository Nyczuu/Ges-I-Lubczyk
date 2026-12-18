import { GitError } from '../git/ticket-git.ts';
import { NotFound } from '../state/agreements.ts';
import { inImplementation, isActive, nextTicketKey } from '../state/tickets.ts';
import type { RouterDeps } from '../router.ts';
import type { Agreement, Message, Persona, Ticket } from '../types.ts';
import { deliverTeamMessage, openQuestionFor } from './delivery.ts';
import { splitMention } from './mention.ts';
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

/** The request itself is malformed (HTTP 400). */
export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequest';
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
  noteAgreement(a: Agreement): void;
}

export type DeclareFilesResult =
  | { ok: true; held: boolean; overlap: { ticket: string; files: string[] }[] }
  | { ok: false; status: 400 | 403; error: string };

export type OpenPrResult =
  | { ok: true; url: string }
  | { ok: false; status: 400 | 403 | 409; error: string };

const MAX_PR_BODY = 2000;
const CAP_EXTENSION = 30;
const MAX_FILES = 200;
const MAX_PATH = 300;
/** Roles that only join a ticket once the developer has approved its spec. */
const GATED_ROLES = ['Developer', 'QA'];
const SPEC_DIR = 'Docs/Specs/';
const READY_FOR_GATE = 'Ready for the spec gate';

/** Validates and normalises declared paths: `\` becomes `/`, a leading `./` goes; null when any entry is bad. */
function normaliseFiles(input: unknown): string[] | null {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_FILES) return null;
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string' || raw.length < 1 || raw.length > MAX_PATH || /[\r\n]/.test(raw)) return null;
    let f = raw.replace(/\\/g, '/');
    while (f.startsWith('./')) f = f.slice(2);
    if (f === '' || f.startsWith('/') || /^[A-Za-z]:/.test(f) || f.split('/').includes('..')) return null;
    out.push(f);
  }
  return out;
}

/** Equal, or one is a directory (ends with `/`) that is a prefix of the other; returns the more specific one. */
function overlapOf(a: string, b: string): string | undefined {
  if (a === b) return a;
  if (a.endsWith('/') && b.startsWith(a)) return b;
  if (b.endsWith('/') && a.startsWith(b)) return a;
  return undefined;
}

/** Ticket-channel rules: who a message goes to, membership, questions to the developer, and the turn cap. */
export class TicketDesk {
  private host: DeskHost;
  /** Ticket ids with a draft PR being opened right now. */
  private opening = new Set<string>();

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
    const key = nextTicketKey(this.d.ticketPrefix, this.d.specsDir, this.d.tickets.list(), this.d.git.knownKeys());
    // A GitError propagates before anything is stored.
    const git = this.d.git.create(key.toLowerCase());
    const ticket = this.d.tickets.open({ key, title, openedBy: author, turnCap: this.d.settings.get().ticketTurnCap, ...git });
    this.emitTicket(ticket);
    return ticket;
  }

  /**
   * PM only: renames a ticket after its scope changed, so the board and header stop showing the old goal.
   * Posts one `system` line with the old title; a title equal to the current one changes nothing.
   */
  retitle(author: string, id: string, title: string): Ticket {
    if (this.persona(author)?.role !== 'PM') throw new Forbidden('only the PM can rename a ticket');
    const ticket = this.existing(id);
    if (ticket.title === title) return ticket;
    const updated = this.d.tickets.setTitle(id, title);
    this.emitTicket(updated);
    this.system(id, 'status', `${this.name(author)} renamed ${ticket.key} (was: ${ticket.title}).`);
    return updated;
  }

  /** Developer message: to the asker when it answers an open question, else to a leading `@<id>`, else to the PM. */
  developerMessage(ticket: Ticket, text: string, replyTo?: string): Message {
    const log = this.d.log.list(ticket.id);
    const ref = replyTo ? log.find((m) => m.id === replyTo) : undefined;
    // A reply to the open gate card (asking for changes) goes to the PM and takes the ticket out of the gate.
    if (ref?.card === 'gate' && isOpenQuestionToYou(ref, log) && ticket.status === 'ready-for-gate') {
      this.emitTicket(this.d.tickets.setStatus(ticket.id, 'open'));
    }
    const question = openQuestionFor(log, replyTo, (id) => this.persona(id) !== undefined);

    let to = ticket.members[0]!;
    let body = text;
    if (question) {
      to = question.author;
    } else {
      const m = splitMention(text, (id) => this.persona(id) !== undefined);
      if (m) {
        to = m.id;
        body = m.body;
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
    const { message, ticket: current } = deliverTeamMessage(this.host, {
      ticket, author: persona, log, message: v.message,
      join: (target) => this.join(ticket, target.id),
      mirror: (t, asker, text) => this.mirror(t, asker, text),
    });

    // Only an open ticket not yet approved goes to the gate; a held or approved one keeps its state.
    if (message.type === 'status' && author === current.members[0] && message.text.startsWith(READY_FOR_GATE)
      && current.status === 'open' && current.gate !== 'approved') {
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
    const card = this.openGateCard(id);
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
    if (t.status === 'held') {
      const by = (t.heldBy ? this.d.tickets.get(t.heldBy)?.key : undefined) ?? t.heldBy ?? 'another ticket';
      this.system(t.id, 'system', `Dropped a turn for ${persona.name}: ${t.key} is held until ${by} has its draft PR.`);
      return false;
    }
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
      this.releaseHeldBy(t.id);
      // After the stop and the card, so the ticket stops even if recording fails.
      this.d.stats.capStop(persona.id);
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
    let updated = this.d.tickets.extendCap(id, CAP_EXTENSION);
    // Stopped while waiting at the gate: it goes back there, so its open card can still be approved.
    if (updated.gate !== 'approved' && this.openGateCard(id)) updated = this.d.tickets.setStatus(id, 'ready-for-gate');
    this.system(id, 'status', `Ticket continued with ${CAP_EXTENSION} more turns.`, card);
    this.emitTicket(updated);
    // Turns dropped while stopped are gone, so the PM picks the work up again.
    const pm = this.persona(updated.members[0]!);
    if (pm) {
      this.host.enqueue(pm, id, `[${updated.key} · team note] The developer continued the ticket. Use read_channel and hand the work on.`);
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
    // A held ticket loses its blocker link, and its overlap card is closed so it cannot get stuck open.
    if (t.status === 'held') {
      const log = this.d.log.list(id);
      const overlapCard = log.findLast((m) => m.card === 'overlap' && isOpenQuestionToYou(m, log));
      this.d.tickets.release(id);
      if (overlapCard) this.system(id, 'system', 'Ticket stopped; overlap no longer pending.', overlapCard.id);
    }
    const stopped = t.status === 'stopped' ? t : this.d.tickets.setStatus(id, 'stopped');
    this.system(id, 'status', 'Ticket stopped by the developer.', card);
    this.emitTicket(stopped);
    this.releaseHeldBy(id);
    return stopped;
  }

  private stoppedTicket(id: string): Ticket {
    const t = this.existing(id);
    if (t.status !== 'stopped') throw new Conflict(`${t.key} is not stopped`);
    return t;
  }

  /** The ticket's unanswered gate card, if any. */
  private openGateCard(id: string): Message | undefined {
    const log = this.d.log.list(id);
    return log.findLast((m) => m.card === 'gate' && isOpenQuestionToYou(m, log));
  }

  /** The id of the ticket's unanswered cap card, if any. */
  private openCapCard(id: string): string | undefined {
    const log = this.d.log.list(id);
    return log.findLast((m) => isCapCard(m) && isOpenQuestionToYou(m, log))?.id;
  }

  /** A Developer declares the files the ticket will change; an overlap with a running ticket holds this one. */
  declareFiles(author: string, channel: string, input: unknown): DeclareFilesResult {
    const ticket = this.d.tickets.get(channel);
    if (!ticket) return { ok: false, status: 400, error: `unknown channel ${channel}` };
    const persona = this.persona(author);
    if (!persona || persona.role !== 'Developer' || !ticket.members.includes(author)) {
      return { ok: false, status: 403, error: `only a Developer on ${ticket.key} can declare files` };
    }
    if (!isActive(ticket)) return { ok: false, status: 403, error: `${ticket.key} is not active` };
    if (ticket.gate !== 'approved') return { ok: false, status: 403, error: `the spec gate of ${ticket.key} is not approved yet` };
    const files = normaliseFiles(input);
    if (!files) {
      return { ok: false, status: 400, error: `files must be 1 to ${MAX_FILES} relative paths of at most ${MAX_PATH} characters, without '..'` };
    }
    let current = this.d.tickets.setFiles(ticket.id, files);
    this.emitTicket(current);

    const overlap: { ticket: string; files: string[] }[] = [];
    let blocker: Ticket | undefined;
    for (const other of this.d.tickets.list()) {
      if (other.id === ticket.id || !inImplementation(other) || !other.files) continue;
      const shared = new Set<string>();
      for (const a of files) for (const b of other.files) {
        const hit = overlapOf(a, b);
        if (hit) shared.add(hit);
      }
      if (shared.size === 0) continue;
      overlap.push({ ticket: other.key, files: [...shared] });
      blocker ??= other;
    }

    // A ticket that is already waiting keeps its blocker and its open card.
    if (blocker && current.status !== 'held') {
      current = this.d.tickets.hold(ticket.id, blocker.id);
      const shown = overlap[0]!.files.slice(0, 5).join(', ');
      const card = this.host.post({
        channel: ticket.id, author: 'system', kind: 'team', type: 'question', to: 'you', blocking: true,
        card: 'overlap', options: ['parallel', 'hold'],
        text: `${ticket.key} touches files ${blocker.key} is changing: ${shown}. Run both in parallel, or hold ${ticket.key} until ${blocker.key} has its draft PR?`,
      });
      this.mirror(current, 'File overlap', card.text);
      this.emitTicket(current);
    }
    return { ok: true, held: current.status === 'held', overlap };
  }

  /** The ticket's PM opens its draft PR through the backend (push + `gh pr create`); only a GitError is handled here. */
  async openDraftPr(author: string, channel: string, body: unknown): Promise<OpenPrResult> {
    const ticket = this.d.tickets.get(channel);
    if (!ticket) return { ok: false, status: 400, error: `unknown channel ${channel}` };
    if (author !== ticket.members[0] || this.persona(author)?.role !== 'PM') {
      return { ok: false, status: 403, error: `only the PM of ${ticket.key} can open its draft PR` };
    }
    if (ticket.gate !== 'approved') return { ok: false, status: 403, error: `the spec gate of ${ticket.key} is not approved yet` };
    if (!ticket.worktree) return { ok: false, status: 409, error: `${ticket.key} has no worktree` };
    if (ticket.pr) return { ok: false, status: 409, error: `${ticket.key} already has a draft PR: ${ticket.pr}` };
    if (this.opening.has(ticket.id)) return { ok: false, status: 409, error: `${ticket.key} draft PR already in progress` };
    if (typeof body !== 'string' || body.length < 1 || body.length > MAX_PR_BODY) {
      return { ok: false, status: 400, error: `body must be 1 to ${MAX_PR_BODY} characters` };
    }

    this.opening.add(ticket.id);
    try {
      let url: string;
      try {
        url = await this.d.git.openDraftPr({
          worktree: ticket.worktree, branch: ticket.branch!, base: ticket.base!,
          title: `${ticket.key} ${ticket.title}`, body: ticket.spec ? `${body}\n\nSpec: ${ticket.spec}` : body,
        });
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
        this.system(ticket.id, 'system', `Draft PR failed: ${e.message}`);
        return { ok: false, status: 409, error: e.message };
      }
      const updated = this.d.tickets.setPr(ticket.id, url);
      this.system(ticket.id, 'status', `Draft PR opened: ${url}`);
      this.emitTicket(updated);
      this.releaseHeldBy(ticket.id);
      return { ok: true, url };
    } finally {
      this.opening.delete(ticket.id);
    }
  }

  /** Answers an open overlap card: `parallel` releases the ticket and wakes its Developers; `hold` keeps it waiting. */
  resolveOverlap(id: string, action: 'parallel' | 'hold'): Ticket {
    const t = this.existing(id);
    const log = this.d.log.list(id);
    const card = log.findLast((m) => m.card === 'overlap' && isOpenQuestionToYou(m, log));
    if (!card || t.status !== 'held') throw new Conflict(`${t.key} has no open overlap question`);
    const blocker = (t.heldBy ? this.d.tickets.get(t.heldBy)?.key : undefined) ?? t.heldBy ?? 'another ticket';
    if (action === 'hold') {
      this.system(id, 'status', `Held: ${t.key} waits for ${blocker}.`, card.id);
      return t;
    }
    const released = this.d.tickets.release(id);
    this.system(id, 'status', `Parallel: ${t.key} runs alongside ${blocker}.`, card.id);
    this.emitTicket(released);
    this.wakeDevelopers(released, `The developer let ${t.key} run in parallel with ${blocker}. Continue.`);
    return released;
  }

  /** Releases every ticket waiting for `blockerId` (it opened a PR or stopped) and wakes their Developers. */
  releaseHeldBy(blockerId: string): void {
    const blocker = this.d.tickets.get(blockerId);
    for (const t of this.d.tickets.list()) {
      if (t.status !== 'held' || t.heldBy !== blockerId) continue;
      const log = this.d.log.list(t.id);
      const card = log.findLast((m) => m.card === 'overlap' && isOpenQuestionToYou(m, log));
      const key = blocker?.key ?? blockerId;
      const released = this.d.tickets.release(t.id);
      if (card) this.system(t.id, 'system', `Released: ${key} no longer blocks.`, card.id);
      this.emitTicket(released);
      this.wakeDevelopers(released, `${key} is done or stopped; ${t.key} is released. Continue.`);
    }
  }

  private wakeDevelopers(ticket: Ticket, note: string): void {
    for (const id of ticket.members) {
      const p = this.persona(id);
      if (p?.role === 'Developer') this.host.enqueue(p, ticket.id, `[${ticket.key} · team note] ${note}`);
    }
  }
}
