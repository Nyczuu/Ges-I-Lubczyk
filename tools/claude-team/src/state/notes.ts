import { readJson, writeJsonAtomic } from './atomic.ts';

/** Queued one-line notes per `<persona>::<channel>` key, kept on disk so a restart does not lose them. */
export class NoteStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  add(key: string, line: string): void {
    const data = readJson<Record<string, string[]>>(this.file, {});
    data[key] = [...(data[key] ?? []), line];
    writeJsonAtomic(this.file, data);
  }

  /** Returns the key's notes and removes them. */
  take(key: string): string[] {
    const data = readJson<Record<string, string[]>>(this.file, {});
    const lines = data[key] ?? [];
    if (lines.length > 0) {
      delete data[key];
      writeJsonAtomic(this.file, data);
    }
    return lines;
  }

  /** Puts notes back in front of anything queued meanwhile. */
  restore(key: string, lines: string[]): void {
    if (lines.length === 0) return;
    const data = readJson<Record<string, string[]>>(this.file, {});
    data[key] = [...lines, ...(data[key] ?? [])];
    writeJsonAtomic(this.file, data);
  }
}
