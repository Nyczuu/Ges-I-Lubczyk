import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHealth } from '../src/team/health.ts';
import type { Agreement, Change, DailyStats, GapRecord, Persona, PersonaStatsRecord, Team, TeamSettings } from '../src/types.ts';

const NOW = new Date(2026, 11, 19, 12, 0).getTime();
const day = (back: number): string => {
  const d = new Date(2026, 11, 19 - back);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const persona = (id: string, team?: string): Persona => ({
  id, name: id[0]!.toUpperCase() + id.slice(1), role: 'Developer', model: 'opus', effort: 'high', ...(team ? { team } : {}),
  tools: [], uses: [], traits: { plan: 'none', selfReview: 'none', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 10, maxActiveTickets: 5 },
  compactFocus: { keep: [], drop: [] }, character: '', duties: '', file: `${id}.md`,
});
const row = (p: string, back: number, o: Partial<DailyStats> = {}): DailyStats =>
  ({ persona: p, day: day(back), turns: 1, costed: 0, costUsd: 0, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0, ...o });
const record = (p: string, o: Partial<PersonaStatsRecord> = {}): PersonaStatsRecord =>
  ({ persona: p, turns: 0, tickets: {}, asks: {}, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0, costed: 0, costUsd: 0, ...o });
const SETTINGS: TeamSettings = { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: 3 };
const TEAMS: Team[] = [{ id: 'engineering', name: 'Engineering', lead: 'tomek' }, { id: 'hr', name: 'HR', lead: 'hania' }];

function input(o: Partial<Parameters<typeof buildHealth>[0]> = {}): Parameters<typeof buildHealth>[0] {
  return {
    window: '7d', now: NOW,
    personas: [persona('tomek', 'engineering'), persona('ada', 'engineering'), persona('hania', 'hr')],
    teams: TEAMS, records: [], daily: [], reasks: () => [], agreements: () => [], changes: () => [], gaps: [],
    settings: SETTINGS, defaults: SETTINGS, ...o,
  };
}
const rows = (v: ReturnType<typeof buildHealth>) => v.teams.flatMap((t) => t.rows);
const get = (v: ReturnType<typeof buildHealth>, id: string) => rows(v).find((r) => r.persona === id)!;

test('7d sums the last seven local days and draws one spark bar per day', () => {
  const v = buildHealth(input({ daily: [row('tomek', 0, { turns: 2 }), row('tomek', 6, { turns: 3 }), row('tomek', 7, { turns: 50 })] }));
  const t = get(v, 'tomek');
  assert.equal(t.turns, 5);
  assert.deepEqual(t.spark, [3, 0, 0, 0, 0, 0, 2]);
  assert.equal(buildHealth(input({ window: '30d', daily: [row('tomek', 7, { turns: 50 })] })).teams[0]!.rows[0]!.spark.length, 30);
});

test('all uses the all-time counters and has no spark and no previous cost', () => {
  const v = buildHealth(input({ window: 'all', records: [record('tomek', { turns: 212, compactions: 14, costed: 10, costUsd: 4 })], daily: [row('tomek', 0, { turns: 2, costUsd: 1 })] }));
  const t = get(v, 'tomek');
  assert.equal(t.turns, 212);
  assert.equal(t.compactions, 14);
  assert.deepEqual(t.spark, []);
  assert.equal(t.perTurnUsd, 0.4);
  assert.equal(v.costUsd, 4);
  assert.equal(v.prevCostUsd, null);
});

test('previous cost sums the window before, and is null when that window has no rows', () => {
  const v = buildHealth(input({ daily: [row('tomek', 0, { costUsd: 3 }), row('ada', 8, { costUsd: 2 })] }));
  assert.equal(v.costUsd, 3);
  assert.equal(v.prevCostUsd, 2);
  assert.equal(buildHealth(input({ daily: [row('tomek', 0, { costUsd: 3 })] })).prevCostUsd, null);
});

test('per-turn cost divides by costed turns, null with none', () => {
  const v = buildHealth(input({ daily: [row('tomek', 0, { turns: 4, costed: 2, costUsd: 1 }), row('ada', 0, { turns: 3 })] }));
  assert.equal(get(v, 'tomek').perTurnUsd, 0.5);
  assert.equal(get(v, 'ada').perTurnUsd, null);
});

test('a count is flagged at twice the median and at least 3; $/turn needs only twice the median', () => {
  const four = [persona('a1'), persona('a2'), persona('a3'), persona('a4')];
  const re = buildHealth(input({ personas: four, daily: [row('a1', 0), row('a2', 0), row('a3', 0), row('a4', 0, { reasked: 3 })] }));
  assert.deepEqual(get(re, 'a4').flags, ['reasked']);
  assert.deepEqual(get(re, 'a1').flags, []);
  const three = [persona('a1'), persona('a2'), persona('a3')];
  const low = buildHealth(input({ personas: three, daily: [row('a1', 0, { reasked: 1 }), row('a2', 0, { reasked: 1 }), row('a3', 0, { reasked: 2 })] }));
  assert.deepEqual(rows(low).flatMap((r) => r.flags), []);
  const cost = buildHealth(input({ personas: three, daily: [
    row('a1', 0, { costed: 1, costUsd: 0.1 }), row('a2', 0, { costed: 1, costUsd: 0.1 }), row('a3', 0, { costed: 1, costUsd: 0.25 })] }));
  assert.deepEqual(get(cost, 'a3').flags, ['perTurnUsd']);
});

test('no flags and no NaN when fewer than three personas have turns', () => {
  const v = buildHealth(input({ daily: [row('tomek', 0, { reasked: 9, costed: 1, costUsd: 1 })] }));
  assert.deepEqual(v.medians, { compactions: null, reasked: null, capStops: null, perTurnUsd: null });
  assert.deepEqual(get(v, 'tomek').flags, []);
  const ada = get(v, 'ada');
  assert.equal(ada.turns, null);
  assert.equal(ada.reasked, null);
  assert.equal(ada.perTurnUsd, null);
  assert.ok(!JSON.stringify(v).includes('NaN'));
});

test('rows follow teams.yml order, a persona of an unknown team goes under no team, and stats of an unloaded persona are ignored', () => {
  const v = buildHealth(input({
    personas: [persona('hania', 'hr'), persona('zed', 'nope'), persona('ada', 'engineering'), persona('tomek', 'engineering'), persona('solo')],
    daily: [row('ghost', 0, { costUsd: 5 })], records: [record('ghost', { turns: 9 })],
  }));
  assert.deepEqual(v.teams.map((t) => [t.id, t.name, t.lead, t.rows.map((r) => r.persona)]), [
    ['engineering', 'Engineering', 'tomek', ['ada', 'tomek']],
    ['hr', 'HR', 'hania', ['hania']],
    [null, 'no team', undefined, ['zed', 'solo']],
  ]);
  assert.equal(v.costUsd, 0);
});

test('near-duplicates count accepted agreements similar to another of the same persona', () => {
  const a = (id: string, rule: string): Agreement => ({ id, persona: 'tomek', rule, why: '', withWhom: 'you', channel: 'dm-tomek', at: '', status: 'accepted' });
  const v = buildHealth(input({ agreements: (p) => (p === 'tomek' ? [
    a('1', 'Always run the migration tests before opening a draft pull request'),
    a('2', 'Always run migration tests before opening the draft pull request'),
    a('3', 'Use GenericAttribute for one-off product fields'),
  ] : []) }));
  assert.equal(get(v, 'tomek').agreements, 3);
  assert.equal(get(v, 'tomek').nearDuplicates, 2);
});

test('team header carries open gap kinds; settings mark overrides; tuned is the newest change', () => {
  const gap = (kind: GapRecord['kind'], team: string, status: GapRecord['status']): GapRecord =>
    ({ id: kind, key: kind, kind, measure: 1, detail: '', team, wakes: false, firstSeen: '', status, offers: 0 });
  const ch = (at: string): Change => ({ persona: 'tomek', field: 'effort', from: 'high', to: 'xhigh', by: 'you', at });
  const v = buildHealth(input({
    gaps: [gap('no-lead', 'hr', 'open'), gap('overload', 'hr', 'dismissed')],
    settings: { ...SETTINGS, compactAt: 0.6 },
    changes: (p) => (p === 'tomek' ? [ch('2026-12-01T00:00:00Z'), ch('2026-12-17T00:00:00Z'), ch('2026-12-10T00:00:00Z'), ch('2026-12-05T00:00:00Z')] : []),
  }));
  assert.deepEqual(v.teams.find((t) => t.id === 'hr')!.gaps, ['no-lead']);
  assert.deepEqual(v.settings.find((s) => s.key === 'compactAt'), { key: 'compactAt', value: 0.6, overridden: true });
  assert.equal(v.settings.find((s) => s.key === 'ticketTurnCap')!.overridden, false);
  assert.equal(get(v, 'tomek').tunedAt, '2026-12-17T00:00:00Z');
  assert.deepEqual(get(v, 'tomek').changes.map((c) => c.at), ['2026-12-17T00:00:00Z', '2026-12-10T00:00:00Z', '2026-12-05T00:00:00Z']);
  assert.equal(get(v, 'ada').tunedAt, null);
});

test('30d compares with the 30 days before it', () => {
  const v = buildHealth(input({ window: '30d', daily: [row('tomek', 0, { costUsd: 3 }), row('tomek', 45, { costUsd: 2 }), row('tomek', 60, { costUsd: 9 })] }));
  assert.equal(v.costUsd, 3);
  assert.equal(v.prevCostUsd, 2);
});
