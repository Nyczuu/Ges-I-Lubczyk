import type { Ticket } from '../../../src/types.ts';
import type { FeedMode } from '../state.ts';

interface Props {
  ticket: Ticket;
  mode: FeedMode;
  onToggle: () => void;
}

export function TicketHeader({ ticket, mode, onToggle }: Props) {
  return (
    <header class="hd">
      <h1 class="mono key">{ticket.key.toLowerCase()}</h1>
      <span class="title">{ticket.title}</span>
      <span class="mono end">{ticket.status} · turns {ticket.turnsUsed}/{ticket.turnCap}</span>
      <div class="toggle" role="group" aria-label="feed mode (t)">
        {(['timeline', 'transcript'] as const).map((m) => (
          <button
            key={m}
            type="button"
            class={m === mode ? 'on' : undefined}
            aria-pressed={m === mode}
            onClick={() => { if (m !== mode) onToggle(); }}
          >
            {m}
          </button>
        ))}
        <kbd aria-hidden="true">t</kbd>
      </div>
    </header>
  );
}
