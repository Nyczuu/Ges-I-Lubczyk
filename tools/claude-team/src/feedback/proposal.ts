import { SECTION_LIMITS, validatePersonaEdit } from '../personas-edit.ts';
import type { ChangeProposal, Persona, Traits } from '../types.ts';

type Proposal = Omit<ChangeProposal, 'id' | 'session' | 'at' | 'status'>;
type Result = { ok: true; proposal: Proposal } | { ok: false; error: string };
const bad = (error: string): Result => ({ ok: false, error });
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const lf = (v: string) => v.replace(/\r\n/g, '\n');

const LINE_MAX = 300;
const KEYS = ['situation', 'behaviour', 'impact', 'edit', 'character', 'duties', 'agreement'];

/** A trimmed single-line string of 1..300 characters, or an error message. */
function line(name: string, v: unknown): { v: string } | { error: string } {
  if (typeof v !== 'string') return { error: `${name} is required` };
  const t = v.trim();
  if (t === '') return { error: `${name} is required` };
  if (/[\r\n]/.test(t)) return { error: `${name} must be a single line` };
  if (t.length > LINE_MAX) return { error: `${name} is over ${LINE_MAX} characters` };
  return { v: t };
}

/** Validates what HR proposes at the end of a feedback session against the persona's current file. */
export function validateProposal(p: Persona, input: unknown): Result {
  if (!isObject(input)) return bad('proposal must be an object');
  for (const k of Object.keys(input)) if (!KEYS.includes(k)) return bad(`unknown field: ${k}`);

  if (['edit', 'character', 'duties', 'agreement'].every((k) => input[k] === undefined)) {
    return bad('a proposal must change a knob, a section or add an agreement');
  }

  const out: Partial<Proposal> = {};
  for (const k of ['situation', 'behaviour', 'impact'] as const) {
    const r = line(k, input[k]);
    if ('error' in r) return bad(r.error);
    out[k] = r.v;
  }

  if (input.edit !== undefined) {
    const r = validatePersonaEdit(p, input.edit);
    if (!r.ok) return bad(r.error);
    const e = r.edit;
    const same = (e.model === undefined || e.model === p.model)
      && (e.effort === undefined || e.effort === p.effort)
      && Object.entries(e.traits ?? {}).every(([k, v]) => p.traits[k as keyof Traits] === v);
    if (same) return bad('the edit changes nothing');
    out.edit = e;
  }

  for (const field of ['character', 'duties'] as const) {
    const raw = input[field];
    if (raw === undefined) continue;
    if (typeof raw !== 'string') return bad(`${field} must be text`);
    const value = lf(raw).trim();
    if (value === '') return bad(`${field} must not be empty`);
    if (value.length > SECTION_LIMITS[field]) return bad(`${field} is over ${SECTION_LIMITS[field]} characters`);
    if (/^#/m.test(value)) return bad(`${field} must not contain a line starting with "#"`);
    if (value === lf(p[field]).trim()) return bad(`${field} is the same as the current text`);
    out[field] = value;
  }

  if (input.agreement !== undefined) {
    const a = input.agreement;
    if (!isObject(a)) return bad('agreement must be an object');
    for (const k of Object.keys(a)) if (k !== 'rule' && k !== 'why') return bad(`unknown field: agreement.${k}`);
    const rule = line('agreement.rule', a.rule);
    if ('error' in rule) return bad(rule.error);
    const why = line('agreement.why', a.why);
    if ('error' in why) return bad(why.error);
    out.agreement = { rule: rule.v, why: why.v };
  }

  return { ok: true, proposal: out as Proposal };
}
