import fs from 'node:fs';
import type { Ticket } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';
import { NotFound } from './agreements.ts';

const FOLDER = /^([A-Z][A-Z0-9]*)-(\d{3})-/;

function folderNames(specsDir: string): string[] {
  try {
    return fs.readdirSync(specsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

/** Most common `<PREFIX>` among `<PREFIX>-<NNN>-*` folders; ties go to the alphabetically first. */
export function inferPrefix(specsDir: string): string | null {
  const counts = new Map<string, number>();
  for (const name of folderNames(specsDir)) {
    const m = FOLDER.exec(name);
    if (m) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [prefix, n] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (best === null || n > counts.get(best)!) best = prefix;
  }
  return best;
}

// A spec folder (`GIL-006-x`) or a bare key (`GIL-006`).
const KNOWN = /^([A-Z][A-Z0-9]*)-(\d{3,})(?:-|$)/;

/**
 * `<PREFIX>-<NNN>`: one past the highest number among spec folders, existing tickets and `known` names (spec
 * folders on the base branch and keys of `team/` branches, from TicketGit.knownKeys).
 */
export function nextTicketKey(prefix: string, specsDir: string, existing: Ticket[], known: string[] = []): string {
  let max = 0;
  for (const name of folderNames(specsDir)) {
    const m = FOLDER.exec(name);
    if (m && m[1] === prefix) max = Math.max(max, Number(m[2]));
  }
  for (const name of known) {
    const m = KNOWN.exec(name);
    if (m && m[1] === prefix) max = Math.max(max, Number(m[2]));
  }
  for (const t of existing) {
    const m = /^([A-Z][A-Z0-9]*)-(\d+)$/.exec(t.key);
    if (m && m[1] === prefix) max = Math.max(max, Number(m[2]));
  }
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

/** Not stopped and no PR yet. */
export function isActive(t: Ticket): boolean {
  return t.status !== 'stopped' && !t.pr;
}

/** Active, past the gate and not waiting on another ticket. */
export function inImplementation(t: Ticket): boolean {
  return isActive(t) && t.gate === 'approved' && t.status !== 'held';
}

export class TicketStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read(): Ticket[] {
    return readJson<Ticket[]>(this.file, []);
  }

  private update(id: string, fn: (t: Ticket) => void): Ticket {
    const all = this.read();
    const found = all.find((t) => t.id === id);
    if (!found) throw new NotFound(id);
    fn(found);
    writeJsonAtomic(this.file, all);
    return { ...found, members: [...found.members] };
  }

  list(): Ticket[] {
    return this.read();
  }

  get(id: string): Ticket | undefined {
    return this.read().find((t) => t.id === id);
  }

  open(o: { key: string; title: string; openedBy: string; turnCap: number; worktree?: string; branch?: string; base?: string }): Ticket {
    const ticket: Ticket = {
      id: o.key.toLowerCase(), key: o.key, title: o.title, openedBy: o.openedBy,
      at: new Date().toISOString(), status: 'open', members: [o.openedBy], turnsUsed: 0, turnCap: o.turnCap,
    };
    if (o.worktree !== undefined) ticket.worktree = o.worktree;
    if (o.branch !== undefined) ticket.branch = o.branch;
    if (o.base !== undefined) ticket.base = o.base;
    writeJsonAtomic(this.file, [...this.read(), ticket]);
    return ticket;
  }

  addMember(id: string, persona: string): Ticket {
    return this.update(id, (t) => { if (!t.members.includes(persona)) t.members.push(persona); });
  }

  countTurn(id: string): Ticket {
    return this.update(id, (t) => { t.turnsUsed += 1; });
  }

  setStatus(id: string, status: Ticket['status']): Ticket {
    return this.update(id, (t) => { t.status = status; });
  }

  extendCap(id: string, by: number): Ticket {
    return this.update(id, (t) => { t.turnCap += by; t.status = 'open'; });
  }

  setSpec(id: string, spec: string): Ticket {
    return this.update(id, (t) => { t.spec = spec; });
  }

  approveGate(id: string): Ticket {
    return this.update(id, (t) => { t.gate = 'approved'; t.status = 'open'; });
  }

  setFiles(id: string, files: string[]): Ticket {
    return this.update(id, (t) => { t.files = [...files]; });
  }

  hold(id: string, by: string): Ticket {
    return this.update(id, (t) => { t.status = 'held'; t.heldBy = by; });
  }

  release(id: string): Ticket {
    return this.update(id, (t) => { t.status = 'open'; delete t.heldBy; });
  }

  setPr(id: string, url: string): Ticket {
    return this.update(id, (t) => { t.pr = url; });
  }
}
