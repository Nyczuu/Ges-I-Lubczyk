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

  /** Copies one entry (session id and started) to another key; nothing happens when the source has no entry. */
  copy(from: { persona: string; channel: string }, to: { persona: string; channel: string }): void {
    const data = readJson<Record<string, SessionEntry>>(this.file, {});
    const entry = data[this.key(from.persona, from.channel)];
    if (!entry) return;
    data[this.key(to.persona, to.channel)] = { ...entry };
    writeJsonAtomic(this.file, data);
  }

  markStarted(persona: string, channel: string): void {
    const data = readJson<Record<string, SessionEntry>>(this.file, {});
    const k = this.key(persona, channel);
    data[k] = { sessionId: data[k]?.sessionId ?? randomUUID(), started: true };
    writeJsonAtomic(this.file, data);
  }
}
