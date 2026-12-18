import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Agreement } from '../types.ts';
import { Conflict } from '../team/ticket-router.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** An agreement or ticket id that does not exist (HTTP 404). */
export class NotFound extends Error {
  constructor(id: string) {
    super(`not found: ${id}`);
    this.name = 'NotFound';
  }
}

export class AlreadyDecided extends Error {
  constructor(id: string) {
    super(`agreement already decided: ${id}`);
    this.name = 'AlreadyDecided';
  }
}

export class AgreementStore {
  private memoryDir: string;
  constructor(memoryDir: string) {
    this.memoryDir = memoryDir;
  }

  private file(persona: string): string {
    return path.join(this.memoryDir, persona, 'agreements.json');
  }

  private read(persona: string): Agreement[] {
    return readJson<Agreement[]>(this.file(persona), []);
  }

  private personas(): string[] {
    try {
      return fs.readdirSync(this.memoryDir, { withFileTypes: true })
        .filter((d) => d.isDirectory()).map((d) => d.name);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  propose(a: Omit<Agreement, 'id' | 'at' | 'status'>): Agreement {
    const agreement: Agreement = { ...a, id: randomUUID(), at: new Date().toISOString(), status: 'pending' };
    writeJsonAtomic(this.file(a.persona), [...this.read(a.persona), agreement]);
    return agreement;
  }

  decide(id: string, status: 'accepted' | 'rejected'): Agreement {
    for (const persona of this.personas()) {
      const all = this.read(persona);
      const found = all.find((x) => x.id === id);
      if (!found) continue;
      if (found.status !== 'pending') throw new AlreadyDecided(id);
      found.status = status;
      writeJsonAtomic(this.file(persona), all);
      return { ...found };
    }
    throw new NotFound(id);
  }

  accepted(persona: string): Agreement[] {
    return this.read(persona).filter((a) => a.status === 'accepted');
  }

  /** Every agreement of the persona, whatever its status. */
  all(persona: string): Agreement[] {
    return this.read(persona);
  }

  /** Record an agreement the developer already accepted elsewhere (an AI Engineer merge). */
  addAccepted(o: { persona: string; rule: string; why: string; withWhom: string; channel: string }): Agreement {
    const agreement: Agreement = { ...o, id: randomUUID(), at: new Date().toISOString(), status: 'accepted' };
    writeJsonAtomic(this.file(o.persona), [...this.read(o.persona), agreement]);
    return { ...agreement };
  }

  /** Take an accepted agreement out of the prompt and digest. `by` is the card id, or 'promote'. */
  retire(persona: string, id: string, by: string, status: 'retired' | 'promoted'): Agreement {
    const all = this.read(persona);
    const found = all.find((x) => x.id === id);
    if (!found) throw new NotFound(id);
    if (found.status !== 'accepted') throw new AlreadyDecided(id);
    found.status = status;
    found.retiredBy = by;
    writeJsonAtomic(this.file(persona), all);
    return { ...found };
  }

  /**
   * An AI Engineer merge in one write: re-reads the file, checks every id is still accepted (`Conflict` naming the
   * first that is not), appends the merged agreement as accepted and retires the old ones with `retiredBy = by`.
   */
  merge(persona: string, ids: string[], o: { rule: string; why: string; withWhom: string; channel: string }, by: string): { merged: Agreement; retired: Agreement[] } {
    const all = this.read(persona);
    const old = ids.map((id) => {
      const found = all.find((x) => x.id === id);
      if (!found || found.status !== 'accepted') throw new Conflict(`agreement ${id} changed; ask for a new card`);
      return found;
    });
    for (const a of old) {
      a.status = 'retired';
      a.retiredBy = by;
    }
    const merged: Agreement = { persona, ...o, id: randomUUID(), at: new Date().toISOString(), status: 'accepted' };
    writeJsonAtomic(this.file(persona), [...all, merged]);
    return { merged: { ...merged }, retired: old.map((a) => ({ ...a })) };
  }

  /** Undo a `retire`: the agreement is accepted again and `retiredBy` is cleared (a promote whose file write failed). */
  restore(persona: string, id: string): Agreement {
    const all = this.read(persona);
    const found = all.find((x) => x.id === id);
    if (!found) throw new NotFound(id);
    found.status = 'accepted';
    delete found.retiredBy;
    writeJsonAtomic(this.file(persona), all);
    return { ...found };
  }

  pending(): Agreement[] {
    return this.personas().flatMap((p) => this.read(p)).filter((a) => a.status === 'pending');
  }
}
