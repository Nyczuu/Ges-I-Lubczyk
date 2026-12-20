import { validateToolRequest } from '../state/approvals.ts';
import { validateCard, type CardContext } from '../scout/card.ts';
import { BadRequest } from '../team/ticket-router.ts';
import { SPECIALTY_MAX } from '../teams.ts';
import type { SkillSuggestion, Team, TrainingCard, TrainingSession, TrainingTool } from '../types.ts';
import { dutiesWithAddition, limitError, trainingUsage } from './limits.ts';

const DUTIES_MAX = 400;
const LINE_MAX = 300;
const ROLE_MAX = 40;
/** Shape sanity only; the hard limit on tools added is `TRAINING_LIMITS.toolsAdded`, which says recruit instead. */
const TOOLS_MAX = 16;
const TRAINING_KEYS = new Set(['duties', 'skills', 'tools', 'specialty', 'extension']);
const RECRUIT_KEYS = new Set(['reason', 'role', 'team', 'specialty']);

export interface TrainingContext extends Omit<CardContext, 'session'> { session: TrainingSession; teams: Team[] }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function text(v: unknown, name: string, max: number, singleLine: boolean): string {
  if (typeof v !== 'string' || v.trim() === '' || v.trim().length > max || (singleLine && /[\r\n]/.test(v))) {
    throw new BadRequest(`${name} must be ${singleLine ? 'a single line' : 'text'} of 1 to ${max} characters`);
  }
  return v.trim();
}

function object(input: unknown, keys: Set<string>, what: string): Record<string, unknown> {
  if (!isObject(input)) throw new BadRequest(`${what} must be an object`);
  for (const k of Object.keys(input)) if (!keys.has(k)) throw new BadRequest(`unknown field ${k}`);
  return input;
}

const specialtyOf = (v: unknown) => text(v, 'specialty', SPECIALTY_MAX, true);

/**
 * HR's training card for the session's persona; throws `BadRequest` with the first problem. The lead's fit verdict
 * gates it, every tool needs the hiring check and the AI Engineer's `ok` of that exact string, and the persona after
 * the change must stay inside the hard limits (a refusal says `recruit instead`).
 */
export function validateTraining(input: unknown, ctx: TrainingContext): Omit<TrainingCard, 'id' | 'session' | 'persona' | 'status' | 'at'> {
  const o = object(input, TRAINING_KEYS, 'the card');
  const { persona, session } = ctx;
  const duties = text(typeof o.duties === 'string' ? o.duties.replace(/\r\n/g, '\n') : o.duties, 'duties', DUTIES_MAX, false);
  // applyPersonaSections refuses these; catch it here, before apply could half-write the card.
  if (/^#/m.test(duties)) throw new BadRequest('duties must not contain a line starting with "#"');
  const extension = text(o.extension, 'extension', LINE_MAX, true);
  const wantedSpecialty = o.specialty === undefined ? undefined : specialtyOf(o.specialty);

  let skills: SkillSuggestion[] | undefined;
  if (o.skills !== undefined && !(Array.isArray(o.skills) && o.skills.length === 0)) {
    skills = validateCard(o.skills, { ...ctx, session: { includeSkipped: false, aie: session.aie } });
  }

  let raw: { tool: string; why: string }[] = [];
  if (o.tools !== undefined) {
    if (!Array.isArray(o.tools) || o.tools.length > TOOLS_MAX) throw new BadRequest(`tools must be a list of at most ${TOOLS_MAX} entries`);
    raw = o.tools.map((t, i) => {
      const e = object(t, new Set(['tool', 'why']), `tool ${i + 1}`);
      if (typeof e.tool !== 'string') throw new BadRequest(`tool ${i + 1} must name a tool`);
      return { tool: e.tool, why: text(e.why, 'why', LINE_MAX, true) };
    });
  }

  // 1-2. The lead's fit verdict; with no lead, the developer judges by applying.
  let specialty = wantedSpecialty;
  const fit = session.lead ? session.fit : undefined;
  if (session.lead) {
    if (!fit) throw new BadRequest('the team lead has not judged fit yet');
    if (fit.verdict === 'outside') throw new BadRequest('the team lead judged it outside the specialty; recommend_recruit');
    if (fit.verdict === 'sharpen') {
      if (wantedSpecialty !== undefined && wantedSpecialty !== fit.specialty) throw new BadRequest(`the team lead set the specialty to "${fit.specialty}"`);
      specialty = fit.specialty;
    } else if (wantedSpecialty !== undefined) {
      throw new BadRequest('the team lead judged it fits the current specialty; give no specialty');
    }
  }

  // 3. Each tool: the hiring check, not already held, reviewed ok by the AI Engineer.
  const seen = new Set<string>();
  const tools: TrainingTool[] = raw.map(({ tool, why }) => {
    const refused = validateToolRequest(tool, { hiring: true, holder: { name: persona.name, tools: persona.tools } });
    if (refused) throw new BadRequest(refused);
    if (persona.tools.includes(tool)) throw new BadRequest(`${tool} is already held`);
    if (seen.has(tool)) throw new BadRequest(`${tool} appears twice on the card`);
    seen.add(tool);
    const review = session.toolReviews.find((r) => r.tool === tool && r.verdict === 'ok');
    if (!review) throw new BadRequest(`${tool} has no ok review from the AI Engineer`);
    return { tool, why, review: review.notes };
  });

  // 4. The hard limits, on the persona as it would be.
  const change = { duties: dutiesWithAddition(persona.duties, duties), uses: (skills ?? []).map((s) => s.uses), tools: tools.map((t) => t.tool) };
  const over = limitError(persona, change);
  if (over) throw new BadRequest(over);

  return {
    kind: 'training', duties, extension, usage: trainingUsage(persona, change),
    ...(skills ? { skills } : {}), ...(tools.length > 0 ? { tools } : {}),
    ...(specialty !== undefined ? { specialty } : {}), ...(fit ? { fit } : {}),
  };
}

/** HR's recruit card: why training is the wrong answer, and the role, team and specialty to recruit for. */
export function validateRecruit(input: unknown, teams: Team[]): Pick<TrainingCard, 'kind' | 'reason' | 'role' | 'team' | 'specialty'> {
  const o = object(input, RECRUIT_KEYS, 'the card');
  const reason = text(o.reason, 'reason', LINE_MAX, true);
  const role = text(o.role, 'role', ROLE_MAX, true);
  if (typeof o.team !== 'string' || !teams.some((t) => t.id === o.team)) throw new BadRequest(`team must be one of ${teams.map((t) => t.id).join(', ')}`);
  const specialty = o.specialty === undefined ? undefined : specialtyOf(o.specialty);
  return { kind: 'recruit', reason, role, team: o.team, ...(specialty !== undefined ? { specialty } : {}) };
}
