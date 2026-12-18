import { randomUUID } from 'node:crypto';
import { readJson, writeJsonAtomic } from './atomic.ts';

export interface SessionEntry { sessionId: string; started: boolean }

export class SessionMap {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private key(persona: string, channel: string): string {
    return `${persona}::${channel}`;
  }

  get(persona: string, channel: string): SessionEntry {
    const data = readJson<Record<string, SessionEntry>>(this.file, {});
    const k = this.key(persona, channel);
    if (!data[k]) {
      data[k] = { sessionId: randomUUID(), started: false };
      writeJsonAtomic(this.file, data);
    }
    return { ...data[k] };
  }

  markStarted(persona: string, channel: string): void {
    const data = readJson<Record<string, SessionEntry>>(this.file, {});
    const k = this.key(persona, channel);
    data[k] = { sessionId: data[k]?.sessionId ?? randomUUID(), started: true };
    writeJsonAtomic(this.file, data);
  }
}
