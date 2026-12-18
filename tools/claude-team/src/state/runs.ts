import fs from 'node:fs';
import path from 'node:path';
import type { RunAgent, RunDetail, RunSummary, RunUnit } from '../types.ts';

const RUN_ID = /^[A-Za-z0-9._-]{1,120}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,120}$/;
const MAX_DEPTH = 6;
/** The observer page's thresholds for a `running` file: presence silent, no write while at a gate, stale. */
const PRESENCE_SILENT_MS = 90_000;
const GATE_SILENT_MS = 3 * 60_000;
const STALE_DEFAULT_MS = 12 * 3_600_000;

type Json = Record<string, unknown>;

const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function toAgent(raw: unknown): RunAgent {
  const a = obj(raw);
  const u = obj(a.usage);
  return {
    role: str(a.role) || str(a.subagentType) || 'agent',
    model: typeof a.model === 'string' ? a.model : null,
    description: str(a.description),
    durationMs: n(a.durationMs), turns: n(a.turns), costUsd: n(a.costUsd),
    tokens: { input: n(u.input), cacheRead: n(u.cacheRead), cacheWrite: n(u.cacheWrite), output: n(u.output) },
  };
}

function toUnit(raw: unknown): RunUnit {
  const u = obj(raw);
  return { id: str(u.id), status: str(u.status), round: n(u.round), reviews: n(u.reviews), flagged: u.flagged === true };
}

function toDetail(run: Json): RunDetail {
  const agents = Array.isArray(run.agents) ? run.agents : [];
  const orchestratorCostUsd = n(obj(run.orchestrator).costUsd);
  return {
    runId: str(run.runId), ticket: str(run.ticket), skill: str(run.skill), status: str(run.status),
    result: typeof run.result === 'string' ? run.result : null,
    startedAt: str(run.startedAt),
    endedAt: typeof run.endedAt === 'string' ? run.endedAt : null,
    costUsd: orchestratorCostUsd + agents.reduce<number>((sum, a) => sum + n(obj(a).costUsd), 0),
    agents: agents.length,
    units: Object.values(obj(run.units)).map(toUnit),
    agentList: agents.map(toAgent),
    orchestratorCostUsd,
  };
}

function summary(d: RunDetail): RunSummary {
  const { units: _u, agentList: _a, orchestratorCostUsd: _o, ...s } = d;
  return s;
}

/** Reads observer run files (`<root>/**\/<KEY>.runs/<runId>.json`) fresh on every call: live runs change. */
export class RunStore {
  readonly root: string;
  private readonly now: () => number;

  constructor(root: string, now: () => number = Date.now) { this.root = root; this.now = now; }

  /**
   * A `running` file as the observer page reads it: the last session's presence file
   * (`<home>/sessions/<id>.json`, beside the runs folder) decides when there is one; otherwise the file's age.
   * A persona turn that was stopped never closes its run, so the written status alone would say `running` forever.
   */
  private liveStatus(run: Json, file: string): string {
    const now = this.now();
    const ids = Array.isArray(run.sessionIds) ? run.sessionIds : [];
    const last = ids[ids.length - 1];
    if (typeof last === 'string' && SESSION_ID.test(last)) {
      try {
        const p = obj(JSON.parse(fs.readFileSync(path.join(path.dirname(this.root), 'sessions', `${last}.json`), 'utf8')));
        const updated = Date.parse(str(p.updatedAt));
        if (p.state === 'ended' || p.state === 'closed' || !(now - updated <= PRESENCE_SILENT_MS)) return 'ended without closing';
        return 'running';
      } catch { /* no presence file: fall back to the file's age */ }
    }
    let age: number;
    try { age = now - fs.statSync(file).mtimeMs; } catch { return 'running'; }
    const staleAfter = typeof run.staleAfterMs === 'number' && run.staleAfterMs > 0 ? run.staleAfterMs : STALE_DEFAULT_MS;
    if (age > staleAfter) return 'abandoned';
    if (age > GATE_SILENT_MS) return 'waiting at gate';
    return 'running';
  }

  /** Every `<KEY>.runs` directory under the root, without following symlinks. */
  private runDirs(only?: string): string[] {
    const found: string[] = [];
    const walk = (dir: string, depth: number): void => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.isSymbolicLink() || !e.isDirectory()) continue;
        const full = path.join(dir, e.name);
        if (e.name.endsWith('.runs')) {
          if (only === undefined || e.name === only) found.push(full);
          continue;
        }
        if (depth < MAX_DEPTH) walk(full, depth + 1);
      }
    };
    walk(this.root, 1);
    return found;
  }

  private read(file: string): RunDetail | undefined {
    let parsed: unknown;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
    const run = obj(parsed);
    if (typeof run.runId !== 'string' || typeof run.startedAt !== 'string') return undefined;
    const d = toDetail(run);
    return d.status === 'running' ? { ...d, status: this.liveStatus(run, file) } : d;
  }

  list(ticketKey: string): RunSummary[] {
    const out: RunSummary[] = [];
    for (const dir of this.runDirs(`${ticketKey}.runs`)) {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.json')) continue;
        const d = this.read(path.join(dir, e.name));
        if (d) out.push(summary(d));
      }
    }
    return out.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  }

  get(runId: string): RunDetail | undefined {
    if (!RUN_ID.test(runId) || runId.includes('..')) return undefined;
    for (const dir of this.runDirs()) {
      const file = path.join(dir, `${runId}.json`);
      try { if (!fs.lstatSync(file).isFile()) continue; } catch { continue; }
      const d = this.read(file);
      if (d) return d;
    }
    return undefined;
  }
}
