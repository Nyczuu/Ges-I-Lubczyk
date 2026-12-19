import { localDay } from '../state/gaps.ts';
import { isReask } from '../state/stats.ts';
import type {
  Agreement, Change, DailyStats, GapRecord, HealthMetric, HealthRow, HealthTeam, HealthView, HealthWindow, Persona,
  PersonaStatsRecord, ReaskEntry, Team, TeamSettings,
} from '../types.ts';

export interface HealthInput {
  window: HealthWindow; now: number;
  personas: Persona[]; teams: Team[];
  records: PersonaStatsRecord[]; daily: DailyStats[]; reasks: (persona: string) => ReaskEntry[];
  agreements: (persona: string) => Agreement[]; changes: (persona: string) => Change[];
  gaps: GapRecord[];
  settings: TeamSettings; defaults: TeamSettings;
}

const METRICS: HealthMetric[] = ['compactions', 'reasked', 'capStops', 'perTurnUsd'];
/** Counts need at least this value to be flagged; $/turn has no floor. */
const COUNT_FLOOR = 3;
/** Fewer personas with turns than this and the median means nothing: no flags. */
const MIN_ACTIVE = 3;

/** Local days `from` to `to - 1` days back from `now`, oldest first (calendar arithmetic, so DST cannot skip a day). */
function days(now: number, from: number, to: number): string[] {
  const d = new Date(now);
  const out: string[] = [];
  for (let back = to - 1; back >= from; back--) out.push(localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12).getTime()));
  return out;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

interface Counts { turns: number; costed: number; costUsd: number; compactions: number; reasked: number; capStops: number; spark: number[] }

function windowCounts(i: HealthInput, persona: string, span: string[] | null): Counts {
  if (span === null) {
    const r = i.records.find((x) => x.persona === persona);
    return { turns: r?.turns ?? 0, costed: r?.costed ?? 0, costUsd: r?.costUsd ?? 0, compactions: r?.compactions ?? 0, reasked: r?.reasked ?? 0,
      capStops: (r?.capStops ?? 0) + (r?.turnsPerTaskStops ?? 0), spark: [] };
  }
  const mine = i.daily.filter((x) => x.persona === persona && span.includes(x.day));
  const sum = (k: keyof DailyStats): number => mine.reduce((n, x) => n + (x[k] as number), 0);
  return {
    turns: sum('turns'), costed: sum('costed'), costUsd: sum('costUsd'), compactions: sum('compactions'), reasked: sum('reasked'),
    capStops: sum('capStops') + sum('turnsPerTaskStops'),
    spark: span.map((dd) => mine.filter((x) => x.day === dd).reduce((n, x) => n + x.turns, 0)),
  };
}

function nearDuplicates(rules: string[]): number {
  return rules.filter((r, k) => rules.some((o, j) => j !== k && isReask(r, o))).length;
}

/** The team health view: per-persona counters for the window, team medians and flags, grouped by team. */
export function buildHealth(i: HealthInput): HealthView {
  const n = i.window === '7d' ? 7 : i.window === '30d' ? 30 : 0;
  const span = n > 0 ? days(i.now, 0, n) : null;
  const prevSpan = n > 0 ? days(i.now, n, 2 * n) : null;

  const rows: HealthRow[] = i.personas.map((p) => {
    const c = windowCounts(i, p.id, span);
    const active = c.turns > 0;
    const agreed = i.agreements(p.id).filter((a) => a.status === 'accepted');
    const changes = [...i.changes(p.id)].sort((a, b) => b.at.localeCompare(a.at));
    return {
      persona: p.id, name: p.name, role: p.role, model: p.model, effort: p.effort,
      turns: active ? c.turns : null,
      compactions: active ? c.compactions : null,
      reasked: active ? c.reasked : null,
      capStops: active ? c.capStops : null,
      perTurnUsd: c.costed > 0 ? c.costUsd / c.costed : null,
      costUsd: active || c.costUsd > 0 ? c.costUsd : null,
      costed: c.costed,
      spark: c.spark,
      agreements: agreed.length,
      nearDuplicates: nearDuplicates(agreed.map((a) => a.rule)),
      flags: [],
      tunedAt: changes[0]?.at ?? null,
      reasks: i.reasks(p.id),
      changes: changes.slice(0, 3),
    };
  });

  const active = rows.filter((r) => r.turns !== null);
  const medians = Object.fromEntries(METRICS.map((m) => [m, active.length < MIN_ACTIVE ? null
    : median(active.map((r) => r[m]).filter((v): v is number => v !== null))])) as Record<HealthMetric, number | null>;
  for (const r of active) {
    for (const m of METRICS) {
      const v = r[m];
      const med = medians[m];
      if (v === null || med === null) continue;
      const floor = m === 'perTurnUsd' ? med > 0 : v >= COUNT_FLOOR;
      if (floor && v >= 2 * med) r.flags.push(m);
    }
  }

  const loaded = new Set(i.personas.map((p) => p.id));
  const costIn = (s: string[]): { cost: number; any: boolean } => {
    const inSpan = i.daily.filter((x) => loaded.has(x.persona) && s.includes(x.day));
    return { cost: inSpan.reduce((t, x) => t + x.costUsd, 0), any: inSpan.length > 0 };
  };
  const costUsd = span ? costIn(span).cost : i.records.filter((r) => loaded.has(r.persona)).reduce((t, r) => t + (r.costUsd ?? 0), 0);
  const prev = prevSpan ? costIn(prevSpan) : null;

  const known = new Set(i.teams.map((t) => t.id));
  const teams: HealthTeam[] = i.teams.map((t) => ({
    id: t.id, name: t.name, ...(t.lead ? { lead: t.lead } : {}),
    gaps: i.gaps.filter((g) => g.status === 'open' && g.team === t.id).map((g) => g.kind),
    rows: rows.filter((r) => i.personas.find((p) => p.id === r.persona)!.team === t.id),
  }));
  const orphans = rows.filter((r) => { const t = i.personas.find((p) => p.id === r.persona)!.team; return t === undefined || !known.has(t); });
  if (orphans.length > 0) teams.push({ id: null, name: 'no team', gaps: [], rows: orphans });

  return {
    window: i.window, teams, medians, costUsd,
    prevCostUsd: prev && prev.any ? prev.cost : null,
    settings: (Object.keys(i.settings) as (keyof TeamSettings)[]).map((key) => ({ key, value: i.settings[key], overridden: i.settings[key] !== i.defaults[key] })),
  };
}
