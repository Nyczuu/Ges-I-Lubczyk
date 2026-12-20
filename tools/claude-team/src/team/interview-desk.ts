import { interviewTools } from '../claude/args.ts';
import { draftToPersona } from '../hr/offer.ts';
import { NotFound } from '../state/agreements.ts';
import type { RouterDeps } from '../router.ts';
import type { InterviewCandidate, Message, OfferGroup, Persona, Recruitment } from '../types.ts';
import { BadRequest, Conflict, type DeskHost } from './ticket-router.ts';

/** Turns one candidate may take in a recruitment, counted when each run starts. */
export const INTERVIEW_TURN_CAP = 12;
const MAX_REASON = 300;
const CAPPED = 'turn cap reached: hire or reject';

interface Options {
  /** True while a turn of this candidate is queued or running. */
  busy: (draft: string) => boolean;
  /** Queues a line for a persona's next turn, keyed `persona::channel`. */
  note: (key: string, line: string) => void;
  /** Hires one candidate of a pending offer group (writes its persona file). */
  hire: (group: string, draft: string) => Persona;
}

/**
 * Recruitment interviews (`iv-NNN` channels): one tab per candidate of an offer and its revisions. The developer
 * interviews each candidate with read-only turns, then hires one or rejects them.
 */
export class InterviewDesk {
  private host: DeskHost;
  private o: Options;

  constructor(host: DeskHost, o: Options) {
    this.host = host;
    this.o = o;
  }

  private get d(): RouterDeps {
    return this.host.deps;
  }

  private hrName(r: Recruitment): string {
    return this.d.personas.find((p) => p.id === r.hr)?.name ?? r.hr;
  }

  private emit(r: Recruitment): void {
    this.d.emit({ type: 'interview', recruitment: r });
  }

  private line(r: Recruitment, text: string, candidate?: string): Message {
    return this.host.post({ channel: r.id, author: 'system', kind: 'status', text, ...(candidate ? { candidate } : {}) });
  }

  session(id: string): Recruitment | undefined {
    return this.d.interviews.get(id);
  }

  list(): Recruitment[] {
    return this.d.interviews.list();
  }

  private existing(id: string): Recruitment {
    const r = this.session(id);
    if (!r) throw new NotFound(id);
    return r;
  }

  /** Opens the recruitment for a pending offer group, or returns the one that already interviews it. */
  start(groupId: string): Recruitment {
    const known = this.d.interviews.forGroup(groupId);
    if (known) return known;
    const group = this.d.offers.get(groupId);
    if (!group) throw new NotFound(groupId);
    if (group.status !== 'pending') throw new Conflict(`the offer is already ${group.status}`);
    const role = group.candidates[0]!.draft.role;
    const r = this.d.interviews.open({
      hr: group.by, hrChannel: group.channel, role, group: group.id,
      candidates: group.candidates.map((c) => ({ draft: c.draft.id, name: c.draft.name })),
    });
    this.emit(r);
    this.line(r, `Interview for ${role}: ${r.candidates.map((c) => c.name).join(', ')}.`);
    return r;
  }

  /** The candidate as a persona for one interview turn: its draft, with read-only tools. */
  candidatePersona(r: Recruitment, draft: string): Persona | undefined {
    const c = r.candidates.find((x) => x.draft === draft);
    const offered = c && this.d.offers.get(c.group)?.candidates.find((x) => x.draft.id === draft);
    if (!offered) return undefined;
    return { ...draftToPersona(offered.draft, ''), tools: interviewTools(offered.draft.tools) };
  }

  /** What the candidate is told about its offer: HR's brief, its pitch, the other candidates and the turn cap. */
  briefing(r: Recruitment, draft: string): { brief?: string; pitch?: string; rivals: { name: string; pitch: string }[]; turnCap: number } {
    const c = r.candidates.find((x) => x.draft === draft);
    const group = c && this.d.offers.get(c.group);
    const own = group?.candidates.find((x) => x.draft.id === draft);
    return {
      ...(group?.brief ? { brief: group.brief } : {}),
      ...(own ? { pitch: own.pitch } : {}),
      rivals: (group?.candidates ?? []).filter((x) => x.draft.id !== draft).map((x) => ({ name: x.draft.name, pitch: x.pitch })),
      turnCap: INTERVIEW_TURN_CAP,
    };
  }

  /** Why the candidate cannot take a message or a turn now, or undefined when it can. */
  private refusal(r: Recruitment, draft: string): string | undefined {
    if (r.status !== 'open') return `${r.key} is ${r.status}`;
    const c = r.candidates.find((x) => x.draft === draft);
    if (!c) return `${draft} is not a candidate in ${r.key}`;
    if (c.status !== 'open') return `${c.name} is ${c.status}`;
    if (c.turnsUsed >= INTERVIEW_TURN_CAP) return CAPPED;
    return undefined;
  }

  /** The developer's message to one candidate: posted in its tab, and the candidate answers it. */
  developerMessage(r: Recruitment, text: string, candidate: string): Message {
    const why = this.refusal(r, candidate);
    if (why) throw new Conflict(why);
    const persona = this.candidatePersona(r, candidate);
    if (!persona) throw new Conflict(`${candidate}'s offer is gone`);
    if (persona.tools.length === 0) throw new Conflict(`${persona.name} has no read-only tools to interview with`);
    const message = this.host.post({ channel: r.id, author: 'you', kind: 'text', text, candidate, to: candidate });
    this.host.enqueue(persona, r.id, text);
    return message;
  }

  /** Backstop for a queued turn: the candidate is still open and under the cap. */
  admit(id: string, draft: string): boolean {
    const r = this.session(id);
    if (!r) return false;
    const why = this.refusal(r, draft);
    if (why === CAPPED) this.line(r, CAPPED, draft);
    return why === undefined;
  }

  countTurn(id: string, draft: string): void {
    this.d.interviews.update(id, (r) => {
      const c = r.candidates.find((x) => x.draft === draft);
      if (c) c.turnsUsed += 1;
    });
  }

  private openCandidate(r: Recruitment, draft: string): InterviewCandidate {
    if (r.status !== 'open') throw new Conflict(`${r.key} is ${r.status}`);
    const c = r.candidates.find((x) => x.draft === draft);
    if (!c) throw new Conflict(`${draft} is not a candidate in ${r.key}`);
    if (c.status !== 'open') throw new Conflict(`${c.name} is ${c.status}`);
    if (this.o.busy(draft)) throw new Conflict(`${c.name} is still answering`);
    return c;
  }

  /** Rejects one candidate; HR hears it with its next turn. */
  reject(id: string, draft: string, reason?: unknown): Recruitment {
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim() === '' || /[\r\n]/.test(reason) || reason.length > MAX_REASON)) {
      throw new BadRequest(`reason must be a single line of 1 to ${MAX_REASON} characters`);
    }
    const r0 = this.existing(id);
    const c = this.openCandidate(r0, draft);
    const why = typeof reason === 'string' ? reason.trim() : undefined;
    const r = this.d.interviews.update(id, (x) => {
      const y = x.candidates.find((k) => k.draft === draft)!;
      y.status = 'rejected';
      if (why) y.reason = why;
    });
    this.line(r, `${c.name} rejected.`, draft);
    this.o.note(`${r.hr}::dm-${r.hr}`, `[${r.key}] The developer rejected ${c.name} (id ${draft}): ${why ?? 'no reason given'}.`);
    this.emit(r);
    return r;
  }

  /** Hires one open candidate of the current group; its interview session carries over to its direct channel. */
  hire(id: string, draft: string): Persona {
    const r0 = this.existing(id);
    const c = this.openCandidate(r0, draft);
    const current = r0.groups.at(-1)!;
    if (c.group !== current) throw new Conflict(`${c.name} is not in the current offer`);
    const persona = this.o.hire(current, draft);
    const r = this.d.interviews.update(id, (x) => {
      for (const k of x.candidates) {
        if (k.draft === draft) k.status = 'hired';
        else if (k.status === 'open') k.status = 'rejected';
      }
      x.status = 'hired';
    });
    this.d.sessions.copy({ persona: draft, channel: id }, { persona: draft, channel: `dm-${draft}` });
    this.line(r, `Hired ${c.name}.`, draft);
    this.emit(r);
    return persona;
  }

  /** The open recruitment whose current group is one of `groups`. */
  private interviewing(groups: string[]): Recruitment | undefined {
    return this.list().find((r) => r.status === 'open' && groups.includes(r.groups.at(-1)!));
  }

  /**
   * HR posted `group`, superseding `superseded`. An open recruitment of one of those continues with it when the role
   * is the same (a revision: kept draft ids keep their tab and session, others are withdrawn), else it closes.
   */
  noteGroup(group: OfferGroup, superseded: string[]): void {
    const open = this.interviewing(superseded);
    if (!open) return;
    const role = group.candidates[0]!.draft.role;
    const hr = this.hrName(open);
    if (role !== open.role) {
      const r = this.d.interviews.update(open.id, (x) => { x.status = 'closed'; });
      this.line(r, `Closed: ${hr} posted candidates for ${role}.`);
      this.emit(r);
      return;
    }
    const kept = new Set(open.candidates.map((c) => c.draft));
    const r = this.d.interviews.update(open.id, (x) => {
      x.groups.push(group.id);
      const offered = new Set(group.candidates.map((c) => c.draft.id));
      for (const c of x.candidates) if (c.status === 'open' && !offered.has(c.draft)) c.status = 'withdrawn';
      for (const { draft } of group.candidates) {
        const c = x.candidates.find((k) => k.draft === draft.id);
        if (!c) {
          x.candidates.push({ draft: draft.id, name: draft.name, group: group.id, status: 'open', turnsUsed: 0 });
          continue;
        }
        c.group = group.id;
        c.name = draft.name;
        c.status = 'open';
        c.turnsUsed = 0;
        delete c.reason;
      }
    });
    this.line(r, `${hr} revised the offer: ${group.candidates.map((c) => c.draft.name).join(', ')}.`);
    for (const { draft } of group.candidates) {
      if (kept.has(draft.id)) this.line(r, `${draft.name} was re-offered by ${hr}.`, draft.id);
    }
    this.emit(r);
  }

  /** The current group of an open recruitment was discarded: the recruitment closes. */
  noteDiscard(groupId: string): void {
    const open = this.interviewing([groupId]);
    if (!open) return;
    const r = this.d.interviews.update(open.id, (x) => { x.status = 'closed'; });
    this.line(r, 'Offer discarded.');
    this.emit(r);
  }
}
