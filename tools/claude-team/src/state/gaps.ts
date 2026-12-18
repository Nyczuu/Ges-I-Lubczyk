import fs from 'node:fs';
import type { DetectedGap, GapRecord } from '../types.ts';
import { writeJsonAtomic } from './atomic.ts';

const MAX_OFFERS = 2;

/** `YYYY-MM-DD` of `now` in local time (the day the per-day gap-turn budget counts against). */
export function localDay(now: number): string {
  const d = new Date(now);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

interface Doc { records: GapRecord[]; turns: { day: string; count: number } | null; next: number }

/** Detected gaps with their lifecycle (open, proposed, dismissed, resolved), ids that are never reused, and the per-day review-turn counter. */
export class GapStore {
  private file: string;
  private warned = false;
  constructor(file: string) {
    this.file = file;
  }

  /** Logs one line until the next successful write; gap state problems must not flood the console. */
  private warn(text: string): void {
    if (!this.warned) console.error(`claude-team: ${text}`);
    this.warned = true;
  }

  /**
   * The file's document, and whether it can be written back. A missing file reads as empty. Content that does not
   * parse (invalid JSON, or JSON that is not an object) is logged and moved aside to `<file>.corrupt-<ms>` (best
   * effort), then reads as empty. Any other read error is logged and reads as empty for this call only: the file
   * stays, and `writable` is false so no write replaces it.
   */
  private load(): { doc: Doc; writable: boolean } {
    const empty = (): Doc => ({ records: [], turns: null, next: 1 });
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { doc: empty(), writable: true };
      this.warn(`could not read ${this.file}: ${e instanceof Error ? e.message : String(e)}`);
      return { doc: empty(), writable: false };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      raw = e;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || raw instanceof Error) {
      const why = raw instanceof Error ? `invalid JSON: ${raw.message}` : 'not a JSON object';
      this.warn(`${this.file} is unreadable (${why}); moved aside, starting empty`);
      try { fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch { /* best effort */ }
      return { doc: empty(), writable: true };
    }
    const o = raw as { records?: unknown; turns?: unknown; next?: unknown };
    // A record must at least carry its id and key; a counter must be a whole number for a day, or the cap could not hold.
    const records = (Array.isArray(o.records) ? o.records : []).filter((r): r is GapRecord =>
      typeof r === 'object' && r !== null && typeof (r as GapRecord).id === 'string' && typeof (r as GapRecord).key === 'string');
    const t = o.turns as { day?: unknown; count?: unknown } | null | undefined;
    const turns = t && typeof t === 'object' && typeof t.day === 'string' && Number.isInteger(t.count) && (t.count as number) >= 0
      ? { day: t.day, count: t.count as number } : null;
    const next = typeof o.next === 'number' && o.next >= 1 ? o.next : records.length + 1;
    return { doc: { records, turns, next }, writable: true };
  }

  /** Best effort: gap bookkeeping never stops a turn, so a failed write is logged (once per failure run) and dropped. */
  private update(fn: (d: Doc) => void): boolean {
    try {
      const { doc, writable } = this.load();
      if (!writable) return false;
      fn(doc);
      writeJsonAtomic(this.file, doc);
      this.warned = false;
      return true;
    } catch (e) {
      this.warn(`could not record gaps: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  /**
   * Fold one detection pass into the stored records and return the ones that became new: a key seen for the first
   * time, a resolved key that reappears, a dismissed key whose measure rose above the one it was dismissed at, and a
   * proposed key whose card was decided (`settledMeasure` set) whose measure rose above the one it settled at.
   * Records not detected resolve. A measure change on an open record resets its offers.
   */
  reconcile(detected: DetectedGap[], now: number): GapRecord[] {
    const fresh: GapRecord[] = [];
    const seen = new Set(detected.map((g) => g.key));
    const ok = this.update((d) => {
      for (const g of detected) {
        let r = d.records.find((x) => x.key === g.key);
        if (!r) {
          r = { id: `G-${String(d.next++).padStart(3, '0')}`, key: g.key, kind: g.kind, measure: g.measure, detail: g.detail,
            wakes: g.wakes, firstSeen: new Date(now).toISOString(), status: 'open', offers: 0 };
          if (g.team !== undefined) r.team = g.team;
          if (g.persona !== undefined) r.persona = g.persona;
          d.records.push(r);
          fresh.push(r);
          continue;
        }
        const changed = r.measure !== g.measure;
        const reopened = r.status === 'resolved' || (r.status === 'dismissed' && g.measure > (r.dismissedMeasure ?? 0))
          || (r.status === 'proposed' && r.settledMeasure !== undefined && g.measure > r.settledMeasure);
        r.kind = g.kind; r.measure = g.measure; r.detail = g.detail; r.wakes = g.wakes;
        if (g.team !== undefined) r.team = g.team; else delete r.team;
        if (g.persona !== undefined) r.persona = g.persona; else delete r.persona;
        if (reopened) {
          r.status = 'open'; r.offers = 0;
          delete r.dismissedAt; delete r.dismissedMeasure; delete r.reason; delete r.cardId; delete r.settledMeasure;
          fresh.push(r);
        } else if (changed && r.status === 'open') {
          r.offers = 0;
        }
      }
      for (const r of d.records) if (!seen.has(r.key) && r.status !== 'resolved') r.status = 'resolved';
    });
    return ok ? fresh : [];
  }

  /** Records not resolved (every one whose key was in the last reconcile), in key order. */
  current(): GapRecord[] {
    return this.load().doc.records.filter((r) => r.status !== 'resolved').sort((a, b) => a.key.localeCompare(b.key));
  }

  /** Every record, resolved ones included, in key order. */
  all(): GapRecord[] {
    return this.load().doc.records.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  /** Open gaps that wake the review and have been offered fewer than twice. */
  toOffer(): GapRecord[] {
    return this.current().filter((r) => r.wakes && r.status === 'open' && r.offers < MAX_OFFERS);
  }

  /** False when the offer could not be recorded (the caller must not offer then). */
  markOffered(ids: string[]): boolean {
    return this.update((d) => { for (const r of d.records) if (ids.includes(r.id)) r.offers += 1; });
  }

  propose(id: string, cardId: string): void {
    this.update((d) => {
      const r = d.records.find((x) => x.id === id);
      if (r) { r.status = 'proposed'; r.cardId = cardId; delete r.settledMeasure; }
    });
  }

  /**
   * The card of a proposed gap left pending (recruited or applied): the gap keeps `proposed`, and records the measure
   * it had then, so only a worse measure reopens it. False when it could not be recorded.
   */
  settle(id: string): boolean {
    return this.update((d) => {
      const r = d.records.find((x) => x.id === id);
      if (r && r.status === 'proposed') r.settledMeasure = r.measure;
    });
  }

  /** False when the dismissal could not be recorded. */
  dismiss(id: string, reason?: string, now: number = Date.now()): boolean {
    return this.update((d) => {
      const r = d.records.find((x) => x.id === id);
      if (!r) return;
      r.status = 'dismissed'; r.dismissedAt = new Date(now).toISOString(); r.dismissedMeasure = r.measure;
      if (reason !== undefined) r.reason = reason;
    });
  }

  /** Review turns already spent on `day`; a counter for another day reads as 0. */
  turnsOn(day: string): number {
    const t = this.load().doc.turns;
    return t && t.day === day ? t.count : 0;
  }

  /** False when the turn could not be recorded (the caller must not run it then). */
  noteTurn(day: string): boolean {
    return this.update((d) => { d.turns = { day, count: d.turns && d.turns.day === day ? d.turns.count + 1 : 1 }; });
  }

  get(id: string): GapRecord | undefined {
    return this.load().doc.records.find((r) => r.id === id);
  }
}
