import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { GapCard } from '../types.ts';
import { NotFound } from './agreements.ts';
import { writeJsonAtomic } from './atomic.ts';

type Proposal = Omit<GapCard, 'id' | 'key' | 'status' | 'at'>;

/** HR's gap cards (GC-), one JSON file. */
export class GapCardStore {
  private file: string;
  private warned = false;
  constructor(file: string) {
    this.file = file;
  }

  /** Logs one line until the next successful write; gap card problems must not flood the console. */
  private warn(text: string): void {
    if (!this.warned) console.error(`claude-team: ${text}`);
    this.warned = true;
  }

  /**
   * The file's cards, and whether they can be written back. A missing file reads as empty. Content that does not
   * parse (invalid JSON, or JSON that is not an array) is logged and moved aside to `<file>.corrupt-<ms>` (best
   * effort), then reads as empty. Any other read error is logged and reads as empty for this call only: the file
   * stays, and `writable` is false so `add` and `update` throw rather than replace it.
   */
  private load(): { cards: GapCard[]; writable: boolean } {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { cards: [], writable: true };
      this.warn(`could not read ${this.file}: ${e instanceof Error ? e.message : String(e)}`);
      return { cards: [], writable: false };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      raw = e;
    }
    if (!Array.isArray(raw)) {
      const why = raw instanceof Error ? `invalid JSON: ${raw.message}` : 'not a JSON array';
      this.warn(`${this.file} is unreadable (${why}); moved aside, starting empty`);
      try { fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch { /* best effort */ }
      return { cards: [], writable: true };
    }
    return { cards: raw as GapCard[], writable: true };
  }

  /** The cards for a change; throws when the file could not be read, so nothing replaces it and no caller goes on as if stored. */
  private forWrite(): GapCard[] {
    const { cards, writable } = this.load();
    if (!writable) throw new Error(`could not read ${this.file}; not writing gap cards`);
    return cards;
  }

  private save(cards: GapCard[]): void {
    writeJsonAtomic(this.file, cards);
    this.warned = false;
  }

  /** A new pending card with the next `GC-NNN` key. Superseding an earlier card is the caller's (`update`). */
  add(o: Proposal): GapCard {
    const cards = this.forWrite();
    const highest = cards.reduce((n, c) => Math.max(n, Number.parseInt(c.key.slice(3), 10) || 0), 0);
    const card: GapCard = {
      ...structuredClone(o), id: randomUUID(), key: `GC-${String(highest + 1).padStart(3, '0')}`, status: 'pending', at: new Date().toISOString(),
    };
    cards.push(card);
    this.save(cards);
    return structuredClone(card);
  }

  get(id: string): GapCard | undefined {
    return this.load().cards.find((x) => x.id === id);
  }

  /** Every card, oldest first. */
  list(): GapCard[] {
    return this.load().cards;
  }

  /** Sets the card's status and/or offer group; throws `NotFound` for an unknown id (checked after the file was read). */
  update(id: string, patch: Partial<Pick<GapCard, 'status' | 'offerGroup'>>): GapCard {
    const cards = this.forWrite();
    const c = cards.find((x) => x.id === id);
    if (!c) throw new NotFound(id);
    if (patch.status !== undefined) c.status = patch.status;
    if (patch.offerGroup !== undefined) c.offerGroup = patch.offerGroup;
    this.save(cards);
    return structuredClone(c);
  }
}
