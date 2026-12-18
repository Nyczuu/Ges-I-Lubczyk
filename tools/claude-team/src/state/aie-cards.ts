import { randomUUID } from 'node:crypto';
import type { AieCard, MemoryItem, TuningItem } from '../types.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

type Item = MemoryItem | TuningItem;
type Proposal = Omit<AieCard, 'id' | 'key' | 'status' | 'at'>;

/** AI Engineer memory-cleanup (MC-) and tuning (TC-) cards, one JSON file. */
export class AieCardStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read = () => readJson<AieCard[]>(this.file, []);

  /** A new pending card; an earlier pending card of the same kind for the same persona (or the team) is superseded. */
  propose(o: Proposal): AieCard {
    if (o.kind === 'memory' && !o.persona) throw new Error('a memory card needs a persona');
    if (new Set(o.items.map((i) => i.id)).size !== o.items.length) throw new Error('duplicate item ids');
    const cards = this.read();
    const prefix = o.kind === 'memory' ? 'MC' : 'TC';
    const highest = cards.filter((c) => c.kind === o.kind)
      .reduce((n, c) => Math.max(n, Number.parseInt(c.key.slice(3), 10) || 0), 0);
    const scope = o.kind === 'memory' ? o.persona : undefined;
    for (const c of cards) if (c.kind === o.kind && c.persona === scope && c.status === 'pending') c.status = 'superseded';
    const card: AieCard = {
      ...o,
      persona: scope,
      items: o.items.map((i) => ({ ...i, status: 'pending' as const }) as Item),
      id: randomUUID(), key: `${prefix}-${String(highest + 1).padStart(3, '0')}`, status: 'pending', at: new Date().toISOString(),
    };
    if (scope === undefined) delete card.persona;
    cards.push(card);
    writeJsonAtomic(this.file, cards);
    return structuredClone(card);
  }

  get(id: string): AieCard | undefined {
    const c = this.read().find((x) => x.id === id);
    return c && structuredClone(c);
  }

  /** Every card, oldest first. */
  all(): AieCard[] {
    return this.read();
  }

  /** Every card still waiting on the developer, oldest first. */
  pending(): AieCard[] {
    return this.read().filter((c) => c.status === 'pending');
  }

  decideItem(cardId: string, itemId: string, status: 'applied' | 'skipped'): AieCard {
    const cards = this.read();
    const c = cards.find((x) => x.id === cardId);
    if (!c) throw new NotFound(cardId);
    const item = c.items.find((i) => i.id === itemId);
    if (!item) throw new NotFound(itemId);
    if (c.status === 'superseded') throw new AlreadyDecided(cardId);
    if (item.status === status) return structuredClone(c);
    if (c.status !== 'pending' || item.status !== 'pending') throw new AlreadyDecided(itemId);
    item.status = status;
    if (c.items.every((i) => i.status !== 'pending')) c.status = 'decided';
    writeJsonAtomic(this.file, cards);
    return structuredClone(c);
  }
}
