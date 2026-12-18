import { randomUUID } from 'node:crypto';
import type { GapCard } from '../types.ts';
import { NotFound } from './agreements.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

type Proposal = Omit<GapCard, 'id' | 'key' | 'status' | 'at'>;

/** HR's gap cards (GC-), one JSON file. */
export class GapCardStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read = () => readJson<GapCard[]>(this.file, []);

  /** A new pending card with the next `GC-NNN` key. Superseding an earlier card is the caller's (`update`). */
  add(o: Proposal): GapCard {
    const cards = this.read();
    const highest = cards.reduce((n, c) => Math.max(n, Number.parseInt(c.key.slice(3), 10) || 0), 0);
    const card: GapCard = {
      ...structuredClone(o), id: randomUUID(), key: `GC-${String(highest + 1).padStart(3, '0')}`, status: 'pending', at: new Date().toISOString(),
    };
    cards.push(card);
    writeJsonAtomic(this.file, cards);
    return structuredClone(card);
  }

  get(id: string): GapCard | undefined {
    const c = this.read().find((x) => x.id === id);
    return c && structuredClone(c);
  }

  /** Every card, oldest first. */
  list(): GapCard[] {
    return this.read();
  }

  /** Sets the card's status and/or offer group; throws `NotFound` for an unknown id. */
  update(id: string, patch: Partial<Pick<GapCard, 'status' | 'offerGroup'>>): GapCard {
    const cards = this.read();
    const c = cards.find((x) => x.id === id);
    if (!c) throw new NotFound(id);
    if (patch.status !== undefined) c.status = patch.status;
    if (patch.offerGroup !== undefined) c.offerGroup = patch.offerGroup;
    writeJsonAtomic(this.file, cards);
    return structuredClone(c);
  }
}
