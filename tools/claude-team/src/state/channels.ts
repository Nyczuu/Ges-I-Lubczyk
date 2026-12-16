import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Message } from '../types.ts';

export class ChannelLog {
  private dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  private file(channel: string): string {
    return path.join(this.dir, `${channel}.jsonl`);
  }

  append(m: Omit<Message, 'id' | 'at'>): Message {
    const message: Message = { ...m, id: randomUUID(), at: new Date().toISOString() };
    fs.mkdirSync(this.dir, { recursive: true });
    fs.appendFileSync(this.file(m.channel), JSON.stringify(message) + '\n');
    return message;
  }

  list(channel: string): Message[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file(channel), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const out: Message[] = [];
    let skipped = false;
    for (const l of raw.split('\n')) {
      if (!l.trim()) continue;
      try {
        out.push(JSON.parse(l) as Message);
      } catch {
        skipped = true;
      }
    }
    if (skipped) console.warn(`claude-team: skipped unreadable line(s) in ${path.basename(this.file(channel))}`);
    return out;
  }
}
