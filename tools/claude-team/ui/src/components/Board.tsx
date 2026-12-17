import { useState } from 'preact/hooks';
import { STAGES } from '../../../src/team/stage.ts';
import { boardCards, type BoardCard, type BoardFilter, type UiState } from '../state.ts';

interface Props {
  state: UiState;
  onOpenTicket: (id: string) => void;
}

function Card({ card, names, onOpen }: { card: BoardCard; names: Record<string, string>; onOpen: () => void }) {
  const waits = card.asks > 0 || card.gate;
  const flags = [...(card.asks > 0 ? [`${card.asks} ask`] : []), ...(card.gate ? ['gate'] : []), ...card.flags];
  return (
    <button type="button" class={`bc${waits ? ' waits' : ''}`} onClick={onOpen}>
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
  );
}

export function Board({ state, onOpenTicket }: Props) {
  const [filter, setFilter] = useState<BoardFilter>({ kind: 'all' });
  const cols = boardCards(state, filter);
  const names = Object.fromEntries(state.personas.map((p) => [p.id, p.name]));
  const same = (f: BoardFilter): boolean => f.kind === filter.kind && (f.kind !== 'person' || (filter.kind === 'person' && f.id === filter.id));
  const Filter = ({ f, label }: { f: BoardFilter; label: string }) => (
    <button type="button" class={`b sm${same(f) ? ' p' : ' g'}`} aria-pressed={same(f)} onClick={() => setFilter(f)}>{label}</button>
  );
  return (
    <main class="board" aria-label="board">
      <div class="bf" role="group" aria-label="filter">
        <Filter f={{ kind: 'all' }} label="all" />
        <Filter f={{ kind: 'waits' }} label="waits on me" />
        {state.personas.map((p) => <Filter key={p.id} f={{ kind: 'person', id: p.id }} label={p.name.toLowerCase()} />)}
      </div>
      <div class="cols">
        {STAGES.map((stage) => (
          <section key={stage} class="bcol" aria-label={stage}>
            <h2 class="h">{stage} <span class="mono">{cols[stage].length}</span></h2>
            <div class="stack">
              {cols[stage].map((c) => (
                <Card key={c.ticket.id} card={c} names={names} onOpen={() => onOpenTicket(c.ticket.id)} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
