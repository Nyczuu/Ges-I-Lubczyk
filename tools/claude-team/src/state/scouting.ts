import { randomUUID } from 'node:crypto';
import type { ScoutingSession, SkipRecord, SourceFetch, SourceReview, SuggestionCard } from '../types.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** One JSON file per kind of scouting state. */
export interface ScoutingFiles { sessions: string; cards: string; skips: string; fetches: string; reviews: string }

const newest = <T extends { at: string }>(rows: T[]): T | undefined =>
  rows.reduce<T | undefined>((best, r) => (!best || Date.parse(r.at) >= Date.parse(best.at) ? r : best), undefined);

/** Skill-scouting sessions (`sc-NNN` channels), the suggestion cards they produce, skips and fetched/reviewed sources. */
export class ScoutingStore {
  private f: ScoutingFiles;
  constructor(files: ScoutingFiles) {
    this.f = files;
  }

  private sessions = () => readJson<ScoutingSession[]>(this.f.sessions, []);
  private cards = () => readJson<SuggestionCard[]>(this.f.cards, []);

  // --- sessions ---

  open(o: Omit<ScoutingSession, 'id' | 'key' | 'status' | 'turnsUsed' | 'at'>): ScoutingSession {
    const all = this.sessions();
    const highest = all.reduce((n, s) => Math.max(n, Number.parseInt(s.id.slice(3), 10) || 0), 0);
    const id = `sc-${String(highest + 1).padStart(3, '0')}`;
    const session: ScoutingSession = { ...o, id, key: id.toUpperCase(), status: 'open', turnsUsed: 0, at: new Date().toISOString() };
    all.push(session);
    writeJsonAtomic(this.f.sessions, all);
    return { ...session };
  }

  get(id: string): ScoutingSession | undefined {
    const s = this.sessions().find((x) => x.id === id);
    return s && { ...s };
  }

  all(): ScoutingSession[] {
    return this.sessions();
  }

  setStatus(id: string, status: ScoutingSession['status']): ScoutingSession {
    const all = this.sessions();
    const s = all.find((x) => x.id === id);
    if (!s) throw new NotFound(id);
    if (s.status === 'closed') throw new AlreadyDecided(id);
    s.status = status;
    writeJsonAtomic(this.f.sessions, all);
    return { ...s };
  }

  countTurn(id: string): ScoutingSession {
    const all = this.sessions();
    const s = all.find((x) => x.id === id);
    if (!s) throw new NotFound(id);
    s.turnsUsed += 1;
    writeJsonAtomic(this.f.sessions, all);
    return { ...s };
  }

  // --- cards ---

  propose(o: Omit<SuggestionCard, 'id' | 'status' | 'at'>): SuggestionCard {
    const sessions = this.sessions();
    const s = sessions.find((x) => x.id === o.session);
    if (!s) throw new NotFound(o.session);
    if (s.status !== 'open' && s.status !== 'proposed') throw new AlreadyDecided(o.session);
    const cards = this.cards();
    for (const c of cards) if (c.session === o.session && c.persona === o.persona && c.status === 'pending') c.status = 'superseded';
    const card: SuggestionCard = { ...o, items: o.items.map((i) => ({ ...i, status: 'pending' as const })), id: randomUUID(), status: 'pending', at: new Date().toISOString() };
    cards.push(card);
    s.status = 'proposed';
    writeJsonAtomic(this.f.cards, cards);
    writeJsonAtomic(this.f.sessions, sessions);
    return structuredClone(card);
  }

  card(id: string): SuggestionCard | undefined {
    const c = this.cards().find((x) => x.id === id);
    return c && structuredClone(c);
  }

  /** Every card, oldest first. */
  allCards(): SuggestionCard[] {
    return this.cards();
  }

  /** Every card still waiting on the developer, oldest first. */
  pendingCards(): SuggestionCard[] {
    return this.cards().filter((c) => c.status === 'pending');
  }

  decideItem(cardId: string, itemId: string, status: 'added' | 'skipped'): SuggestionCard {
    const cards = this.cards();
    const c = cards.find((x) => x.id === cardId);
    if (!c) throw new NotFound(cardId);
    const item = c.items.find((i) => i.id === itemId);
    if (!item) throw new NotFound(itemId);
    if (c.status === 'superseded') throw new AlreadyDecided(cardId);
    if (item.status === status) return structuredClone(c);
    if (c.status !== 'pending' || item.status !== 'pending') throw new AlreadyDecided(itemId);
    item.status = status;
    if (c.items.every((i) => i.status !== 'pending')) c.status = 'decided';
    writeJsonAtomic(this.f.cards, cards);
    return structuredClone(c);
  }

  // --- skips ---

  skip(persona: string, uses: string): void {
    const all = readJson<SkipRecord[]>(this.f.skips, []);
    if (all.some((s) => s.persona === persona && s.uses === uses)) return;
    all.push({ persona, uses, at: new Date().toISOString() });
    writeJsonAtomic(this.f.skips, all);
  }

  skipped(persona: string): string[] {
    return readJson<SkipRecord[]>(this.f.skips, []).filter((s) => s.persona === persona).map((s) => s.uses);
  }

  // --- fetches and reviews ---

  noteFetch(f: SourceFetch): void {
    const all = readJson<SourceFetch[]>(this.f.fetches, []);
    all.push(f);
    writeJsonAtomic(this.f.fetches, all);
  }

  latestFetch(repo: string): SourceFetch | undefined {
    return newest(readJson<SourceFetch[]>(this.f.fetches, []).filter((x) => x.repo === repo));
  }

  noteReview(r: SourceReview): void {
    const all = readJson<SourceReview[]>(this.f.reviews, []);
    all.push(r);
    writeJsonAtomic(this.f.reviews, all);
  }

  latestReview(repo: string): SourceReview | undefined {
    return newest(readJson<SourceReview[]>(this.f.reviews, []).filter((x) => x.repo === repo));
  }
}
