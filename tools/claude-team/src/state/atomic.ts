import fs from 'node:fs';
import path from 'node:path';

/** Windows refuses a rename onto a file another process (an indexer, an antivirus scan) briefly holds open. */
const TRANSIENT = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_TRIES = 10;
const blockFor = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * Write via temp file + rename so a crash never leaves a half-written file. A rename Windows refuses for a moment is
 * retried with a short, growing back-off (under 0.6 s in all); any other error, or the last refusal, is rethrown and
 * the temp file removed. A failed write of the temp file removes it too. `rename` and `wait` are test seams.
 */
export function writeTextAtomic(
  file: string, text: string,
  o: { rename?: (from: string, to: string) => void; wait?: (ms: number) => void } = {},
): void {
  const rename = o.rename ?? fs.renameSync;
  const wait = o.wait ?? blockFor;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
  } catch (e) {
    // A failed write (a full disk) can leave a partial temp file behind.
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      rename(tmp, file);
      return;
    } catch (e) {
      if (!TRANSIENT.has((e as NodeJS.ErrnoException).code ?? '') || attempt >= RENAME_TRIES) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      wait(attempt * 10);
    }
  }
}

export function writeJsonAtomic(
  file: string, data: unknown,
  o: { rename?: (from: string, to: string) => void; wait?: (ms: number) => void } = {},
): void {
  writeTextAtomic(file, JSON.stringify(data, null, 2), o);
}

export function readJson<T>(file: string, fallback: T): T {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw e;
  }
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    throw new Error(`${path.basename(file)}: invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}
