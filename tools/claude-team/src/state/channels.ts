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
    return raw.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Message);
  }
}
