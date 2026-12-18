import type { Agreement, Persona, PersonaStatsRecord, SkillEntry, Team, Ticket, Traits } from '../types.ts';

export interface DirectoryUse { entry: string; description: string | null }
export interface DirectoryPerson {
  id: string; name: string; role: string; team?: { id: string; name: string }; specialty?: string;
  /** Persona id, or 'you' for the developer. */
  reportsTo: string;
  uses: DirectoryUse[];
  /** The first sentence of Duties. */
  duty: string;
}
export interface Directory { teams: { id: string; name: string; lead?: string; members: string[] }[]; people: DirectoryPerson[] }
export interface Profile extends DirectoryPerson {
  model: string; effort: string; tools: string[]; traits: Traits; compactFocus: { keep: string[]; drop: string[] };
  /** Persona ids reporting to this one. */
  reports: string[];
  character: string; duties: string;
  agreements: { rule: string; why: string }[];
  tickets: { key: string; title: string; status: string }[];
  stats: PersonaStatsRecord;
}

const DUTY_MAX = 200;

/** Up to and including the first `. `, or the whole text; at most 200 characters. */
function firstSentence(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  const end = one.indexOf('. ');
  return (end < 0 ? one : one.slice(0, end + 1)).slice(0, DUTY_MAX);
}

/** The team lead when the persona is a member of a team whose lead is another known persona; otherwise the developer. */
function reportsTo(p: Persona, team: Team | undefined, ids: Set<string>): string {
  return team?.lead && team.lead !== p.id && ids.has(team.lead) ? team.lead : 'you';
}

function person(p: Persona, teams: Team[], ids: Set<string>, catalog: SkillEntry[]): DirectoryPerson {
  const team = teams.find((t) => t.id === p.team);
  return {
    id: p.id, name: p.name, role: p.role,
    ...(team ? { team: { id: team.id, name: team.name } } : {}),
    ...(p.specialty !== undefined ? { specialty: p.specialty } : {}),
    reportsTo: reportsTo(p, team, ids),
    uses: p.uses.map((entry) => ({ entry, description: catalog.find((c) => c.name === entry)?.description || null })),
    duty: firstSentence(p.duties),
  };
}

/** The whole team for HR: teams with their lead and members, and each person's role, team, line and skills. */
export function buildDirectory(o: { personas: Persona[]; teams: Team[]; catalog: SkillEntry[] }): Directory {
  const ids = new Set(o.personas.map((p) => p.id));
  return {
    teams: o.teams.map((t) => ({
      // A lead that is not a known persona is left out, so the directory never names someone who does not exist.
      id: t.id, name: t.name, ...(t.lead !== undefined && ids.has(t.lead) ? { lead: t.lead } : {}),
      members: o.personas.filter((p) => p.team === t.id).map((p) => p.id),
    })),
    people: o.personas.map((p) => person(p, o.teams, ids, o.catalog)),
  };
}

/** Everything about one persona, or undefined for an unknown id. `agreements` are that persona's accepted ones. */
export function buildProfile(id: string, o: {
  personas: Persona[]; teams: Team[]; catalog: SkillEntry[]; agreements: Agreement[]; tickets: Ticket[]; stats: PersonaStatsRecord;
}): Profile | undefined {
  const p = o.personas.find((x) => x.id === id);
  if (!p) return undefined;
  const ids = new Set(o.personas.map((x) => x.id));
  return {
    ...person(p, o.teams, ids, o.catalog),
    model: p.model, effort: p.effort, tools: [...p.tools], traits: { ...p.traits },
    compactFocus: { keep: [...p.compactFocus.keep], drop: [...p.compactFocus.drop] },
    reports: o.personas.filter((x) => x.id !== p.id && reportsTo(x, o.teams.find((t) => t.id === x.team), ids) === p.id).map((x) => x.id),
    character: p.character, duties: p.duties,
    agreements: o.agreements.filter((a) => a.persona === p.id && a.status === 'accepted').map((a) => ({ rule: a.rule, why: a.why })),
    tickets: o.tickets.filter((t) => t.members.includes(p.id)).map((t) => ({ key: t.key, title: t.title, status: t.status })),
    stats: o.stats,
  };
}
