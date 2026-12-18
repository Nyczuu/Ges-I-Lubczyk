import { randomUUID } from 'node:crypto';
import type { OfferGroup } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';

/** Candidate groups HR posts; a group is decided once (hired or discarded) or superseded by a newer one. */
export class OfferStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read(): OfferGroup[] {
    return readJson<OfferGroup[]>(this.file, []);
  }

  /** Stores a new pending group; every pending group of the same HR in the same channel becomes `superseded`. */
  create(o: Omit<OfferGroup, 'id' | 'at' | 'status'>): OfferGroup {
    const all = this.read();
    for (const g of all) if (g.status === 'pending' && g.by === o.by && g.channel === o.channel) g.status = 'superseded';
    const group: OfferGroup = { ...o, id: randomUUID(), at: new Date().toISOString(), status: 'pending' };
    writeJsonAtomic(this.file, [...all, group]);
    return group;
  }

  get(id: string): OfferGroup | undefined {
    return this.read().find((g) => g.id === id);
  }

  pending(): OfferGroup[] {
    return this.read().filter((g) => g.status === 'pending');
  }

  decide(id: string, status: 'hired' | 'discarded', hired?: string): OfferGroup {
    const all = this.read();
    const found = all.find((g) => g.id === id);
    if (!found) throw new NotFound(id);
    if (found.status !== 'pending') throw new AlreadyDecided(id);
    found.status = status;
    if (hired !== undefined) found.hired = hired;
    writeJsonAtomic(this.file, all);
    return { ...found };
  }

  /** Puts a hired group back to pending, for a hire that failed after the group was decided. */
  reopen(id: string): OfferGroup {
    const all = this.read();
    const found = all.find((g) => g.id === id);
    if (!found) throw new NotFound(id);
    if (found.status !== 'hired') throw new AlreadyDecided(id);
    found.status = 'pending';
    delete found.hired;
    writeJsonAtomic(this.file, all);
    return { ...found };
  }
}
