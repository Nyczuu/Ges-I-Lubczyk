import { BadRequest } from '../team/ticket-router.ts';
import type { BrainstormCard, BrainstormIdea, BrainstormOption } from '../types.ts';

/** Members a lead may add besides itself and the TechLead. */
export const BRAINSTORM_MAX_EXTRA = 4;
/** Ideas one member may submit in the ideas round. */
export const BRAINSTORM_MAX_IDEAS = 5;

const OUTCOME_KEYS = new Set(['summary', 'options', 'recommended', 'why', 'consensus', 'dissent']);
const OPTION_KEYS = new Set(['title', 'description', 'pros', 'cons', 'supporters']);
const LINEUP_KEYS = new Set(['members', 'why']);
const IDEA_KEYS = new Set(['title', 'text']);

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

function list(v: unknown, name: string, min: number, max: number): unknown[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) throw new BadRequest(`${name} must be a list of ${min} to ${max} entries`);
  return v;
}

/** The lead's outcome card; throws `BadRequest` with the first problem. Supporters must be members of the session. */
export function validateOutcome(input: unknown, members: string[]): Pick<BrainstormCard, 'summary' | 'options' | 'recommended' | 'recommendWhy' | 'consensus' | 'dissent'> {
  const o = object(input, OUTCOME_KEYS, 'the outcome');
  const summary = text(o.summary, 'summary', 600, false);
  const options: BrainstormOption[] = list(o.options, 'options', 2, 4).map((raw, i) => {
    const x = object(raw, OPTION_KEYS, `option ${i}`);
    const supporters = list(x.supporters ?? [], `option ${i} supporters`, 0, members.length).map((id) => {
      if (typeof id !== 'string' || !members.includes(id)) throw new BadRequest(`${String(id)} is not a member`);
      return id;
    });
    return {
      title: text(x.title, `option ${i} title`, 80, true),
      description: text(x.description, `option ${i} description`, 1000, false),
      pros: text(x.pros, `option ${i} pros`, 400, false),
      cons: text(x.cons, `option ${i} cons`, 400, false),
      supporters: [...new Set(supporters)],
    };
  });
  if (!Number.isInteger(o.recommended) || (o.recommended as number) < 0 || (o.recommended as number) >= options.length) {
    throw new BadRequest('recommended must be an option index');
  }
  const recommendWhy = text(o.why, 'why', 400, false);
  if (typeof o.consensus !== 'boolean') throw new BadRequest('consensus must be true or false');
  if (o.consensus && o.dissent !== undefined) throw new BadRequest('dissent is only for a card without consensus');
  const dissent = o.consensus ? undefined : text(o.dissent, 'dissent', 400, false);
  return { summary, options, recommended: o.recommended as number, recommendWhy, consensus: o.consensus, ...(dissent ? { dissent } : {}) };
}

/**
 * The lead's line-up: the extra members it asks for (the lead and the TechLead are added, and ignored when listed),
 * returned as the full member list `[lead, techLead, ...others]`. Throws `BadRequest`.
 */
export function validateLineup(input: unknown, o: { lead: string; techLead: string; known: (id: string) => boolean }): { members: string[]; why: string } {
  const x = object(input, LINEUP_KEYS, 'the line-up');
  const why = text(x.why, 'why', 300, true);
  if (!Array.isArray(x.members)) throw new BadRequest('members must be a list of persona ids');
  const extra: string[] = [];
  for (const id of x.members) {
    if (typeof id !== 'string' || !o.known(id)) throw new BadRequest(`unknown persona ${String(id)}`);
    if (id === o.lead || id === o.techLead || extra.includes(id)) continue;
    extra.push(id);
  }
  if (extra.length > BRAINSTORM_MAX_EXTRA) throw new BadRequest(`at most ${BRAINSTORM_MAX_EXTRA} members besides the lead and the TechLead`);
  return { members: [o.lead, o.techLead, ...extra], why };
}

/** One member's ideas for the ideas round: 0-5 of them; an empty list is an explicit pass. Throws `BadRequest`. */
export function validateIdeas(input: unknown): BrainstormIdea[] {
  const x = object(input, new Set(['ideas']), 'the ideas');
  return list(x.ideas, 'ideas', 0, BRAINSTORM_MAX_IDEAS).map((raw, i) => {
    const idea = object(raw, IDEA_KEYS, `idea ${i}`);
    return { title: text(idea.title, `idea ${i} title`, 80, true), text: text(idea.text, `idea ${i} text`, 600, false) };
  });
}
