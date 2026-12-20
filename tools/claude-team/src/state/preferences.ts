import fs from 'node:fs';
import { writeJsonAtomic } from './atomic.ts';

/** The developer's own choices for the team, set in the Settings view; never tuned by a persona. */
export interface Preferences {
  /** The language personas write to the developer in; the repository stays in English. */
  language: string;
}

const DEFAULTS: Preferences = { language: 'English' };
// A plain name: it goes into every persona's prompt, so nothing that could read as an instruction.
const LANGUAGE = /^[\p{L}][\p{L} -]{0,39}$/u;

/** `<state>/preferences.json`, merged over the defaults. */
export class PreferencesStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  /** The saved preferences over the defaults; a missing or unreadable file gives the defaults. */
  get(): Preferences {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const language = typeof raw === 'object' && raw !== null ? (raw as { language?: unknown }).language : undefined;
      return { ...DEFAULTS, ...(typeof language === 'string' && LANGUAGE.test(language) ? { language } : {}) };
    } catch {
      return { ...DEFAULTS };
    }
  }

  /** Validates and saves; throws an `Error` naming the rule for a bad value. */
  set(p: { language?: unknown }): Preferences {
    const language = typeof p.language === 'string' ? p.language.trim() : '';
    if (!LANGUAGE.test(language)) throw new Error('language must be a name of 1 to 40 letters, spaces or hyphens');
    const next = { ...this.get(), language };
    writeJsonAtomic(this.file, next);
    return next;
  }
}
