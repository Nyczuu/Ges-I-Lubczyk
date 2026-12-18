import fs from 'node:fs';
import path from 'node:path';
import type { TeamEvent, TeamSettings } from '../types.ts';
import { writeJsonAtomic } from './atomic.ts';

/** The allowed range per key; `integer` keys reject fractions. */
export const SETTING_RANGES: Record<keyof TeamSettings, { min: number; max: number; integer: boolean }> = {
  compactAt: { min: 0.5, max: 0.9, integer: false },
  ticketTurnCap: { min: 10, max: 500, integer: true },
  sweepHours: { min: 0, max: 168, integer: true },
  gapTurnsPerDay: { min: 0, max: 20, integer: true },
};

const inRange = (key: keyof TeamSettings, v: number): boolean => {
  const r = SETTING_RANGES[key];
  return Number.isFinite(v) && v >= r.min && v <= r.max && (!r.integer || Number.isInteger(v));
};

/** Team-wide settings: a JSON file merged over the defaults, with change listeners. */
export class SettingsStore {
  private file: string;
  private fallback: TeamSettings;
  private listeners: ((s: TeamSettings) => void)[] = [];
  private warned = false;
  constructor(file: string, defaults: TeamSettings) {
    this.file = file;
    this.fallback = { ...defaults };
  }

  /** The values `get` falls back to: the command-line flags. */
  defaults(): TeamSettings {
    return { ...this.fallback };
  }

  /**
   * The file's valid overrides, read strictly: a missing file is `{}`, any other read error throws. Content that does
   * not parse (invalid JSON, or JSON that is not an object) gives `{}` and `bad`, the reason. Unknown keys and
   * out-of-range values are ignored.
   */
  private read(): { overrides: Partial<TeamSettings>; bad?: string } {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { overrides: {} };
      throw e;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      return { overrides: {}, bad: `invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { overrides: {}, bad: 'not a JSON object' };
    const out: Partial<TeamSettings> = {};
    for (const key of Object.keys(SETTING_RANGES) as (keyof TeamSettings)[]) {
      const v = Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;
      if (typeof v === 'number' && inRange(key, v)) out[key] = v;
    }
    return { overrides: out };
  }

  /** Logs one line per failure run: a good read re-arms it. */
  private fallingBack(text: string): void {
    if (!this.warned) console.error(`claude-team: ${text}; using the flag values`);
    this.warned = true;
  }

  /** The file's overrides merged over the defaults. Never throws: a file it cannot read or parse gives the defaults (logged once). */
  get(): TeamSettings {
    let r: { overrides: Partial<TeamSettings>; bad?: string };
    try {
      r = this.read();
    } catch (e) {
      this.fallingBack(`could not read ${this.file}: ${e instanceof Error ? e.message : String(e)}`);
      return { ...this.fallback };
    }
    if (r.bad) this.fallingBack(`${this.file} is unreadable (${r.bad})`);
    else this.warned = false;
    return { ...this.fallback, ...r.overrides };
  }

  /**
   * Validate against the range, persist, notify listeners and return the new settings. An unchanged value does
   * nothing. Only keys that were explicitly set are written, so every other key keeps following its default (flag).
   * A file it cannot read makes it throw, so nothing overwrites it; a corrupt one is moved aside to
   * `<file>.corrupt-<ms>` (logged) before the write.
   */
  set(key: keyof TeamSettings, value: number): TeamSettings {
    if (!Object.hasOwn(SETTING_RANGES, key)) throw new Error(`unknown setting: ${String(key)}`);
    if (!inRange(key, value)) {
      const r = SETTING_RANGES[key];
      throw new Error(`${key} must be ${r.integer ? 'an integer ' : ''}between ${r.min} and ${r.max}`);
    }
    const { overrides, bad } = this.read();
    const current = { ...this.fallback, ...overrides };
    if (current[key] === value) return current;
    if (bad) {
      const aside = `${this.file}.corrupt-${Date.now()}`;
      console.error(`claude-team: ${this.file} is unreadable (${bad}); moved aside to ${path.basename(aside)}`);
      fs.renameSync(this.file, aside);
    }
    writeJsonAtomic(this.file, { ...overrides, [key]: value });
    const next = { ...current, [key]: value };
    for (const l of this.listeners) {
      try { l({ ...next }); } catch { /* a listener's failure never undoes the change */ }
    }
    return next;
  }

  /** Called with the new settings after every successful `set`. */
  onChange(listener: (s: TeamSettings) => void): void {
    this.listeners.push(listener);
  }
}

const FLAGS: Record<keyof TeamSettings, string> = {
  compactAt: 'compact-at', ticketTurnCap: 'ticket-turn-cap', sweepHours: 'sweep-hours', gapTurnsPerDay: 'gap-turns-per-day',
};

/** One line for each persisted value that differs from its command-line flag, logged at startup. */
export function overrideNotes(store: SettingsStore): string[] {
  const now = store.get();
  const flags = store.defaults();
  return (Object.keys(FLAGS) as (keyof TeamSettings)[])
    .filter((k) => now[k] !== flags[k])
    .map((k) => `settings.json overrides --${FLAGS[k]} (${now[k]} instead of ${flags[k]})`);
}

/**
 * Starts the sweep at the current `sweepHours`. On every settings change it emits the `settings` event (the one place
 * that event comes from), then restarts the sweep when `sweepHours` changed; at 0 the sweep stops and nothing starts.
 * A failed restart is logged. Returns a stop for the running sweep.
 */
export function watchSettings(store: SettingsStore, o: {
  emit: (e: TeamEvent) => void;
  startSweep: (everyHours: number) => () => void;
  log?: (s: string) => void;
}): () => void {
  const log = o.log ?? ((s: string) => console.error(`claude-team: ${s}`));
  let hours = store.get().sweepHours;
  let stop = hours > 0 ? o.startSweep(hours) : () => {};
  store.onChange((s) => {
    o.emit({ type: 'settings', settings: s });
    if (s.sweepHours === hours) return;
    try {
      stop();
      stop = () => {};
      hours = s.sweepHours;
      if (hours > 0) stop = o.startSweep(hours);
    } catch (e) {
      log(`could not restart the scout sweep: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  return () => stop();
}
