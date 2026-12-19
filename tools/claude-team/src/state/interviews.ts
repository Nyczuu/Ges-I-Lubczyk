import type { Recruitment } from '../types.ts';
import { NotFound } from './agreements.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** Recruitment interviews (`iv-NNN` channels), in one JSON file. */
export class InterviewStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read(): Recruitment[] {
    return readJson<Recruitment[]>(this.file, []);
  }

  open(o: { hr: string; hrChannel: string; role: string; group: string; candidates: { draft: string; name: string }[] }): Recruitment {
    const all = this.read();
    const highest = all.reduce((n, r) => Math.max(n, Number.parseInt(r.id.slice(3), 10) || 0), 0);
    const id = `iv-${String(highest + 1).padStart(3, '0')}`;
    const recruitment: Recruitment = {
      id, key: id.toUpperCase(), hr: o.hr, hrChannel: o.hrChannel, role: o.role, groups: [o.group],
      candidates: o.candidates.map((c) => ({ draft: c.draft, name: c.name, group: o.group, status: 'open', turnsUsed: 0 })),
      status: 'open', at: new Date().toISOString(),
    };
    writeJsonAtomic(this.file, [...all, recruitment]);
    return structuredClone(recruitment);
  }

  get(id: string): Recruitment | undefined {
    const r = this.read().find((x) => x.id === id);
    return r && structuredClone(r);
  }

  list(): Recruitment[] {
    return this.read();
  }

  /** The recruitment that interviews `group`, as its first or any later (revised) group. */
  forGroup(group: string): Recruitment | undefined {
    return this.read().find((r) => r.groups.includes(group));
  }

  /** Reads, applies `change` and writes atomically; returns a copy. Throws `NotFound` for an unknown id. */
  update(id: string, change: (r: Recruitment) => void): Recruitment {
    const all = this.read();
    const r = all.find((x) => x.id === id);
    if (!r) throw new NotFound(id);
    change(r);
    writeJsonAtomic(this.file, all);
    return structuredClone(r);
  }
}
