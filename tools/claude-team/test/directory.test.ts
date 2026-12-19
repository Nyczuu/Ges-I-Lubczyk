import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDirectory, buildProfile } from '../src/team/directory.ts';
import type { Agreement, Persona, PersonaStatsRecord, SkillEntry, Team, Ticket } from '../src/types.ts';

function persona(id: string, role: string, team?: string, o: Partial<Persona> = {}): Persona {
  return {
    id, name: id[0]!.toUpperCase() + id.slice(1), role, model: 'sonnet', effort: 'medium', team,
    tools: ['Read'], uses: [],
    traits: { plan: 'none', selfReview: 'none', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 10, maxActiveTickets: 5 },
    compactFocus: { keep: ['k'], drop: ['d'] }, character: `${id} character.`, duties: `${id} does things. More text.`, file: `${id}.md`,
    ...o,
  };
}

const TEAMS: Team[] = [
  { id: 'eng', name: 'Engineering', lead: 'tom' },
  { id: 'qa', name: 'QA' },
  { id: 'ana', name: 'Analytics' },
];
const PERSONAS: Persona[] = [
  persona('tom', 'TechLead', 'eng'),
  persona('ada', 'Architect', 'eng', { specialty: 'DDD', uses: ['refinement-check', '.claude/skills', '*-check skills'] }),
  persona('bob', 'Developer', 'eng'),
  persona('kim', 'QA', 'qa'),
];
const CATALOG: SkillEntry[] = [
  { name: 'refinement-check', kind: 'skill', source: 'repo', description: 'Checks a spec.' },
];
const stats = (p: string): PersonaStatsRecord => ({ persona: p, turns: 3, tickets: {}, asks: {}, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0, costed: 0, costUsd: 0 });

test('directory lists teams with lead and members', () => {
  const d = buildDirectory({ personas: PERSONAS, teams: TEAMS, catalog: CATALOG });
  assert.deepEqual(d.teams, [
    { id: 'eng', name: 'Engineering', lead: 'tom', members: ['tom', 'ada', 'bob'] },
    { id: 'qa', name: 'QA', members: ['kim'] },
    { id: 'ana', name: 'Analytics', members: [] },
  ]);
  assert.deepEqual(d.people.map((p) => p.id), ['tom', 'ada', 'bob', 'kim']);
});

test('reporting lines are derived', () => {
  const people = [...PERSONAS, persona('gus', 'Developer', 'ghost')];
  const d = buildDirectory({ personas: people, teams: TEAMS, catalog: CATALOG });
  const by = (id: string) => d.people.find((p) => p.id === id)!;
  assert.equal(by('ada').reportsTo, 'tom');
  assert.equal(by('tom').reportsTo, 'you');
  assert.equal(by('kim').reportsTo, 'you');
  assert.equal(by('gus').reportsTo, 'you');
  assert.equal(by('gus').team, undefined);
  assert.deepEqual(by('ada').team, { id: 'eng', name: 'Engineering' });
  assert.equal(by('ada').specialty, 'DDD');

  const noLead = buildDirectory({ personas: PERSONAS, teams: [{ id: 'eng', name: 'Engineering', lead: 'nobody' }, ...TEAMS.slice(1)], catalog: CATALOG });
  assert.equal(noLead.people.find((p) => p.id === 'ada')!.reportsTo, 'you');
  assert.equal('lead' in noLead.teams[0]!, false, 'a lead that is not a persona is not shown');
});

test('uses carry catalog descriptions and keep entries the catalog does not know', () => {
  const ada = buildDirectory({ personas: PERSONAS, teams: TEAMS, catalog: CATALOG }).people.find((p) => p.id === 'ada')!;
  assert.deepEqual(ada.uses, [
    { entry: 'refinement-check', description: 'Checks a spec.' },
    { entry: '.claude/skills', description: null },
    { entry: '*-check skills', description: null },
  ]);
});

test('duty is the first sentence of Duties, at most 200 characters', () => {
  const long = `${'x'.repeat(300)}. Second.`;
  const d = buildDirectory({
    personas: [persona('ada', 'Architect', 'eng', { duties: 'Does A. Then B.' }), persona('bob', 'Developer', 'eng', { duties: long })],
    teams: TEAMS, catalog: CATALOG,
  });
  assert.equal(d.people[0]!.duty, 'Does A.');
  assert.equal(d.people[1]!.duty.length, 200);
});

test('profile has everything about one persona', () => {
  const agreements: Agreement[] = [
    { id: 'a1', persona: 'ada', rule: 'Ask before refactoring', why: 'scope', withWhom: 'you', channel: 'dm-ada', at: '', status: 'accepted' },
  ];
  const tickets: Ticket[] = [
    { id: 'gil-001', key: 'GIL-001', title: 'Ingredients', openedBy: 'tom', at: '', status: 'open', members: ['tom', 'ada'], turnsUsed: 0, turnCap: 60 },
    { id: 'gil-002', key: 'GIL-002', title: 'Other', openedBy: 'tom', at: '', status: 'open', members: ['tom'], turnsUsed: 0, turnCap: 60 },
  ];
  const o = { personas: PERSONAS, teams: TEAMS, catalog: CATALOG, agreements, tickets, stats: stats('ada') };
  const ada = buildProfile('ada', o)!;
  assert.equal(ada.role, 'Architect');
  assert.equal(ada.reportsTo, 'tom');
  assert.deepEqual(ada.reports, []);
  assert.equal(ada.model, 'sonnet');
  assert.equal(ada.effort, 'medium');
  assert.deepEqual(ada.tools, ['Read']);
  assert.equal(ada.traits.turnsPerTask, 10);
  assert.deepEqual(ada.compactFocus, { keep: ['k'], drop: ['d'] });
  assert.equal(ada.character, 'ada character.');
  assert.equal(ada.duties, 'ada does things. More text.');
  assert.deepEqual(ada.agreements, [{ rule: 'Ask before refactoring', why: 'scope' }]);
  assert.deepEqual(ada.tickets, [{ key: 'GIL-001', title: 'Ingredients', status: 'open' }]);
  assert.equal(ada.stats.turns, 3);
  assert.deepEqual(buildProfile('tom', { ...o, stats: stats('tom') })!.reports, ['ada', 'bob']);
  assert.equal(buildProfile('nobody', o), undefined);
});
