import fs from 'node:fs';
import path from 'node:path';
import { writeTextAtomic } from './state/atomic.ts';
import { ASKS_WHEN, EFFORTS, parsePersona, PLAN, SELF_REVIEW, TESTS } from './personas.ts';
import { SPECIALTY_MAX } from './teams.ts';
import { dutiesWithAddition } from './training/limits.ts';
import type { Change, Persona, PersonaEdit, Team, Traits } from './types.ts';

export const MODELS = ['haiku', 'sonnet', 'opus'];
const TRAIT_ENUMS: Record<string, readonly string[]> = {
  plan: PLAN, selfReview: SELF_REVIEW, tests: TESTS, asksWhen: ASKS_WHEN,
};
const TRAIT_RANGES: Record<string, [number, number]> = { turnsPerTask: [1, 500], maxActiveTickets: [1, 20] };

/** The persona file is valid but laid out in a way the line editor cannot change (flow-style traits, a missing key). */
export class UnsupportedLayout extends Error {}

type Result = { ok: true; edit: PersonaEdit } | { ok: false; error: string };
const bad = (error: string): Result => ({ ok: false, error });
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function validatePersonaEdit(p: Persona, edit: unknown, teams: Team[] = []): Result {
  if (!isObject(edit)) return bad('edit must be an object');
  for (const k of Object.keys(edit)) {
    if (k !== 'model' && k !== 'effort' && k !== 'traits' && k !== 'team' && k !== 'specialty') return bad(`unknown field: ${k}`);
  }
  const out: PersonaEdit = {};
  if (edit.model !== undefined) {
    if (typeof edit.model !== 'string' || (!MODELS.includes(edit.model) && edit.model !== p.model)) {
      return bad(`model must be one of ${MODELS.join(', ')}`);
    }
    out.model = edit.model;
  }
  if (edit.effort !== undefined) {
    if (typeof edit.effort !== 'string' || !EFFORTS.includes(edit.effort as never)) {
      return bad(`effort must be one of ${EFFORTS.join(', ')}`);
    }
    out.effort = edit.effort as PersonaEdit['effort'];
  }
  if (edit.traits !== undefined) {
    if (!isObject(edit.traits)) return bad('traits must be an object');
    const traits: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(edit.traits)) {
      if (Object.hasOwn(TRAIT_ENUMS, k)) {
        if (typeof v !== 'string' || !TRAIT_ENUMS[k]!.includes(v)) return bad(`traits.${k} must be one of ${TRAIT_ENUMS[k]!.join(', ')}`);
      } else if (Object.hasOwn(TRAIT_RANGES, k)) {
        const [lo, hi] = TRAIT_RANGES[k]!;
        if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) return bad(`traits.${k} must be an integer from ${lo} to ${hi}`);
      } else {
        return bad(`unknown field: traits.${k}`);
      }
      traits[k] = v;
    }
    if (Object.keys(traits).length > 0) out.traits = traits as Partial<Traits>;
  }
  if (edit.team !== undefined) {
    if (typeof edit.team !== 'string' || !teams.some((t) => t.id === edit.team)) return bad(`team must be one of ${teams.map((t) => t.id).join(', ')}`);
    out.team = edit.team;
  }
  if (edit.specialty !== undefined) {
    const s = edit.specialty;
    if (typeof s !== 'string' || s.trim() === '' || s.length > SPECIALTY_MAX || /[\r\n]/.test(s)) {
      return bad(`specialty must be a single line of 1-${SPECIALTY_MAX} characters`);
    }
    out.specialty = s.trim();
  }
  if (out.model === undefined && out.effort === undefined && !out.traits && out.team === undefined && out.specialty === undefined) return bad('nothing to change');
  return { ok: true, edit: out };
}

/**
 * Replaces the value on the single `key: value` line for `field` (`model`, `effort` or `traits.<k>`),
 * keeping indentation and any trailing comment. Targeted on purpose: re-serialising the YAML would
 * reformat lines the edit did not touch (the tools list, quoting, spacing).
 */
function setLine(lines: string[], field: string, value: string, file: string): void {
  const [top, sub] = field.split('.') as [string, string | undefined];
  let from = 0;
  let to = lines.length;
  if (sub !== undefined) {
    const start = lines.findIndex((l) => /^traits:[ \t]*(#.*)?$/.test(l));
    if (start < 0) throw new Error(`${file}: cannot find the traits block`);
    from = start + 1;
    to = from;
    while (to < lines.length && (lines[to] === '' || /^[ \t]/.test(lines[to]!) || /^\s*#/.test(lines[to]!))) to++;
  }
  const key = sub ?? top;
  if (sub === undefined && (top === 'team' || top === 'specialty')) {
    // Optional top-level keys: replace the whole value (a quoted value may hold a "#"), or insert after `role:`.
    const at = lines.findIndex((l) => new RegExp(`^${top}:([ \\t]|$)`).test(l));
    if (at >= 0) {
      lines[at] = `${top}: ${value}`;
      return;
    }
    // `team` goes right after `role`, `specialty` right after `team` (or `role` when there is none).
    const team = top === 'specialty' ? lines.findIndex((l) => /^team:([ \t]|$)/.test(l)) : -1;
    const role = team >= 0 ? team : lines.findIndex((l) => /^role:[ \t]/.test(l));
    if (role < 0) throw new Error(`${file}: cannot find the role line`);
    lines.splice(role + 1, 0, `${top}: ${value}`);
    return;
  }
  const re = new RegExp(`^(${sub !== undefined ? '[ \\t]+' : ''}${key}:[ \\t]+)[^\\s#][^#]*?([ \\t]+#.*)?$`);
  for (let i = from; i < to; i++) {
    if (re.test(lines[i]!)) {
      lines[i] = lines[i]!.replace(re, (_m, head: string, comment?: string) => `${head}${value}${comment ?? ''}`);
      return;
    }
  }
  throw new Error(`${file}: cannot find a "${key}:" line to edit`);
}

const writeFileAtomic = writeTextAtomic;

/** A YAML scalar for a free-text value: plain when that is unambiguous, else a double-quoted JSON string. */
const PLAIN_TEXT = /^[A-Za-z0-9 .,()-]+$/;
export const yamlText = (v: string) => (PLAIN_TEXT.test(v) && !v.startsWith('-') && v === v.trim() && !NOT_A_STRING.test(v) ? v : JSON.stringify(v));

/**
 * Edits the persona file's frontmatter in place (comments, key order and the body stay as they are),
 * then updates `p`. Returns one Change per value that actually differs.
 */
export function applyPersonaEdit(file: string, p: Persona, edit: PersonaEdit, by = 'you'): Change[] {
  const wanted: [string, string | number, string | number][] = []; // [field, current, new]
  if (edit.team !== undefined) wanted.push(['team', p.team ?? '', edit.team]);
  if (edit.specialty !== undefined) wanted.push(['specialty', p.specialty ?? '', edit.specialty]);
  if (edit.model !== undefined) wanted.push(['model', p.model, edit.model]);
  if (edit.effort !== undefined) wanted.push(['effort', p.effort, edit.effort]);
  for (const [k, v] of Object.entries(edit.traits ?? {})) wanted.push([`traits.${k}`, p.traits[k as keyof Traits], v as string | number]);
  const changed = wanted.filter(([, from, to]) => from !== to);
  if (changed.length === 0) return [];

  const text = fs.readFileSync(file, 'utf8');
  const m = /^---(\r?\n)([\s\S]*?)(\r?\n)---/.exec(text);
  if (!m) throw new Error(`${p.file}: missing YAML frontmatter`);
  const eol = m[1]!;
  const lines = m[2]!.split(/\r?\n/);
  for (const [field, , to] of changed) {
    try {
      setLine(lines, field, field === 'team' || field === 'specialty' ? yamlText(String(to)) : String(to), p.file);
    } catch {
      throw new UnsupportedLayout(`cannot edit ${field}: the persona file uses a layout this editor does not support`);
    }
  }
  const next = `---${eol}${lines.join(eol)}${m[3]}---${text.slice(m[0].length)}`;

  // Never write a file the loader would reject.
  let parsed: Persona;
  try {
    parsed = parsePersona(next, p.file);
  } catch {
    throw new UnsupportedLayout(`cannot edit ${changed.map(([f]) => f).join(', ')}: the persona file uses a layout this editor does not support`);
  }

  writeFileAtomic(file, next);

  const at = new Date().toISOString();
  p.model = parsed.model;
  p.effort = parsed.effort;
  p.traits = parsed.traits;
  if (parsed.team !== undefined) p.team = parsed.team;
  if (parsed.specialty !== undefined) p.specialty = parsed.specialty;
  return changed.map(([field, from, to]) => ({ persona: p.id, field, from: String(from), to: String(to), by, at }));
}

export const SECTION_LIMITS = { character: 600, duties: 1500 } as const;
const SECTION_HEADINGS = { character: 'Character', duties: 'Duties' } as const;

/**
 * Replaces the text under `## Character` and/or `## Duties`. The frontmatter and the file's line ending
 * stay as they are; the blank lines around each section's text are kept. Returns one Change per section
 * whose text really differs.
 */
export function applyPersonaSections(file: string, p: Persona, s: { character?: string; duties?: string }, by: string): Change[] {
  const wanted: ['character' | 'duties', string][] = [];
  for (const field of ['character', 'duties'] as const) {
    const raw = s[field];
    if (raw === undefined) continue;
    const value = raw.replace(/\r\n/g, '\n').trim();
    if (value === '') throw new UnsupportedLayout(`${field} must not be empty`);
    if (value.length > SECTION_LIMITS[field]) throw new UnsupportedLayout(`${field} is over ${SECTION_LIMITS[field]} characters`);
    if (/^#/m.test(value)) throw new UnsupportedLayout(`${field} must not contain a line starting with "#"`);
    wanted.push([field, value]);
  }
  const lf = (v: string) => v.replace(/\r\n/g, '\n');
  const changed = wanted.filter(([field, value]) => lf(p[field]) !== value);
  if (changed.length === 0) return [];

  const text = fs.readFileSync(file, 'utf8');
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  let next = text;
  for (const [field, value] of changed) {
    const re = new RegExp(`^## ${SECTION_HEADINGS[field]}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm');
    const m = re.exec(next);
    if (!m) throw new UnsupportedLayout(`cannot edit ${field}: the persona file uses a layout this editor does not support`);
    const body = m[1]!;
    const lead = /^\s*/.exec(body)![0];
    const trail = /\s*$/.exec(body)![0];
    const keptTrail = trail.length === body.length ? '' : trail;
    const start = m.index + m[0].length - body.length;
    next = `${next.slice(0, start)}${lead}${value.replace(/\n/g, eol)}${keptTrail}${next.slice(start + body.length)}`;
  }

  // Never write a file the loader would reject.
  let parsed: Persona;
  try {
    parsed = parsePersona(next, p.file);
  } catch {
    throw new UnsupportedLayout(`cannot edit ${changed.map(([f]) => f).join(', ')}: the persona file uses a layout this editor does not support`);
  }
  writeFileAtomic(file, next);

  const at = new Date().toISOString();
  const out: Change[] = changed.map(([field, value]) => ({ persona: p.id, field, from: lf(p[field]), to: value, by, at }));
  p.character = parsed.character;
  p.duties = parsed.duties;
  return out;
}

/** Plain YAML scalars only; a bare word YAML reads as a boolean, null or number is quoted too. */
const PLAIN_ENTRY = /^[A-Za-z0-9][\w./-]*$/;
const NOT_A_STRING = /^(true|false|yes|no|on|off|null|y|n)$|^[-+]?[\d._]+([eE][-+]?\d+)?$|^0[xob]/i;
const needsQuotes = (e: string) => !PLAIN_ENTRY.test(e) || NOT_A_STRING.test(e);

/**
 * Appends `entry` to the block-style `uses:` list, after its last item; the file's line ending and every
 * other line stay as they are. A flow-style or missing `uses` is an UnsupportedLayout. Idempotent.
 */
export function appendPersonaUse(file: string, entry: string): { changed: boolean } {
  const text = fs.readFileSync(file, 'utf8');
  const name = path.basename(file);
  const m = /^---(\r?\n)([\s\S]*?)(\r?\n)---/.exec(text);
  if (!m) throw new UnsupportedLayout(`${name}: missing YAML frontmatter`);
  const eol = m[1]!;
  const lines = m[2]!.split(/\r?\n/);
  const at = lines.findIndex((l) => /^uses:[ \t]*(#.*)?$/.test(l));
  if (at < 0) throw new UnsupportedLayout('cannot edit uses: the persona file uses a layout this editor does not support');
  let last = at;
  for (let i = at + 1; i < lines.length && /^[ \t]+-([ \t]|$)/.test(lines[i]!); i++) last = i;
  let current: Persona;
  try {
    current = parsePersona(text, name);
  } catch {
    throw new UnsupportedLayout('cannot edit uses: the persona file uses a layout this editor does not support');
  }
  if (current.uses.includes(entry)) return { changed: false };

  lines.splice(last + 1, 0, `  - ${needsQuotes(entry) ? JSON.stringify(entry) : entry}`);
  const next = `---${eol}${lines.join(eol)}${m[3]}---${text.slice(m[0].length)}`;
  let parsed: Persona;
  try {
    parsed = parsePersona(next, name);
  } catch {
    throw new UnsupportedLayout('cannot edit uses: the persona file uses a layout this editor does not support');
  }
  if (!parsed.uses.includes(entry)) throw new UnsupportedLayout('cannot edit uses: the persona file uses a layout this editor does not support');
  writeFileAtomic(file, next);
  return { changed: true };
}

/**
 * Replaces the block-style `compact_focus:` mapping (its `keep` and `drop` lists) in the frontmatter; the
 * file's line ending and every other line stay as they are. A flow-style or missing block is an
 * UnsupportedLayout. Idempotent.
 */
export function applyCompactFocus(file: string, focus: { keep: string[]; drop: string[] }): { changed: boolean } {
  const text = fs.readFileSync(file, 'utf8');
  const name = path.basename(file);
  const unsupported = () => new UnsupportedLayout('cannot edit compact_focus: the persona file uses a layout this editor does not support');
  const m = /^---(\r?\n)([\s\S]*?)(\r?\n)---/.exec(text);
  if (!m) throw new UnsupportedLayout(`${name}: missing YAML frontmatter`);
  const eol = m[1]!;
  const lines = m[2]!.split(/\r?\n/);
  const at = lines.findIndex((l) => /^compact_focus:[ \t]*(#.*)?$/.test(l));
  if (at < 0) throw unsupported();
  let end = at + 1;
  while (end < lines.length && /^[ \t]+\S/.test(lines[end]!)) end++;
  let current: Persona;
  try {
    current = parsePersona(text, name);
  } catch {
    throw unsupported();
  }
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(current.compactFocus.keep, focus.keep) && same(current.compactFocus.drop, focus.drop)) return { changed: false };

  const list = (key: string, items: string[]) => (items.length === 0
    ? [`  ${key}: []`]
    : [`  ${key}:`, ...items.map((e) => `    - ${needsQuotes(e) ? JSON.stringify(e) : e}`)]);
  lines.splice(at + 1, end - at - 1, ...list('keep', focus.keep), ...list('drop', focus.drop));
  const next = `---${eol}${lines.join(eol)}${m[3]}---${text.slice(m[0].length)}`;
  let parsed: Persona;
  try {
    parsed = parsePersona(next, name);
  } catch {
    throw unsupported();
  }
  if (!same(parsed.compactFocus.keep, focus.keep) || !same(parsed.compactFocus.drop, focus.drop)) throw unsupported();
  writeFileAtomic(file, next);
  return { changed: true };
}

/** A persona as the UI and events see it: no file name, plus its direct channel. */
export const personaView = ({ file: _file, ...p }: Persona) => ({ ...p, channel: `dm-${p.id}` });
/** `personaView` typed as the event payload the UI expects. */
export const personaEvent = (p: Persona): Persona => personaView(p) as unknown as Persona;

/** `full` relative to the repo root with forward slashes when it is inside it, else the absolute path. */
export function repoRelative(repoRoot: string, full: string): string {
  const rel = path.relative(repoRoot, full);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : full;
}

/** A tool in a `tools: [...]` flow line: a bare word plain, anything else double-quoted (hiring's layout). */
export const flowTool = (s: string): string => (/^[A-Za-z]+$/.test(s) ? s : `"${s.replace(/[\\"]/g, '\\$&')}"`);

/**
 * Inserts `addition` into `## Duties` as its own paragraph (before the first `Handoff contract:` paragraph,
 * else at the end); the rest of the file stays as it is. One Change with field `duties`.
 */
export function appendPersonaDuties(file: string, p: Persona, addition: string, by: string): Change[] {
  // The file is the truth: Duties edited by hand since the persona was loaded must survive.
  let current: Persona;
  try {
    current = parsePersona(fs.readFileSync(file, 'utf8'), path.basename(file));
  } catch {
    throw new UnsupportedLayout('cannot edit duties: the persona file uses a layout this editor does not support');
  }
  p.duties = current.duties;
  return applyPersonaSections(file, p, { duties: dutiesWithAddition(current.duties, addition) }, by);
}

/**
 * Rewrites the single `tools: [...]` flow line with `tools` appended (a tool already held is skipped); every
 * other line and the file's line ending stay as they are. Any other layout is an UnsupportedLayout.
 */
export function appendPersonaTools(file: string, p: Persona, tools: string[], by: string): Change[] {
  const text = fs.readFileSync(file, 'utf8');
  const name = path.basename(file);
  const unsupported = () => new UnsupportedLayout('cannot edit tools: the persona file uses a layout this editor does not support');
  const m = /^---(\r?\n)([\s\S]*?)(\r?\n)---/.exec(text);
  if (!m) throw new UnsupportedLayout(`${name}: missing YAML frontmatter`);
  const eol = m[1]!;
  const lines = m[2]!.split(/\r?\n/);
  const at = lines.findIndex((l) => /^tools:[ \t]*\[.*\][ \t]*(#.*)?$/.test(l));
  if (at < 0) throw unsupported();
  let current: Persona;
  try {
    current = parsePersona(text, name);
  } catch {
    throw unsupported();
  }
  const fresh = [...new Set(tools)].filter((t) => !current.tools.includes(t));
  if (fresh.length === 0) return [];
  const all = [...current.tools, ...fresh];
  const comment = /\][ \t]*(#.*)$/.exec(lines[at]!)?.[1];
  lines[at] = `tools: [${all.map(flowTool).join(', ')}]${comment ? ` ${comment}` : ''}`;
  const next = `---${eol}${lines.join(eol)}${m[3]}---${text.slice(m[0].length)}`;
  let parsed: Persona;
  try {
    parsed = parsePersona(next, name);
  } catch {
    throw unsupported();
  }
  if (parsed.tools.length !== all.length || parsed.tools.some((t, i) => t !== all[i])) throw unsupported();
  writeFileAtomic(file, next);
  const change: Change = { persona: p.id, field: 'tools', from: current.tools.join(', '), to: all.join(', '), by, at: new Date().toISOString() };
  p.tools = parsed.tools;
  return [change];
}
