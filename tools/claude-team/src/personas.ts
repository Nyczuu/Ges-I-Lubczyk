import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { SPECIALTY_MAX, TEAM_ID } from './teams.ts';
import type { Effort, Persona, Traits } from './types.ts';

export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const PLAN = ['none', 'per-unit'];
export const SELF_REVIEW = ['none', 'checklist', 'full-reviewer'];
export const TESTS = ['gates', 'edge-cases'];
export const ASKS_WHEN = ['blocked', 'any-ambiguity'];

function fail(file: string, field: string, problem: string): never {
  throw new Error(`${file}: invalid ${field}: ${problem}`);
}

function str(file: string, field: string, v: unknown): string {
  if (typeof v !== 'string' || v.trim() === '') fail(file, field, 'expected a non-empty string');
  return v;
}

function oneOf<T extends string>(file: string, field: string, v: unknown, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) fail(file, field, `expected one of ${allowed.join(', ')}`);
  return v as T;
}

function posInt(file: string, field: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) fail(file, field, 'expected a positive integer');
  return v;
}

function strList(file: string, field: string, v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'string' || x.trim() === '')) {
    fail(file, field, 'expected a non-empty list of strings');
  }
  return v as string[];
}

function section(body: string, heading: string): string | undefined {
  const re = new RegExp(`^## ${heading}[ \\t]*\\r?\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm');
  const m = re.exec(body);
  const text = m?.[1].trim();
  return text ? text : undefined;
}

/** `WebSearch` or `WebFetch`, bare or with a pattern. */
export function isWebTool(tool: string): boolean {
  return /^\s*(websearch|webfetch)\s*(\(|$)/i.test(tool);
}

export const WEB_TOOLS_ROLE = 'R&D';
export const WEB_TOOLS_MESSAGE = 'WebSearch and WebFetch are for the R&D role only';
export const WEB_ONLY_MESSAGE = 'a persona with WebSearch or WebFetch may hold no other tool';

/**
 * True when `tools` mixes a web tool with any other tool. A persona that reads the web holds nothing else, so what it
 * reads can neither change the repo nor carry local files out through a fetched URL. Team MCP tools are not in `tools`.
 */
export function mixesWebTools(tools: unknown[]): boolean {
  const web = tools.filter((t) => typeof t === 'string' && isWebTool(t)).length;
  return web > 0 && web < tools.length;
}

export function parsePersona(text: string, file: string): Persona {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!fm) fail(file, 'frontmatter', 'missing YAML frontmatter');
  let data: Record<string, any> | null;
  try {
    data = parse(fm[1]) as Record<string, any> | null;
  } catch (e) {
    throw new Error(`${file}: invalid frontmatter: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!data || typeof data !== 'object') fail(file, 'frontmatter', 'not a mapping');

  const t = data.traits;
  if (!t || typeof t !== 'object') fail(file, 'traits', 'expected a mapping');
  const traits: Traits = {
    plan: oneOf(file, 'traits.plan', t.plan, PLAN as Traits['plan'][]),
    selfReview: oneOf(file, 'traits.selfReview', t.selfReview, SELF_REVIEW as Traits['selfReview'][]),
    tests: oneOf(file, 'traits.tests', t.tests, TESTS as Traits['tests'][]),
    asksWhen: oneOf(file, 'traits.asksWhen', t.asksWhen, ASKS_WHEN as Traits['asksWhen'][]),
    turnsPerTask: posInt(file, 'traits.turnsPerTask', t.turnsPerTask),
    maxActiveTickets: posInt(file, 'traits.maxActiveTickets', t.maxActiveTickets),
  };

  const cf = data.compact_focus;
  if (!cf || typeof cf !== 'object') fail(file, 'compact_focus', 'expected a mapping');

  const body = fm[2];
  const headings = [...body.matchAll(/^## (.+?)[ \t]*$/gm)].map((m) => m[1]);
  if (headings.length !== 2 || headings[0] !== 'Character' || headings[1] !== 'Duties') {
    const missing = !headings.includes('Duties') ? 'duties' : !headings.includes('Character') ? 'character' : 'sections';
    fail(file, missing, 'body needs exactly the sections "## Character" and "## Duties"');
  }
  const character = section(body, 'Character') ?? fail(file, 'character', 'section is empty');
  const duties = section(body, 'Duties') ?? fail(file, 'duties', 'section is empty');

  const role = str(file, 'role', data.role);
  const tools = strList(file, 'tools', data.tools);
  if (role !== WEB_TOOLS_ROLE && tools.some(isWebTool)) fail(file, 'tools', WEB_TOOLS_MESSAGE);
  if (mixesWebTools(tools)) fail(file, 'tools', WEB_ONLY_MESSAGE);

  const id = str(file, 'id', data.id);
  if (!/^[a-z0-9-]+$/.test(id)) fail(file, 'id', 'must match ^[a-z0-9-]+$');
  if (id !== file.replace(/\.md$/, '')) fail(file, 'id', `must equal the file name without .md (${file.replace(/\.md$/, '')})`);

  if (data.team !== undefined && (typeof data.team !== 'string' || !TEAM_ID.test(data.team))) {
    fail(file, 'team', `must match ${TEAM_ID}`);
  }
  if (data.specialty !== undefined) {
    const s = data.specialty;
    if (typeof s !== 'string' || s.trim() === '' || s.length > SPECIALTY_MAX || /[\r\n]/.test(s)) {
      fail(file, 'specialty', `expected a single line of 1-${SPECIALTY_MAX} characters`);
    }
  }

  return {
    id,
    name: str(file, 'name', data.name),
    ...(data.team !== undefined ? { team: data.team as string } : {}),
    ...(data.specialty !== undefined ? { specialty: data.specialty as string } : {}),
    role,
    model: str(file, 'model', data.model),
    effort: oneOf(file, 'effort', data.effort, EFFORTS),
    tools,
    uses: strList(file, 'uses', data.uses),
    traits,
    compactFocus: {
      keep: strList(file, 'compact_focus.keep', cf.keep),
      drop: strList(file, 'compact_focus.drop', cf.drop),
    },
    character,
    duties,
    file,
  };
}

export function loadPersonas(dir: string): Persona[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => parsePersona(readFileSync(join(dir, f), 'utf8'), f))
    .map((p, i, all) => {
      if (all.findIndex((q) => q.id === p.id) !== i) fail(p.file, 'id', `duplicate id "${p.id}"`);
      return p;
    });
}
