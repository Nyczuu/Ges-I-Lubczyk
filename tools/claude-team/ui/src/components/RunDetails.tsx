import { useEffect, useState } from 'preact/hooks';
import type { RunDetail, RunSummary } from '../../../src/types.ts';
import { api } from '../api.ts';
import { formatCost, formatDuration, formatTokens } from '../state.ts';

interface Props {
  /** The ticket key the runs are filed under, e.g. `GIL-006`. */
  ticketKey: string;
  onBack: () => void;
}

/** `running` for a live run, nothing for one left open (its status says why), otherwise the elapsed time. */
function duration(r: RunSummary): string {
  if (!r.endedAt) return r.status === 'running' ? 'running' : '–';
  const ms = Date.parse(r.endedAt) - Date.parse(r.startedAt);
  return Number.isNaN(ms) ? '' : formatDuration(ms);
}

function started(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'short', timeStyle: 'short', hour12: false });
}

function Detail({ run }: { run: RunDetail }) {
  return (
    <section aria-label={`run ${run.runId}`}>
      <p class="sub">{run.result ?? 'no result recorded'}</p>
      {run.units.length > 0 && (
        <table aria-label="units">
          <thead><tr><th>unit</th><th>status</th><th>round</th><th>reviews</th><th>flagged</th></tr></thead>
          <tbody>
            {run.units.map((u) => (
              <tr key={u.id}><td class="mono">{u.id}</td><td>{u.status}</td><td>{u.round}</td><td>{u.reviews}</td><td>{u.flagged ? 'flagged' : ''}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <table aria-label="agents">
        <thead>
          <tr><th>role</th><th>model</th><th>description</th><th>duration</th><th>turns</th><th>in</th><th>out</th><th>cost</th></tr>
        </thead>
        <tbody>
          {run.agentList.map((a, i) => (
            <tr key={i}>
              <td>{a.role}</td>
              <td class="mono">{a.model ?? ''}</td>
              <td>{a.description}</td>
              <td>{formatDuration(a.durationMs)}</td>
              <td>{a.turns}</td>
              <td>{formatTokens(a.tokens.input + a.tokens.cacheRead + a.tokens.cacheWrite)}</td>
              <td>{formatTokens(a.tokens.output)}</td>
              <td>{formatCost(a.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p class="sub">orchestrator {formatCost(run.orchestratorCostUsd)} · total {formatCost(run.costUsd)}</p>
    </section>
  );
}

export function RunDetails({ ticketKey, onBack }: Props) {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api.runs(ticketKey).then(
      (list) => {
        if (!live) return;
        setRuns(list);
        if (list[0]) setSelected(list[0].runId);
      },
      (e: Error) => { if (live) setError(`could not load runs: ${e.message}`); },
    );
    return () => { live = false; };
  }, [ticketKey]);

  useEffect(() => {
    if (!selected) return;
    let live = true;
    setDetail(null);
    setError('');
    api.run(selected).then(
      (d) => { if (live) setDetail(d); },
      (e: Error) => { if (live) setError(`could not load the run: ${e.message}`); },
    );
    return () => { live = false; };
  }, [selected]);

  return (
    <main class="runs-view" aria-label="runs">
      <header class="hd">
        <button type="button" class="b sm g" onClick={onBack}>back</button>
        <h1 class="mono key">{ticketKey.toLowerCase()} runs</h1>
      </header>
      {error && <p role="alert">{error}</p>}
      {runs && runs.length === 0 && <p class="sub">no runs recorded for this ticket</p>}
      {runs && runs.length > 0 && (
        <div class="rl" role="group" aria-label="runs of this ticket">
          {runs.map((r) => (
            <button key={r.runId} type="button" class={r.runId === selected ? 'on' : undefined} aria-pressed={r.runId === selected} onClick={() => setSelected(r.runId)}>
              <span>{r.skill}</span><span>{r.status}</span><span>{started(r.startedAt)}</span><span>{duration(r)}</span><span>{formatCost(r.costUsd)}</span>
            </button>
          ))}
        </div>
      )}
      {detail && detail.runId === selected && <Detail run={detail} />}
    </main>
  );
}
