import { useEffect, useState } from 'preact/hooks';
import { STAGES } from '../../../src/team/stage.ts';
import { api } from '../api.ts';
import { boardCards, boardPeople, type BoardCard, type BoardFilter, type UiState } from '../state.ts';

interface Props {
  state: UiState;
  onOpenTicket: (id: string) => void;
  /** Opens the run details of a ticket (by id). */
  onOpenRuns: (id: string) => void;
}

function Card({ card, names, runs, onOpen, onRuns }: { card: BoardCard; names: Record<string, string>; runs: number; onOpen: () => void; onRuns: () => void }) {
  const flags = [...(card.asks > 0 ? [`${card.asks} ${card.asks === 1 ? 'ask' : 'asks'}`] : []), ...(card.gate ? ['gate'] : []), ...card.flags];
  return (
    <div class={`bcw${card.waits ? ' waits' : ''}`}>
    <button type="button" class={`bc${card.waits ? ' waits' : ''}`} onClick={onOpen}>
      <span class="mono">{card.ticket.key}</span>
      <span class="ttl">{card.ticket.title}</span>
      {card.workers.length > 0 && <span class="sub who">{card.workers.map((id) => names[id] ?? id).join(', ')}</span>}
      <span
        class="bar"
        role="progressbar"
        aria-label={`${card.ticket.key} progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(card.progress * 100)}
      >
        <span style={{ width: `${card.progress * 100}%` }} />
      </span>
      {flags.length > 0 && (
        <span class="flags">{flags.map((f) => <span key={f} class="flag">{f}</span>)}</span>
      )}
    </button>
    {runs > 0 && <button type="button" class="b sm g runs" onClick={onRuns}>{runs} runs</button>}
    </div>
  );
}

export function Board({ state, onOpenTicket, onOpenRuns }: Props) {
  const [filter, setFilter] = useState<BoardFilter>({ kind: 'all' });
  /** Run counts by ticket id, fetched once when the board opens; a failed fetch leaves the ticket out. */
  const [runCounts, setRunCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    let live = true;
    for (const t of Object.values(state.tickets)) {
      api.runs(t.key).then(
        (list) => { if (live) setRunCounts((c) => ({ ...c, [t.id]: list.length })); },
        () => {},
      );
    }
    return () => { live = false; };
  }, []);
  const people = boardPeople(state);
  // A chip that disappeared (its persona left every ticket) takes the filter back to all.
  useEffect(() => {
    if (filter.kind === 'person' && !people.some((p) => p.id === filter.id)) setFilter({ kind: 'all' });
  }, [filter, people.map((p) => p.id).join(',')]);
  const cols = boardCards(state, filter);
  const names = Object.fromEntries(state.personas.map((p) => [p.id, p.name]));
  const filters: { f: BoardFilter; label: string; key: string }[] = [
    { f: { kind: 'all' }, label: 'all', key: 'all' },
    { f: { kind: 'waits' }, label: 'waits on me', key: 'waits' },
    ...people.map((p) => ({ f: { kind: 'person', id: p.id } as BoardFilter, label: p.name.toLowerCase(), key: p.id })),
  ];
  return (
    <main class="board" aria-label="board">
      <div class="bf" role="group" aria-label="filter">
        {filters.map(({ f, label, key }) => {
          const on = f.kind === filter.kind && (f.kind !== 'person' || (filter.kind === 'person' && f.id === filter.id));
          return <button key={key} type="button" class={`b sm${on ? ' p' : ' g'}`} aria-pressed={on} onClick={() => setFilter(f)}>{label}</button>;
        })}
      </div>
      <div class="cols">
        {STAGES.map((stage) => (
          <section key={stage} class="bcol" aria-label={stage}>
            <h2 class="h">{stage} <span class="mono">{cols[stage].length}</span></h2>
            <div class="stack">
              {cols[stage].map((c) => (
                <Card key={c.ticket.id} card={c} names={names} runs={runCounts[c.ticket.id] ?? 0} onOpen={() => onOpenTicket(c.ticket.id)} onRuns={() => onOpenRuns(c.ticket.id)} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
