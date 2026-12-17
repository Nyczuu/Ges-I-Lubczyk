import type { TeamEvent, TeamSettings } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** The allowed range per key; `integer` keys reject fractions. */
export const SETTING_RANGES: Record<keyof TeamSettings, { min: number; max: number; integer: boolean }> = {
  compactAt: { min: 0.5, max: 0.9, integer: false },
  ticketTurnCap: { min: 10, max: 500, integer: true },
  sweepHours: { min: 0, max: 168, integer: true },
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
  constructor(file: string, defaults: TeamSettings) {
    this.file = file;
    this.fallback = { ...defaults };
  }

  /** The values `get` falls back to: the command-line flags. */
  defaults(): TeamSettings {
    return { ...this.fallback };
  }

  /** The file's valid overrides only: a corrupt file, a non-object body, unknown keys and out-of-range values are ignored. */
  private overrides(): Partial<TeamSettings> {
    let raw: unknown;
    try {
      raw = readJson<unknown>(this.file, {});
    } catch {
      return {};
    }
    const out: Partial<TeamSettings> = {};
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
    for (const key of Object.keys(SETTING_RANGES) as (keyof TeamSettings)[]) {
      const v = Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;
      if (typeof v === 'number' && inRange(key, v)) out[key] = v;
    }
    return out;
  }

  /** The file's overrides merged over the defaults. */
  get(): TeamSettings {
    return { ...this.fallback, ...this.overrides() };
  }

  /**
   * Validate against the range, persist, notify listeners and return the new settings. An unchanged value does
   * nothing. Only keys that were explicitly set are written, so every other key keeps following its default (flag).
   */
  set(key: keyof TeamSettings, value: number): TeamSettings {
    if (!Object.hasOwn(SETTING_RANGES, key)) throw new Error(`unknown setting: ${String(key)}`);
    if (!inRange(key, value)) {
      const r = SETTING_RANGES[key];
      throw new Error(`${key} must be ${r.integer ? 'an integer ' : ''}between ${r.min} and ${r.max}`);
    }
    const current = this.get();
    if (current[key] === value) return current;
    writeJsonAtomic(this.file, { ...this.overrides(), [key]: value });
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
