import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { stringify } from 'yaml';
import { validateToolRequest } from '../state/approvals.ts';
import { ASKS_WHEN, EFFORTS, isWebTool, mixesWebTools, PLAN, SELF_REVIEW, TESTS, WEB_ONLY_MESSAGE, WEB_TOOLS_MESSAGE, WEB_TOOLS_ROLE } from '../personas.ts';
import type { Candidate, MarketplacePlugin, Persona, PersonaDraft, SkillEntry, Team } from '../types.ts';
import { flowTool, yamlText } from '../personas-edit.ts';
import { SPECIALTY_MAX } from '../teams.ts';
import { marketplaceInstall } from './marketplaces.ts';

const MODELS = ['haiku', 'sonnet', 'opus'];
const ID = /^[a-z0-9-]{2,30}$/;
const DRAFT_KEYS = ['id', 'name', 'role', 'model', 'effort', 'team', 'specialty', 'tools', 'uses', 'traits', 'compactFocus', 'character', 'duties'];
const TRAIT_KEYS = ['plan', 'selfReview', 'tests', 'asksWhen', 'turnsPerTask', 'maxActiveTickets'];
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneLine = (s: string): boolean => !/[\r\n]/.test(s);

/** A string of 1..max chars; `single` also forbids line breaks. Returns the problem or null. */
function text(v: unknown, max: number, single: boolean): string | null {
  if (typeof v !== 'string' || v.trim() === '') return 'must be a non-empty string';
  if (v.length > max) return `must be at most ${max} characters`;
  if (single && !oneLine(v)) return 'must be a single line';
  return null;
}

function list(v: unknown, min: number, max: number): v is unknown[] {
  return Array.isArray(v) && v.length >= min && v.length <= max;
}

function intIn(v: unknown, lo: number, hi: number): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
}

function validateDraft(raw: unknown, existingIds: string[], teams: Team[], errors: string[]): void {
  if (!isObj(raw)) return void errors.push('draft must be an object');
  for (const k of Object.keys(raw)) if (!DRAFT_KEYS.includes(k)) errors.push(`unknown field: ${k}`);
  const push = (field: string, problem: string | null): void => {
    if (problem) errors.push(`${field} ${problem}`);
  };
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) errors.push('id must match ^[a-z0-9-]{2,30}$');
  else if (existingIds.includes(raw.id)) errors.push(`id "${raw.id}" is already taken`);
  push('name', text(raw.name, 40, true));
  push('role', text(raw.role, 30, true));
  if (typeof raw.model !== 'string' || !MODELS.includes(raw.model)) errors.push(`model must be one of ${MODELS.join(', ')}`);
  if (typeof raw.effort !== 'string' || !(EFFORTS as string[]).includes(raw.effort)) errors.push(`effort must be one of ${EFFORTS.join(', ')}`);

  if (typeof raw.team !== 'string' || !teams.some((t) => t.id === raw.team)) {
    errors.push(`team must be one of ${teams.length > 0 ? teams.map((t) => t.id).join(', ') : '(no teams defined in teams.yml)'}`);
  }
  if (raw.specialty !== undefined) push('specialty', text(raw.specialty, SPECIALTY_MAX, true));

  const t = raw.traits;
  if (!isObj(t)) errors.push('traits must be an object');
  else {
    for (const k of Object.keys(t)) if (!TRAIT_KEYS.includes(k)) errors.push(`unknown trait: ${k}`);
    const enums: [string, string[]][] = [['plan', PLAN], ['selfReview', SELF_REVIEW], ['tests', TESTS], ['asksWhen', ASKS_WHEN]];
    for (const [k, allowed] of enums) {
      if (typeof t[k] !== 'string' || !allowed.includes(t[k])) errors.push(`traits.${k} must be one of ${allowed.join(', ')}`);
    }
    if (!intIn(t.turnsPerTask, 1, 500)) errors.push('traits.turnsPerTask must be an integer 1-500');
    if (!intIn(t.maxActiveTickets, 1, 20)) errors.push('traits.maxActiveTickets must be an integer 1-20');
  }

  if (!list(raw.tools, 1, 30)) errors.push('tools must have 1-30 entries');
  else {
    for (const tool of raw.tools) {
      if (typeof tool === 'string' && isWebTool(tool)) {
        if (raw.role !== WEB_TOOLS_ROLE) {
          errors.push(`tool ${tool}: ${WEB_TOOLS_MESSAGE}`);
          continue;
        }
        // R&D gets the two bare names only; a pattern or a spelling variant goes through the normal check and is refused.
        if (tool === 'WebSearch' || tool === 'WebFetch') continue;
      }
      const why = validateToolRequest(tool, { hiring: true });
      if (why) errors.push(`tool ${String(tool)}: ${why}`);
    }
    if (mixesWebTools(raw.tools)) errors.push(`tools: ${WEB_ONLY_MESSAGE}`);
  }

  if (!list(raw.uses, 1, 12)) errors.push('uses must have 1-12 entries');
  else {
    raw.uses.forEach((u) => push(`uses entry ${JSON.stringify(u)}`, text(u, 200, true)));
    if (new Set(raw.uses).size !== raw.uses.length) errors.push('uses has duplicate entries');
  }

  const cf = raw.compactFocus;
  if (!isObj(cf)) errors.push('compactFocus must be an object');
  else {
    for (const k of Object.keys(cf)) if (k !== 'keep' && k !== 'drop') errors.push(`unknown field: compactFocus.${k}`);
    for (const k of ['keep', 'drop']) {
      const v = cf[k];
      if (!list(v, 1, 10)) errors.push(`compactFocus.${k} must have 1-10 entries`);
      else v.forEach((x) => push(`compactFocus.${k} entry`, text(x, 120, true)));
    }
  }

  for (const [k, max] of [['character', 600], ['duties', 1500]] as const) {
    const v = raw[k];
    const problem = text(v, max, false);
    if (problem) errors.push(`${k} ${problem}`);
    else if (/^#/m.test(v as string)) errors.push(`${k} must not have a line starting with #`);
  }
}

function matchesWildcard(pattern: string, name: string): boolean {
  const re = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  return re.test(name);
}

/** Where a `uses` entry comes from: a catalog entry, an existing repo path, a catalog wildcard, or nowhere. */
function resolveUse(u: string, catalog: SkillEntry[], repoRoot: string): string | null {
  const exact = catalog.find((c) => c.name === u);
  if (exact) return exact.source;
  if (u.includes('/') || u.endsWith('.md')) {
    const full = resolve(repoRoot, u);
    const rel = relative(resolve(repoRoot), full);
    if (!rel.startsWith('..') && !isAbsolute(rel) && existsSync(full)) return 'repo';
    return null;
  }
  if (u.includes('*')) return catalog.find((c) => matchesWildcard(u, c.name))?.source ?? null;
  return null;
}

/** The plugin a `uses` entry names: `<plugin>:<skill>` or a bare plugin name; null for paths and wildcards. */
export function pluginOf(u: string): string | null {
  if (u.includes('/') || u.includes('*') || u.endsWith('.md')) return null;
  const plugin = u.includes(':') ? u.slice(0, u.indexOf(':')) : u;
  return plugin === '' ? null : plugin;
}

/** How a not-installed `uses` entry can be got: one install command, a note that the name is ambiguous, or nothing. */
function installFor(u: string, market: MarketplacePlugin[]): { install: string } | { ambiguous: string[] } | null {
  const plugin = pluginOf(u);
  const entries = plugin === null ? [] : market.filter((m) => m.name === plugin);
  if (entries.length === 0 || entries.some((m) => m.installed)) return null;
  if (entries.length > 1) return { ambiguous: entries.map((m) => m.marketplace) };
  return { install: marketplaceInstall(entries[0]!.name, entries[0]!.marketplace) };
}

/** Characters in HR's brief for an offer. */
export const MAX_BRIEF = 2000;

export function validateCandidates(
  input: unknown,
  ctx: { existingIds: string[]; repoRoot: string; catalog: SkillEntry[]; teams: Team[]; marketplace?: MarketplacePlugin[] },
): { ok: true; candidates: Candidate[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const items = isObj(input) && Array.isArray(input.candidates) ? input.candidates : null;
  if (!items) return { ok: false, errors: ['group: expected { candidates: [...] }'] };
  if (items.length < 2 || items.length > 3) errors.push('group: needs 2-3 candidates');
  // Optional here: a hire revalidates a stored group, and groups made before briefs existed have none.
  if (isObj(input) && input.brief !== undefined) {
    const problem = text(input.brief, MAX_BRIEF, false);
    if (problem) errors.push(`group: brief ${problem}`);
  }

  const out: Candidate[] = [];
  items.forEach((item, i) => {
    const n = i + 1;
    const own: string[] = [];
    const c = isObj(item) ? item : {};
    if (!isObj(item)) own.push('candidate must be an object');
    const d = isObj(c.draft) ? c.draft : null;
    validateDraft(c.draft, ctx.existingIds, ctx.teams, own);
    const pitch = text(c.pitch, 160, true);
    if (pitch) own.push(`pitch ${pitch}`);

    const uses = d && Array.isArray(d.uses) ? d.uses.filter((u): u is string => typeof u === 'string') : [];
    const reasons = isObj(c.reasons) ? c.reasons : null;
    if (!reasons) own.push('reasons must be an object');
    else {
      for (const u of uses) {
        if (!has(reasons, u)) own.push(`no reason for uses "${u}"`);
        else {
          const problem = text(reasons[u], 200, true);
          if (problem) own.push(`reason for uses "${u}" ${problem}`);
        }
      }
      for (const k of Object.keys(reasons)) if (!uses.includes(k)) own.push(`reason for unknown uses "${k}"`);
    }

    const id = d && typeof d.id === 'string' && ID.test(d.id) ? d.id : '?';
    for (const e of own) errors.push(`candidate ${n} (${id}): ${e}`);

    if (own.length === 0) {
      const dr = c.draft as PersonaDraft;
      const warnings: string[] = [];
      const skills = dr.uses.map((u) => {
        const source = resolveUse(u, ctx.catalog, ctx.repoRoot);
        if (source !== null) return { name: u, source, installed: true };
        const how = installFor(u, ctx.marketplace ?? []);
        if (how && 'install' in how) {
          warnings.push(`uses "${u}" is not installed; the developer installs it with the command shown`);
          return { name: u, source, installed: false, install: how.install };
        }
        warnings.push(how
          ? `uses "${u}" is not installed; it exists in ${how.ambiguous.join(', ')}, so no install command is given`
          : `uses "${u}" is not installed; install it or drop it`);
        return { name: u, source, installed: false };
      });
      if (dr.duties.length > 800) warnings.push('duties are long; point at the harness instead of restating it');
      if (!dr.duties.includes('Handoff contract:')) warnings.push('duties have no handoff contract');
      if (dr.role !== 'Developer') {
        for (const t of ['Edit', 'Write', 'NotebookEdit']) {
          if (dr.tools.includes(t)) warnings.push(`${t} without a path pattern can change any file; scope it, e.g. Edit(Docs/**)`);
        }
      }
      out.push({ draft: dr, pitch: c.pitch as string, reasons: { ...(c.reasons as Record<string, string>) }, skills, warnings });
    }
  });

  // Group rules run over every candidate whose draft is an object, so they report alongside per-candidate errors.
  const drafts = items.map((it) => (isObj(it) && isObj(it.draft) ? it.draft : null));
  const roles = new Set(drafts.map((d) => d?.role).filter((r): r is string => typeof r === 'string'));
  if (roles.size > 1) errors.push('group: every candidate must have the same role');
  for (const key of ['id', 'name'] as const) {
    const seen = new Set<string>();
    const reported = new Set<string>();
    for (const d of drafts) {
      const v = d?.[key];
      if (typeof v !== 'string') continue;
      if (seen.has(v) && !reported.has(v)) {
        errors.push(`group: duplicate ${key} "${v}"`);
        reported.add(v);
      }
      seen.add(v);
    }
  }
  const sets = drafts.map((d) => (d && Array.isArray(d.uses) ? JSON.stringify([...new Set(d.uses.map(String))].sort()) : null));
  for (let a = 0; a < sets.length; a++) {
    for (let b = a + 1; b < sets.length; b++) {
      if (sets[a] !== null && sets[a] === sets[b]) errors.push(`group: candidates ${a + 1} and ${b + 1} have the same skills`);
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, candidates: out };
}

const dump = (o: object): string => stringify(o, { lineWidth: 0 });

/** The persona file for a draft, in the layout of the existing `personas/*.md`. */
export function renderPersonaFile(d: PersonaDraft): string {
  // team and specialty right after role, where setLine and the hand-written persona files put them.
  const head = dump({ id: d.id, name: d.name, role: d.role })
    + `team: ${yamlText(d.team)}\n` + (d.specialty !== undefined ? `specialty: ${yamlText(d.specialty)}\n` : '')
    + dump({ model: d.model, effort: d.effort });
  const tools = `tools: [${d.tools.map(flowTool).join(', ')}]\n`;
  const traits = dump({
    traits: {
      plan: d.traits.plan, selfReview: d.traits.selfReview, tests: d.traits.tests, asksWhen: d.traits.asksWhen,
      turnsPerTask: d.traits.turnsPerTask, maxActiveTickets: d.traits.maxActiveTickets,
    },
  });
  const rest = dump({ uses: d.uses }) + traits + dump({ compact_focus: { keep: d.compactFocus.keep, drop: d.compactFocus.drop } });
  return `---\n${head}${tools}${rest}---\n\n## Character\n\n${d.character}\n\n## Duties\n\n${d.duties}\n`;
}

export function draftToPersona(d: PersonaDraft, file: string): Persona {
  return { ...d, file };
}
