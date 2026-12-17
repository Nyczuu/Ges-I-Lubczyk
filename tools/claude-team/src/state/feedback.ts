import { randomUUID } from 'node:crypto';
import type { ChangeProposal, FeedbackSession } from '../types.ts';
import { Conflict } from '../team/ticket-router.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

interface Data { sessions: FeedbackSession[]; proposals: ChangeProposal[] }

/** Feedback sessions (`fb-NNN` channels) and the change cards they produce, in one JSON file. */
export class FeedbackStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read(): Data {
    return readJson<Data>(this.file, { sessions: [], proposals: [] });
  }

  private write(d: Data): void {
    writeJsonAtomic(this.file, d);
  }

  open(o: { persona: string; hr: string; feedback: string }): FeedbackSession {
    const d = this.read();
    const existing = d.sessions.find((s) => s.persona === o.persona && (s.status === 'open' || s.status === 'proposed'));
    if (existing) throw new Conflict(`${o.persona} already has an open feedback session (${existing.key})`);
    const highest = d.sessions.reduce((n, s) => Math.max(n, Number.parseInt(s.id.slice(3), 10) || 0), 0);
    const id = `fb-${String(highest + 1).padStart(3, '0')}`;
    const session: FeedbackSession = {
      id, key: id.toUpperCase(), persona: o.persona, hr: o.hr, feedback: o.feedback,
      status: 'open', turnsUsed: 0, at: new Date().toISOString(),
    };
    d.sessions.push(session);
    this.write(d);
    return { ...session };
  }

  get(id: string): FeedbackSession | undefined {
    const s = this.read().sessions.find((x) => x.id === id);
    return s && { ...s };
  }

  list(): FeedbackSession[] {
    return this.read().sessions;
  }

  openFor(persona: string): FeedbackSession | undefined {
    return this.list().find((s) => s.persona === persona && (s.status === 'open' || s.status === 'proposed'));
  }

  setStatus(id: string, status: FeedbackSession['status']): FeedbackSession {
    const d = this.read();
    const s = d.sessions.find((x) => x.id === id);
    if (!s) throw new NotFound(id);
    s.status = status;
    if (status === 'closed') {
      for (const x of d.proposals) if (x.session === id && x.status === 'pending') x.status = 'superseded';
    }
    this.write(d);
    return { ...s };
  }

  countTurn(id: string): number {
    const d = this.read();
    const s = d.sessions.find((x) => x.id === id);
    if (!s) throw new NotFound(id);
    s.turnsUsed += 1;
    this.write(d);
    return s.turnsUsed;
  }

  propose(p: Omit<ChangeProposal, 'id' | 'at' | 'status'>): ChangeProposal {
    const d = this.read();
    const s = d.sessions.find((x) => x.id === p.session);
    if (!s) throw new NotFound(p.session);
    if (s.status !== 'open' && s.status !== 'proposed') throw new Conflict(`${s.key} is ${s.status}, it cannot take a new proposal`);
    for (const x of d.proposals) if (x.session === p.session && x.status === 'pending') x.status = 'superseded';
    const proposal: ChangeProposal = { ...p, id: randomUUID(), at: new Date().toISOString(), status: 'pending' };
    d.proposals.push(proposal);
    s.status = 'proposed';
    this.write(d);
    return { ...proposal };
  }

  getProposal(id: string): ChangeProposal | undefined {
    const p = this.read().proposals.find((x) => x.id === id);
    return p && { ...p };
  }

  pendingProposal(session: FeedbackSession): ChangeProposal | undefined {
    return this.read().proposals.find((x) => x.session === session.id && x.status === 'pending');
  }

  /** Every proposal still waiting on the developer, oldest first. */
  pendingProposals(): ChangeProposal[] {
    return this.read().proposals.filter((x) => x.status === 'pending');
  }

  decideProposal(id: string, status: 'applied' | 'dropped'): ChangeProposal {
    const d = this.read();
    const p = d.proposals.find((x) => x.id === id);
    if (!p) throw new NotFound(id);
    if (p.status !== 'pending') throw new AlreadyDecided(id);
    const s = d.sessions.find((x) => x.id === p.session);
    if (s && s.status !== 'proposed') throw new AlreadyDecided(id);
    p.status = status;
    if (s) s.status = status;
    this.write(d);
    return { ...p };
  }
}
