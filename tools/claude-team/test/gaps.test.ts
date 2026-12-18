import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectGaps } from '../src/org/gaps.ts';
import type { Message, Persona, SkillEntry, Team, Ticket } from '../src/types.ts';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function persona(id: string, role: string, team?: string, uses: string[] = [], maxActiveTickets = 5): Persona {
  return {
    id, name: id[0].toUpperCase() + id.slice(1), role, model: 'sonnet', effort: 'medium', team,
    tools: [], uses,
    traits: { plan: 'none', selfReview: 'none', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 10, maxActiveTickets },
    compactFocus: { keep: [], drop: [] }, character: '', duties: '', file: `${id}.md`,
  };
}
const TEAMS: Team[] = [
  { id: 'product', name: 'Product', lead: 'piotr' },
  { id: 'engineering', name: 'Engineering', lead: 'tomek' },
  { id: 'ai', name: 'AI', lead: 'marta' },
  { id: 'qa', name: 'QA', lead: 'kasia' },
  { id: 'hr', name: 'HR', lead: 'hania' },
  { id: 'analytics', name: 'Analytics' },
];
function nine(): Persona[] {
  return [
    persona('piotr', 'PM', 'product'), persona('ola', 'PO', 'product'),
    persona('tomek', 'TechLead', 'engineering'), persona('ada', 'Architect', 'engineering'),
    persona('bartek', 'Developer', 'engineering', [], 2),
    persona('marta', 'AI Engineer', 'ai'), persona('rafal', 'R&D', 'ai'),
    persona('kasia', 'QA', 'qa'), persona('hania', 'HR', 'hr'),
  ];
}
function ticket(id: string, status: Ticket['status'], members: string[]): Ticket {
  return { id, key: id.toUpperCase(), title: id, openedBy: 'piotr', at: ago(1), status, members, turnsUsed: 0, turnCap: 10 };
}
function esc(channel: string, from: string, text: string, days: number): Message {
  return { id: `m-${text}`, channel, author: 'system', kind: 'team', type: 'question', to: 'you', text, at: ago(days), escalatedFrom: from };
}
function run(over: Partial<Parameters<typeof detectGaps>[0]> = {}) {
  return detectGaps({ personas: nine(), teams: TEAMS, tickets: [], log: () => [], catalog: [], now: NOW, ...over });
}
const byKey = (gaps: ReturnType<typeof run>, key: string) => gaps.find(g => g.key === key);

test('an empty team is a waking gap', () => {
  const g = byKey(run(), 'empty-team:analytics');
  assert.ok(g);
  assert.equal(g.kind, 'empty-team');
  assert.equal(g.measure, 0);
  assert.equal(g.wakes, true);
  assert.equal(g.team, 'analytics');
  assert.ok(g.detail.includes('Analytics'));
});

test('overload fires at maxActiveTickets open, ready-for-gate or held tickets', () => {
  const two = [ticket('gil-001', 'open', ['bartek']), ticket('gil-002', 'held', ['bartek', 'ada'])];
  const g = byKey(run({ tickets: two }), 'overload:bartek');
  assert.ok(g);
  assert.equal(g.measure, 2);
  assert.equal(g.wakes, true);
  assert.equal(g.persona, 'bartek');
  assert.deepEqual(g.data?.tickets, ['GIL-001', 'GIL-002']);
  const stopped = [ticket('gil-001', 'open', ['bartek']), ticket('gil-002', 'stopped', ['bartek'])];
  assert.equal(byKey(run({ tickets: stopped }), 'overload:bartek'), undefined);
  assert.equal(byKey(run({ tickets: [two[0]] }), 'overload:bartek'), undefined);
});

test('escalations count against the team of the persona who was asked', () => {
  const tickets = [ticket('gil-001', 'open', ['ada']), ticket('gil-002', 'open', ['ada'])];
  const msgs: Record<string, Message[]> = {
    'gil-001': [esc('gil-001', 'ada', 'q1', 5), esc('gil-001', 'ada', 'q2', 2)],
    'gil-002': [esc('gil-002', 'ada', 'q3', 1)],
  };
  const log = (c: string) => msgs[c] ?? [];
  const g = byKey(run({ tickets, log }), 'escalations:engineering');
  assert.ok(g);
  assert.equal(g.measure, 3);
  assert.equal(g.wakes, true);
  assert.equal(g.team, 'engineering');
  assert.deepEqual(g.data?.questions, ['q3', 'q2', 'q1']);

  msgs['gil-002'].push(esc('gil-002', 'ada', 'old', 31));
  msgs['gil-002'].push(esc('gil-002', 'nobody', 'unknown', 1));
  msgs['gil-002'].push(esc('gil-002', 'ghost', 'teamless', 1));
  msgs['fb-001'] = [esc('fb-001', 'ada', 'feedback', 1)];
  const noTeam = nine().concat(persona('ghost', 'Ghost'));
  const g2 = byKey(run({ tickets, log, personas: noTeam }), 'escalations:engineering');
  assert.equal(g2?.measure, 3);
});

test('escalations keep the last five questions, newest first', () => {
  const tickets = [ticket('gil-001', 'open', ['ada'])];
  const list = [1, 2, 3, 4, 5, 6, 7].map(n => esc('gil-001', 'ada', `q${n}`, 10 - n));
  const g = byKey(run({ tickets, log: () => list }), 'escalations:engineering');
  assert.equal(g?.measure, 7);
  assert.deepEqual(g?.data?.questions, ['q7', 'q6', 'q5', 'q4', 'q3']);
});

test('two escalations inside the window are no gap', () => {
  const tickets = [ticket('gil-001', 'open', ['ada'])];
  const log = () => [esc('gil-001', 'ada', 'a', 1), esc('gil-001', 'ada', 'b', 2)];
  assert.equal(byKey(run({ tickets, log }), 'escalations:engineering'), undefined);
});

test('escalations are read from the given tickets only', () => {
  const log = (c: string) => c === 'fb-001' || c === 'dm-hania' ? [esc(c, 'ada', 'x', 1), esc(c, 'ada', 'y', 1), esc(c, 'ada', 'z', 1)] : [];
  assert.equal(byKey(run({ log }), 'escalations:engineering'), undefined);
});

const entry = (name: string, kind: SkillEntry['kind'] = 'skill', source = 'repo'): SkillEntry => ({ name, kind, source, description: `${name} description` });

test('unowned skills are named by exact entries only', () => {
  const personas = nine();
  personas[0].uses = ['plan-and-implement', '.claude/agents/unit-implementer.md', '.claude/skills', '*-check skills'];
  const catalog = [entry('caching-standards-check'), entry('plan-and-implement'), entry('unit-implementer', 'agent')];
  const g = byKey(run({ personas, catalog }), 'skills-unowned');
  assert.ok(g);
  assert.equal(g.measure, 1);
  assert.equal(g.wakes, true);
  assert.deepEqual(g.data?.skills, [{ name: 'caching-standards-check', description: 'caching-standards-check description' }]);

  const withPlugin = catalog.concat(entry('x:thing', 'skill', 'plugin:x@m'));
  assert.equal(byKey(run({ personas, catalog: withPlugin }), 'skills-unowned')?.measure, 1);
});

test('unowned skills accept every documented naming form and no gap when all are owned', () => {
  const personas = nine();
  personas[0].uses = ['a', '.claude/skills/b', '.claude/skills/c/SKILL.md', '.claude/agents/d', '.claude/agents/e.md'];
  const catalog = ['a', 'b', 'c'].map(n => entry(n)).concat(['d', 'e'].map(n => entry(n, 'agent')));
  assert.equal(byKey(run({ personas, catalog }), 'skills-unowned'), undefined);
});

test('chart-only flags do not wake', () => {
  const personas = nine().filter(p => p.id !== 'rafal' && p.id !== 'ola');
  personas.push(persona('zed', 'Dev'), persona('lost', 'Dev', 'nowhere'));
  const teams = TEAMS.concat({ id: 'ops', name: 'Ops' }, { id: 'support', name: 'Support', lead: 'ada' });
  personas.push(persona('olek', 'Ops', 'ops'), persona('sue', 'Support', 'support'), persona('sam', 'Support', 'support'));
  const gaps = run({ personas, teams });
  for (const key of ['single:qa', 'single:hr', 'no-lead:ops', 'no-team:zed', 'no-team:lost', 'lead-outside:support']) {
    const g = byKey(gaps, key);
    assert.ok(g, key);
    assert.equal(g.wakes, false, key);
  }
  assert.equal(byKey(gaps, 'single:ops')?.team, 'ops');
  assert.equal(byKey(gaps, 'no-team:zed')?.persona, 'zed');
});

test('a lead that is not a persona counts as no lead', () => {
  const teams = TEAMS.map(t => t.id === 'qa' ? { ...t, lead: 'ghost' } : t);
  assert.ok(byKey(run({ teams }), 'no-lead:qa'));
  assert.equal(byKey(run({ teams }), 'lead-outside:qa'), undefined);
});

test('a healthy fixture has no chart-only flags except single-member teams', () => {
  const kinds = new Set(run().map(g => g.kind));
  assert.deepEqual([...kinds].sort(), ['empty-team', 'single']);
});

test('detail contains the measure and output is sorted by key', () => {
  const tickets = [ticket('gil-001', 'open', ['bartek']), ticket('gil-002', 'open', ['bartek'])];
  const log = () => [esc('gil-001', 'ada', 'a', 1), esc('gil-001', 'ada', 'b', 1), esc('gil-001', 'ada', 'c', 1)];
  const gaps = run({ tickets, log, catalog: [entry('lonely')] });
  assert.ok(gaps.length >= 4);
  for (const g of gaps) if (g.measure > 0) assert.ok(g.detail.includes(String(g.measure)), g.key);
  assert.deepEqual(gaps.map(g => g.key), gaps.map(g => g.key).sort());
});
