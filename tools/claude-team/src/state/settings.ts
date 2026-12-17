import type { TeamSettings } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

/** The allowed range per key; `integer` keys reject fractions. */
export const SETTING_RANGES: Record<keyof TeamSettings, { min: number; max: number; integer: boolean }> = {
  compactAt: { min: 0.5, max: 0.9, integer: false },
  ticketTurnCap: { min: 10, max: 500, integer: true },
  sweepHours: { min: 0, max: 168, integer: true },
};

/** Team-wide settings: a JSON file merged over the defaults, with change listeners. */
export class SettingsStore {
  private file: string;
  private defaults: TeamSettings;
  private listeners: ((s: TeamSettings) => void)[] = [];
  constructor(file: string, defaults: TeamSettings) {
    this.file = file;
    this.defaults = defaults;
  }

  get(): TeamSettings {
    return { ...this.defaults, ...readJson<Partial<TeamSettings>>(this.file, {}) };
  }

  /** Validate against the range, persist, notify listeners and return the new settings. */
  set(key: keyof TeamSettings, value: number): TeamSettings {
    const r = SETTING_RANGES[key];
    if (!r) throw new Error(`unknown setting: ${String(key)}`);
    if (!Number.isFinite(value) || value < r.min || value > r.max || (r.integer && !Number.isInteger(value))) {
      throw new Error(`${key} must be ${r.integer ? 'an integer ' : ''}between ${r.min} and ${r.max}`);
    }
    const next = { ...this.get(), [key]: value };
    writeJsonAtomic(this.file, next);
    for (const l of this.listeners) l({ ...next });
    return next;
  }

  /** Called with the new settings after every successful `set`. */
  onChange(listener: (s: TeamSettings) => void): void {
    this.listeners.push(listener);
  }
}
