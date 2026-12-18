import type { DetectedGap, Message, Persona, SkillEntry, Team, Ticket } from '../types.ts';

const WINDOW_MS = 30 * 24 * 3600 * 1000;
const ESCALATION_THRESHOLD = 3;
const ACTIVE: Ticket['status'][] = ['open', 'ready-for-gate', 'held'];
const QUESTIONS_KEPT = 5;

/** True when a persona's `uses` entry names this repo skill or agent exactly (no folder pointers, no globs). */
function named(entry: SkillEntry, uses: string[]): boolean {
  const forms = entry.kind === 'agent'
    ? [entry.name, `.claude/agents/${entry.name}`, `.claude/agents/${entry.name}.md`]
    : [entry.name, `.claude/skills/${entry.name}`, `.claude/skills/${entry.name}/SKILL.md`];
  return uses.some(u => forms.includes(u));
}

/** Pure: derives the team's gaps from the roster, the tickets, escalations and the skill catalog. */
export function detectGaps(o: {
  personas: Persona[]; teams: Team[]; tickets: Ticket[];
  log: (channel: string) => Message[]; catalog: SkillEntry[]; now: number;
}): DetectedGap[] {
  const gaps: DetectedGap[] = [];
  const personaById = new Map(o.personas.map(p => [p.id, p]));
  const teamById = new Map(o.teams.map(t => [t.id, t]));

  for (const team of o.teams) {
    const members = o.personas.filter(p => p.team === team.id);
    if (members.length === 0) {
      gaps.push({ key: `empty-team:${team.id}`, kind: 'empty-team', measure: 0, wakes: true, team: team.id,
        detail: `${team.name} has no members` });
      continue;
    }
    if (members.length === 1) {
      gaps.push({ key: `single:${team.id}`, kind: 'single', measure: 1, wakes: false, team: team.id,
        detail: `${team.name} has 1 member and no backup` });
    }
    const lead = team.lead ? personaById.get(team.lead) : undefined;
    if (!lead) {
      gaps.push({ key: `no-lead:${team.id}`, kind: 'no-lead', measure: 0, wakes: false, team: team.id,
        detail: `${team.name} has members but no lead` });
    } else if (lead.team !== team.id) {
      gaps.push({ key: `lead-outside:${team.id}`, kind: 'lead-outside', measure: 0, wakes: false, team: team.id,
        detail: `${team.name} is led by ${lead.name}, who is not a member of it` });
    }
  }

  for (const p of o.personas) {
    if (!p.team || !teamById.has(p.team)) {
      gaps.push({ key: `no-team:${p.id}`, kind: 'no-team', measure: 0, wakes: false, persona: p.id,
        detail: p.team ? `${p.name} is in team "${p.team}", which does not exist` : `${p.name} is in no team` });
    }
    const mine = o.tickets.filter(t => ACTIVE.includes(t.status) && t.members.includes(p.id));
    if (mine.length >= p.traits.maxActiveTickets) {
      gaps.push({ key: `overload:${p.id}`, kind: 'overload', measure: mine.length, wakes: true, persona: p.id,
        detail: `${p.name} is in ${mine.length} active tickets (limit ${p.traits.maxActiveTickets})`,
        data: { tickets: mine.map(t => t.key) } });
    }
  }

  const perTeam = new Map<string, Message[]>();
  for (const t of o.tickets) {
    for (const m of o.log(t.id)) {
      if (!m.escalatedFrom) continue;
      const at = Date.parse(m.at);
      if (Number.isNaN(at) || at < o.now - WINDOW_MS) continue;
      const teamId = personaById.get(m.escalatedFrom)?.team;
      if (!teamId || !teamById.has(teamId)) continue;
      perTeam.set(teamId, [...(perTeam.get(teamId) ?? []), m]);
    }
  }
  for (const [teamId, msgs] of perTeam) {
    if (msgs.length < ESCALATION_THRESHOLD) continue;
    const newest = [...msgs].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    gaps.push({ key: `escalations:${teamId}`, kind: 'escalations', measure: msgs.length, wakes: true, team: teamId,
      detail: `${msgs.length} questions from ${teamById.get(teamId)!.name} escalated to the developer in 30 days`,
      data: { questions: newest.slice(0, QUESTIONS_KEPT).map(m => m.text) } });
  }

  const unowned = o.catalog
    .filter(e => e.source === 'repo' && !o.personas.some(p => named(e, p.uses)))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (unowned.length > 0) {
    gaps.push({ key: 'skills-unowned', kind: 'skills-unowned', measure: unowned.length, wakes: true,
      detail: `${unowned.length} repo skills or agents are named by no persona`,
      data: { skills: unowned.map(e => ({ name: e.name, description: e.description })) } });
  }

  return gaps.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
