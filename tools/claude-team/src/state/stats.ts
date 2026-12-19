import fs from 'node:fs';
import type { DailyStats, PersonaStatsRecord, ReaskEntry } from '../types.ts';
import { writeJsonAtomic } from './atomic.ts';
import { localDay } from './gaps.ts';

const words = (s: string): Set<string> => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

/** True when two questions are near-identical: Jaccard similarity of their 3+-letter words is at least 0.6 and both have 3+ words. */
export function isReask(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (x.size < 3 || y.size < 3) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.6;
}

const HISTORY_CAP = 50;
interface History { persona: string; channel: string; since: string[]; before: string[] }
/** Two 30-day windows: the 30d health view compares with the 30 days before it. */
const DAYS_KEPT = 60;
const REASKS_KEPT = 5;
const REASK_TEXT_MAX = 200;
interface Doc { records: PersonaStatsRecord[]; history: History[]; daily: DailyStats[]; reasks: { persona: string; entries: ReaskEntry[] }[] }

/** Per-persona counters the AI Engineer reads, plus the question history behind the re-ask count. */
export class StatsStore {
  private file: string;
  private warned = false;
  private readonly now: () => number;
  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }

  /** Logs one line until the next successful write; stats problems must not flood the console. */
  private warn(text: string): void {
    if (!this.warned) console.error(`claude-team: ${text}`);
    this.warned = true;
  }

  /**
   * The file's records and history, and whether they can be written back. A missing file reads as empty. A file
   * whose content does not parse (invalid JSON, or JSON that is not an object) is logged and moved aside to
   * `<file>.corrupt-<ms>` (best effort), then reads as empty. Any other read error (EPERM, EBUSY on Windows) is
   * logged and reads as empty for this call only: the file stays, and `writable` is false so no write replaces it.
   */
  private load(): { doc: Doc; writable: boolean } {
    const empty = (): Doc => ({ records: [], history: [], daily: [], reasks: [] });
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
    const o = raw as Partial<Doc>;
    const records = (Array.isArray(o.records) ? o.records : []).map((r) => ({ ...r, costed: r.costed ?? 0, costUsd: r.costUsd ?? 0 }));
    return {
      doc: {
        records,
        history: Array.isArray(o.history) ? o.history : [],
        daily: Array.isArray(o.daily) ? o.daily : [],
        reasks: Array.isArray(o.reasks) ? o.reasks : [],
      },
      writable: true,
    };
  }

  private read(): Doc {
    return this.load().doc;
  }

  private blank = (persona: string): PersonaStatsRecord =>
    ({ persona, turns: 0, tickets: {}, asks: {}, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0, costed: 0, costUsd: 0 });

  /** Today's row for the persona, created when missing. */
  private today(d: Doc, persona: string): DailyStats {
    const day = localDay(this.now());
    let row = d.daily.find((x) => x.persona === persona && x.day === day);
    if (!row) d.daily.push((row = { persona, day, turns: 0, costed: 0, costUsd: 0, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0 }));
    return row;
  }

  /** Best effort: stats never stop a turn or a delivery, so a failed write is logged (once per failure run) and dropped. */
  private update(persona: string, fn: (r: PersonaStatsRecord, day: DailyStats) => void, more?: (d: Doc) => void): boolean {
    try {
      const { doc: d, writable } = this.load();
      if (!writable) return false;
      let r = d.records.find((x) => x.persona === persona);
      if (!r) d.records.push((r = this.blank(persona)));
      fn(r, this.today(d, persona));
      more?.(d);
      // Calendar arithmetic, not 24h steps, so a DST change cannot drop a day that is still inside the window.
      const t = new Date(this.now());
      const oldest = localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - DAYS_KEPT, 12).getTime());
      d.daily = d.daily.filter((x) => x.day > oldest);
      writeJsonAtomic(this.file, d);
      this.warned = false;
      return true;
    } catch (e) {
      this.warn(`could not record stats: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  turn(persona: string, ticket?: string): void {
    this.update(persona, (r, day) => {
      r.turns += 1;
      day.turns += 1;
      if (ticket) r.tickets[ticket] = (r.tickets[ticket] ?? 0) + 1;
    });
  }

  ask(persona: string, ticket?: string): void {
    this.update(persona, (r) => {
      if (ticket) r.asks[ticket] = (r.asks[ticket] ?? 0) + 1;
    });
  }

  /** The persona's context was compacted in this channel: what it asked so far now counts as "before". */
  compaction(persona: string, channel: string): void {
    this.update(persona, (r, day) => { r.compactions += 1; day.compactions += 1; }, (d) => {
      const h = d.history.find((x) => x.persona === persona && x.channel === channel);
      if (h) { h.before = [...h.before, ...h.since].slice(-HISTORY_CAP); h.since = []; }
    });
  }

  /** Record a question; true (and `reasked` + 1) when it repeats one asked before the latest compaction. False when the write fails. */
  noteQuestion(persona: string, channel: string, text: string, ticketKey?: string): boolean {
    let reasked = false;
    const ok = this.update(persona, () => {}, (d) => {
      let h = d.history.find((x) => x.persona === persona && x.channel === channel);
      if (!h) d.history.push((h = { persona, channel, since: [], before: [] }));
      reasked = h.before.some((q) => isReask(text, q));
      h.since = [...h.since, text].slice(-HISTORY_CAP);
      if (!reasked) return;
      d.records.find((x) => x.persona === persona)!.reasked += 1;
      this.today(d, persona).reasked += 1;
      if (ticketKey === undefined) return;
      let log = d.reasks.find((x) => x.persona === persona);
      if (!log) d.reasks.push((log = { persona, entries: [] }));
      const entry: ReaskEntry = { text: text.slice(0, REASK_TEXT_MAX), ticket: ticketKey, at: new Date(this.now()).toISOString() };
      log.entries = [entry, ...log.entries].slice(0, REASKS_KEPT);
    });
    return ok && reasked;
  }

  capStop(persona: string): void {
    this.update(persona, (r, day) => { r.capStops += 1; day.capStops += 1; });
  }

  turnsPerTaskStop(persona: string): void {
    this.update(persona, (r, day) => { r.turnsPerTaskStops += 1; day.turnsPerTaskStops += 1; });
  }

  /** A run's cost in USD: a turn's (`turn` true, also counted as a costed turn) or a compaction's (`turn` false). */
  cost(persona: string, usd: number, turn: boolean): void {
    this.update(persona, (r, day) => {
      r.costUsd += usd;
      day.costUsd += usd;
      if (turn) { r.costed += 1; day.costed += 1; }
    });
  }

  /** Every persona's daily rows from the last 30 days, oldest day first. */
  daily(): DailyStats[] {
    return [...this.read().daily].sort((a, b) => a.day.localeCompare(b.day));
  }

  /** The persona's last re-asked ticket questions, newest first. */
  reasks(persona: string): ReaskEntry[] {
    return this.read().reasks.find((x) => x.persona === persona)?.entries ?? [];
  }

  get(persona: string): PersonaStatsRecord {
    return this.read().records.find((x) => x.persona === persona) ?? this.blank(persona);
  }

  all(): PersonaStatsRecord[] {
    return this.read().records;
  }
}
