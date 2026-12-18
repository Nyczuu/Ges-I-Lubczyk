import { SETTING_RANGES } from '../state/settings.ts';
import { BadRequest } from '../team/ticket-router.ts';
import type { Agreement, MemoryItem, Persona, TeamSettings, TuningItem } from '../types.ts';

const MAX_MEMORY_ITEMS = 10;
const MAX_TUNING_ITEMS = 8;
const MAX_TEXT = 300;
const MAX_EVIDENCE = 600;
const MERGE = { min: 2, max: 5 };
const FOCUS = { min: 1, max: 10, length: 120 };

/** Team settings a tuning card may set (their ranges are SETTING_RANGES); gapTurnsPerDay is the developer's cost setting, not a knob. */
const TEAM_TUNABLE: readonly (keyof TeamSettings)[] = ['compactAt', 'ticketTurnCap', 'sweepHours'];

/** Persona values a tuning card may set, with their ranges (integers). */
const PERSONA_RANGES = { turnsPerTask: { min: 1, max: 500 }, maxActiveTickets: { min: 1, max: 20 } } as const;

const MEMORY_KEYS: Record<MemoryItem['action'], readonly string[]> = {
  merge: ['action', 'agreements', 'rule', 'why'],
  retire: ['action', 'agreement', 'why'],
  promote: ['action', 'agreement', 'file', 'why'],
};
const TUNING_KEYS = { team: ['target', 'key', 'value', 'why'], persona: ['target', 'persona', 'key', 'value', 'why'] } as const;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const line = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || v.trim() === '' || /[\r\n]/.test(v) || v.length > MAX_TEXT) {
    throw new BadRequest(`${name} must be a single line of 1 to ${MAX_TEXT} characters`);
  }
  return v.trim();
};

const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[], prefix = ''): void => {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new BadRequest(`unknown field ${prefix}${k}`);
};

/** The card's evidence: 1 to 600 characters, trimmed. */
export function validateEvidence(v: unknown): string {
  if (typeof v !== 'string' || v.trim() === '' || v.length > MAX_EVIDENCE) throw new BadRequest(`evidence must be 1 to ${MAX_EVIDENCE} characters`);
  return v.trim();
}

export interface MemoryContext {
  persona: Persona;
  /** The persona's accepted agreements, the only ones an item may name. */
  accepted: Agreement[];
  /** `listKnowledgeFiles`: the files a promote may target. */
  kbFiles: string[];
}

/**
 * A memory card's items for one persona; throws `BadRequest` with the first problem. Every agreement named must be
 * one of the persona's accepted agreements and appear in one item only; a promote targets a listed knowledge file.
 */
export function validateMemoryCard(input: unknown, ctx: MemoryContext): MemoryItem[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_MEMORY_ITEMS) {
    throw new BadRequest(`items must be 1 to ${MAX_MEMORY_ITEMS} memory items`);
  }
  const accepted = new Set(ctx.accepted.map((a) => a.id));
  const used = new Set<string>();
  const agreement = (v: unknown): string => {
    if (typeof v !== 'string' || !accepted.has(v)) throw new BadRequest(`agreement ${String(v)} is not an accepted agreement of ${ctx.persona.name}`);
    if (used.has(v)) throw new BadRequest(`agreement ${v} appears in two items`);
    used.add(v);
    return v;
  };
  return input.map((raw, i): MemoryItem => {
    if (!isObject(raw)) throw new BadRequest(`item ${i + 1} must be an object`);
    const action = raw.action;
    if (action !== 'merge' && action !== 'retire' && action !== 'promote') throw new BadRequest('action must be merge, retire or promote');
    onlyKeys(raw, MEMORY_KEYS[action]);
    const id = `i${i + 1}`;
    if (action === 'merge') {
      const ids = raw.agreements;
      if (!Array.isArray(ids) || ids.length < MERGE.min || ids.length > MERGE.max || new Set(ids).size !== ids.length) {
        throw new BadRequest(`agreements must be ${MERGE.min} to ${MERGE.max} distinct agreement ids`);
      }
      const agreements = ids.map(agreement);
      return { id, action, agreements, rule: line(raw.rule, 'rule'), why: line(raw.why, 'why'), status: 'pending' };
    }
    const target = agreement(raw.agreement);
    if (action === 'retire') return { id, action, agreement: target, why: line(raw.why, 'why'), status: 'pending' };
    if (typeof raw.file !== 'string' || !ctx.kbFiles.includes(raw.file)) {
      throw new BadRequest(`file must be one of ${ctx.kbFiles.length > 0 ? ctx.kbFiles.join(', ') : 'the knowledge-base files (there are none)'}`);
    }
    return { id, action, agreement: target, file: raw.file, why: line(raw.why, 'why'), status: 'pending' };
  });
}

export interface TuningContext {
  settings: TeamSettings;
  personas: Persona[];
}

/** A compact focus as one line, for messages and the change log. */
export const describeFocus = (f: { keep: string[]; drop: string[] }): string => `keep: ${f.keep.join(', ')}; drop: ${f.drop.join(', ')}`;
const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((e, i) => e === b[i]);

function focusList(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || v.length < FOCUS.min || v.length > FOCUS.max) throw new BadRequest(`compactFocus.${name} must be ${FOCUS.min} to ${FOCUS.max} entries`);
  return v.map((e) => {
    if (typeof e !== 'string' || e.trim() === '' || /[\r\n]/.test(e) || e.length > FOCUS.length) {
      throw new BadRequest(`compactFocus.${name} entries must be single lines of 1 to ${FOCUS.length} characters`);
    }
    return e.trim();
  });
}

/**
 * A tuning card's items; throws `BadRequest` with the first problem. Each item sets one value within its range,
 * differs from the current value (filled in as `from`), is the only item for its (target, persona, key), and cites
 * the stat behind it: its `why` holds a number.
 */
export function validateTuningCard(input: unknown, ctx: TuningContext): TuningItem[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_TUNING_ITEMS) {
    throw new BadRequest(`items must be 1 to ${MAX_TUNING_ITEMS} tuning items`);
  }
  const seen = new Set<string>();
  return input.map((raw, i): TuningItem => {
    if (!isObject(raw)) throw new BadRequest(`item ${i + 1} must be an object`);
    const target = raw.target;
    if (target !== 'team' && target !== 'persona') throw new BadRequest('target must be team or persona');
    onlyKeys(raw, TUNING_KEYS[target]);
    const key = raw.key;
    if (typeof key !== 'string') throw new BadRequest('key must be a string');
    const id = `i${i + 1}`;
    const once = (who: string, label: string): void => {
      if (seen.has(`${who}\0${key}`)) throw new BadRequest(`${key} appears twice for ${label}`);
      seen.add(`${who}\0${key}`);
    };
    const why = (): string => {
      const w = line(raw.why, 'why');
      if (!/\d/.test(w)) throw new BadRequest(`cite the stat behind ${key}`);
      return w;
    };
    const number = (r: { min: number; max: number; integer?: boolean }): number => {
      const v = raw.value;
      const integer = r.integer ?? true;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < r.min || v > r.max || (integer && !Number.isInteger(v))) {
        throw new BadRequest(`${key} must be ${integer ? 'an integer ' : ''}between ${r.min} and ${r.max}`);
      }
      return v;
    };

    if (target === 'team') {
      if (!(TEAM_TUNABLE as readonly string[]).includes(key)) throw new BadRequest(`unknown setting ${key}`);
      const k = key as keyof TeamSettings;
      const value = number(SETTING_RANGES[k]);
      const from = ctx.settings[k];
      if (value === from) throw new BadRequest(`${key} is already ${from}`);
      once('', 'the team');
      return { id, target, key: k, value, from, why: why(), status: 'pending' };
    }

    const persona = typeof raw.persona === 'string' ? ctx.personas.find((p) => p.id === raw.persona) : undefined;
    if (!persona) throw new BadRequest(`unknown persona ${String(raw.persona)}`);
    if (key === 'compactFocus') {
      const v = raw.value;
      if (!isObject(v)) throw new BadRequest('compactFocus must be { keep, drop }');
      onlyKeys(v, ['keep', 'drop'], 'compactFocus.');
      const value = { keep: focusList(v.keep, 'keep'), drop: focusList(v.drop, 'drop') };
      const from = { keep: [...persona.compactFocus.keep], drop: [...persona.compactFocus.drop] };
      if (sameList(value.keep, from.keep) && sameList(value.drop, from.drop)) {
        throw new BadRequest(`compactFocus is already ${describeFocus(from)}`);
      }
      once(persona.id, persona.id);
      return { id, target, persona: persona.id, key, value, from, why: why(), status: 'pending' };
    }
    if (key !== 'turnsPerTask' && key !== 'maxActiveTickets') throw new BadRequest(`unknown setting ${key}`);
    const value = number(PERSONA_RANGES[key]);
    const from = persona.traits[key];
    if (value === from) throw new BadRequest(`${key} is already ${from}`);
    once(persona.id, persona.id);
    return { id, target, persona: persona.id, key, value, from, why: why(), status: 'pending' };
  });
}
