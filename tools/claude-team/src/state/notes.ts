import { readJson, writeJsonAtomic } from './atomic.ts';

/** Queued one-line notes per `<persona>::<channel>` key, kept on disk so a restart does not lose them. */
export class NoteStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  /** Notes only reinforce what the system prompt already says, so an unreadable file counts as empty. */
  private read(): Record<string, string[]> {
    try {
      return readJson<Record<string, string[]>>(this.file, {});
    } catch (e) {
      console.warn(`claude-team: ignoring unreadable notes file: ${e instanceof Error ? e.message : String(e)}`);
      return {};
    }
  }

  add(key: string, line: string): void {
    const data = this.read();
    data[key] = [...(data[key] ?? []), line];
    writeJsonAtomic(this.file, data);
  }

  /** Returns the key's notes and removes them. */
  take(key: string): string[] {
    const data = this.read();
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
    const data = this.read();
    data[key] = [...lines, ...(data[key] ?? [])];
    writeJsonAtomic(this.file, data);
  }
}
