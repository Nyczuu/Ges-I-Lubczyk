import path from 'node:path';
import type { Change } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** Per-persona log of edits made from the UI, kept at `memory/<persona>/changes.json`. */
export class ChangeLog {
  private memoryDir: string;
  constructor(memoryDir: string) {
    this.memoryDir = memoryDir;
  }

  private fileFor(persona: string): string {
    return path.join(this.memoryDir, persona, 'changes.json');
  }

  append(changes: Change[]): void {
    const byPersona = new Map<string, Change[]>();
    for (const c of changes) byPersona.set(c.persona, [...(byPersona.get(c.persona) ?? []), c]);
    for (const [persona, added] of byPersona) {
      const file = this.fileFor(persona);
      writeJsonAtomic(file, [...readJson<Change[]>(file, []), ...added]);
    }
  }

  /** Newest first. */
  list(persona: string): Change[] {
    return readJson<Change[]>(this.fileFor(persona), []).slice().reverse();
  }
}
