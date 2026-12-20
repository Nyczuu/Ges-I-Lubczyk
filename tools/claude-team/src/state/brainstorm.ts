import { randomUUID } from 'node:crypto';
import type { BrainstormCard, BrainstormIdea, BrainstormSession } from '../types.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** One JSON file per kind of brainstorm state. */
export interface BrainstormFiles { sessions: string; cards: string }

/** Turns per member in a brainstorm's shared turn pool. */
export const BRAINSTORM_TURNS_PER_MEMBER = 6;

/** Brainstorm sessions (`bs-NNN` channels) and their proposal, line-up and outcome cards. */
export class BrainstormStore {
  private f: BrainstormFiles;
  constructor(files: BrainstormFiles) {
    this.f = files;
  }

  private sessions = () => readJson<BrainstormSession[]>(this.f.sessions, []);
  private cards = () => readJson<BrainstormCard[]>(this.f.cards, []);

  /** Loads the sessions, finds `id`, applies `fn` and writes them back. */
  private update(id: string, fn: (s: BrainstormSession) => void): BrainstormSession {
    const all = this.sessions();
    const s = all.find((x) => x.id === id);
    if (!s) throw new NotFound(id);
    fn(s);
    writeJsonAtomic(this.f.sessions, all);
    return structuredClone(s);
  }

  // --- sessions ---

  /** A new session in the line-up phase: the lead and the TechLead are its members, the pool is the lead's line-up turns. */
  open(o: Pick<BrainstormSession, 'topic' | 'context' | 'origin' | 'proposedBy' | 'source' | 'outcome' | 'lead' | 'techLead' | 'suggested'>): BrainstormSession {
    const all = this.sessions();
    const highest = all.reduce((n, s) => Math.max(n, Number.parseInt(s.id.slice(3), 10) || 0), 0);
    const id = `bs-${String(highest + 1).padStart(3, '0')}`;
    const session: BrainstormSession = {
      ...o, id, key: id.toUpperCase(), members: [o.lead, o.techLead], phase: 'lineup', ideas: {},
      turnsUsed: 0, turnCap: BRAINSTORM_TURNS_PER_MEMBER, at: new Date().toISOString(),
    };
    all.push(session);
    writeJsonAtomic(this.f.sessions, all);
    return structuredClone(session);
  }

  get(id: string): BrainstormSession | undefined {
    const s = this.sessions().find((x) => x.id === id);
    return s && structuredClone(s);
  }

  all(): BrainstormSession[] {
    return this.sessions();
  }

  setPhase(id: string, phase: BrainstormSession['phase'], closedReason?: string): BrainstormSession {
    return this.update(id, (s) => {
      if (s.phase === 'closed') throw new AlreadyDecided(id);
      s.phase = phase;
      if (closedReason !== undefined) s.closedReason = closedReason;
    });
  }

  countTurn(id: string): BrainstormSession {
    return this.update(id, (s) => {
      s.turnsUsed += 1;
    });
  }

  /** The confirmed line-up; the shared pool becomes six turns per member, turns already used still counted. */
  setMembers(id: string, members: string[]): BrainstormSession {
    return this.update(id, (s) => {
      s.members = [...members];
      s.turnCap = BRAINSTORM_TURNS_PER_MEMBER * members.length;
    });
  }

  setIdeas(id: string, member: string, ideas: BrainstormIdea[] | 'passed'): BrainstormSession {
    return this.update(id, (s) => {
      s.ideas = { ...s.ideas, [member]: ideas };
    });
  }

  // --- cards ---

  /**
   * A new pending card. It supersedes the pending card of the same kind in the same session, or for a proposal the
   * pending proposal in the same channel; those are returned so the UI can drop them.
   */
  addCard(o: Omit<BrainstormCard, 'id' | 'status' | 'at'>): { card: BrainstormCard; superseded: BrainstormCard[] } {
    const cards = this.cards();
    const superseded: BrainstormCard[] = [];
    for (const c of cards) {
      if (c.status !== 'pending' || c.kind !== o.kind) continue;
      const same = o.kind === 'proposal' ? c.channel === o.channel : c.session !== undefined && c.session === o.session;
      if (!same) continue;
      c.status = 'superseded';
      superseded.push(structuredClone(c));
    }
    const card: BrainstormCard = { ...o, id: randomUUID(), status: 'pending', at: new Date().toISOString() };
    cards.push(card);
    writeJsonAtomic(this.f.cards, cards);
    return { card: structuredClone(card), superseded };
  }

  card(id: string): BrainstormCard | undefined {
    const c = this.cards().find((x) => x.id === id);
    return c && structuredClone(c);
  }

  /** Every card, oldest first. */
  allCards(): BrainstormCard[] {
    return this.cards();
  }

  /** Every card still waiting on the developer, oldest first. */
  pendingCards(): BrainstormCard[] {
    return this.cards().filter((c) => c.status === 'pending');
  }

  /** Marks every pending card of `sessionId` superseded and returns them. */
  supersedePending(sessionId: string): BrainstormCard[] {
    const cards = this.cards();
    const out: BrainstormCard[] = [];
    for (const c of cards) {
      if (c.session !== sessionId || c.status !== 'pending') continue;
      c.status = 'superseded';
      out.push(structuredClone(c));
    }
    if (out.length > 0) writeJsonAtomic(this.f.cards, cards);
    return out;
  }

  /** Records the session a started proposal opened. */
  bindSession(cardId: string, sessionId: string): BrainstormCard {
    const cards = this.cards();
    const c = cards.find((x) => x.id === cardId);
    if (!c) throw new NotFound(cardId);
    c.session = sessionId;
    writeJsonAtomic(this.f.cards, cards);
    return structuredClone(c);
  }

  decide(id: string, status: 'started' | 'declined' | 'confirmed' | 'accepted' | 'dropped', chosen?: number): BrainstormCard {
    const cards = this.cards();
    const c = cards.find((x) => x.id === id);
    if (!c) throw new NotFound(id);
    if (c.status !== 'pending') throw new AlreadyDecided(id);
    c.status = status;
    if (chosen !== undefined) c.chosen = chosen;
    writeJsonAtomic(this.f.cards, cards);
    return structuredClone(c);
  }
}
