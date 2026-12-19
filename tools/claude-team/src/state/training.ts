import { randomUUID } from 'node:crypto';
import type { FitRecord, ToolReview, TrainingCard, TrainingSession } from '../types.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** One JSON file per kind of training state. */
export interface TrainingFiles { sessions: string; cards: string }

/** Training sessions (`tr-NNN` channels) and the training or recruit cards they produce. */
export class TrainingStore {
  private f: TrainingFiles;
  constructor(files: TrainingFiles) {
    this.f = files;
  }

  private sessions = () => readJson<TrainingSession[]>(this.f.sessions, []);
  private cards = () => readJson<TrainingCard[]>(this.f.cards, []);

  /** Loads the sessions, finds `id`, applies `fn` and writes them back. */
  private update(id: string, fn: (s: TrainingSession) => void): TrainingSession {
    const all = this.sessions();
    const s = all.find((x) => x.id === id);
    if (!s) throw new NotFound(id);
    fn(s);
    writeJsonAtomic(this.f.sessions, all);
    return structuredClone(s);
  }

  // --- sessions ---

  open(o: Omit<TrainingSession, 'id' | 'key' | 'status' | 'turnsUsed' | 'at' | 'toolReviews' | 'fit'>): TrainingSession {
    const all = this.sessions();
    const highest = all.reduce((n, s) => Math.max(n, Number.parseInt(s.id.slice(3), 10) || 0), 0);
    const id = `tr-${String(highest + 1).padStart(3, '0')}`;
    const session: TrainingSession = { ...o, id, key: id.toUpperCase(), toolReviews: [], status: 'open', turnsUsed: 0, at: new Date().toISOString() };
    all.push(session);
    writeJsonAtomic(this.f.sessions, all);
    return structuredClone(session);
  }

  get(id: string): TrainingSession | undefined {
    const s = this.sessions().find((x) => x.id === id);
    return s && structuredClone(s);
  }

  all(): TrainingSession[] {
    return this.sessions();
  }

  setStatus(id: string, status: TrainingSession['status']): TrainingSession {
    return this.update(id, (s) => {
      if (s.status === 'closed') throw new AlreadyDecided(id);
      s.status = status;
    });
  }

  countTurn(id: string): TrainingSession {
    return this.update(id, (s) => {
      s.turnsUsed += 1;
    });
  }

  /** The team lead's fit verdict; a later one replaces the earlier. */
  setFit(id: string, fit: FitRecord): TrainingSession {
    return this.update(id, (s) => {
      s.fit = fit;
    });
  }

  /** The AI Engineer's review of one exact tool string; a later review of the same string replaces the earlier. */
  addToolReview(id: string, r: ToolReview): TrainingSession {
    return this.update(id, (s) => {
      s.toolReviews = [...s.toolReviews.filter((x) => x.tool !== r.tool), r];
    });
  }

  // --- cards ---

  /** A new card; it supersedes the session's pending card and marks the session proposed. */
  propose(o: Omit<TrainingCard, 'id' | 'status' | 'at'>): TrainingCard {
    const sessions = this.sessions();
    const s = sessions.find((x) => x.id === o.session);
    if (!s) throw new NotFound(o.session);
    if (s.status !== 'open' && s.status !== 'proposed') throw new AlreadyDecided(o.session);
    const cards = this.cards();
    for (const c of cards) if (c.session === o.session && c.status === 'pending') c.status = 'superseded';
    const card: TrainingCard = { ...o, id: randomUUID(), status: 'pending', at: new Date().toISOString() };
    cards.push(card);
    s.status = 'proposed';
    writeJsonAtomic(this.f.cards, cards);
    writeJsonAtomic(this.f.sessions, sessions);
    return structuredClone(card);
  }

  card(id: string): TrainingCard | undefined {
    const c = this.cards().find((x) => x.id === id);
    return c && structuredClone(c);
  }

  /** Every card, oldest first. */
  allCards(): TrainingCard[] {
    return this.cards();
  }

  /** Every card still waiting on the developer, oldest first. */
  pendingCards(): TrainingCard[] {
    return this.cards().filter((c) => c.status === 'pending');
  }

  decide(id: string, status: 'applied' | 'dropped' | 'recruited' | 'dismissed'): TrainingCard {
    const cards = this.cards();
    const c = cards.find((x) => x.id === id);
    if (!c) throw new NotFound(id);
    if (c.status !== 'pending') throw new AlreadyDecided(id);
    c.status = status;
    writeJsonAtomic(this.f.cards, cards);
    return structuredClone(c);
  }
}
