import { randomUUID } from 'node:crypto';
import type { Approval } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';

/** A built-in tool pattern such as `Read` or `Bash(npm test:*)`. An `mcp__` name never matches. */
export const TOOL = /^[A-Z][A-Za-z]*(\([^\r\n()]{1,200}\))?$/;
const MAX_WHY = 300;

/** The single-line, non-empty field rule shared with the other persona-written text. */
export function validWhy(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '' && v.length <= MAX_WHY && !/[\r\n]/.test(v);
}

/** Tool requests personas raise with `request_approval`; an approval is scoped to one persona in one channel. */
export class ApprovalStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read(): Approval[] {
    return readJson<Approval[]>(this.file, []);
  }

  request(o: { persona: string; channel: string; tool: string; why: string }): Approval {
    const approval: Approval = { ...o, id: randomUUID(), at: new Date().toISOString(), status: 'pending' };
    writeJsonAtomic(this.file, [...this.read(), approval]);
    return approval;
  }

  decide(id: string, status: 'approved' | 'denied'): Approval {
    const all = this.read();
    const found = all.find((a) => a.id === id);
    if (!found) throw new NotFound(id);
    if (found.status !== 'pending') throw new AlreadyDecided(id);
    found.status = status;
    writeJsonAtomic(this.file, all);
    return { ...found };
  }

  pending(): Approval[] {
    return this.read().filter((a) => a.status === 'pending');
  }

  /** The tools the developer approved for this persona in this channel. */
  granted(persona: string, channel: string): string[] {
    return [...new Set(this.read().filter((a) => a.status === 'approved' && a.persona === persona && a.channel === channel).map((a) => a.tool))];
  }
}
