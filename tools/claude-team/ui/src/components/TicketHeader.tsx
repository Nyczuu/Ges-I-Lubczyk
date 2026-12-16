import { useState } from 'preact/hooks';
import type { Ticket } from '../../../src/types.ts';
import type { FeedMode } from '../state.ts';
import type { CapAction } from './TeamMessage.tsx';

interface Props {
  ticket: Ticket;
  mode: FeedMode;
  onToggle: () => void;
  /** Calls the cap API: `stop` on a running ticket, `continue` on a stopped one. */
  onCap: (action: CapAction) => void;
}

/** Stop needs a second click: the first turns the label into `stop ticket`; leaving the button disarms it. */
function StopButton({ onStop }: { onStop: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      class={armed ? 'on' : undefined}
      onClick={() => { if (armed) { setArmed(false); onStop(); } else setArmed(true); }}
      onBlur={() => setArmed(false)}
    >
      {armed ? 'stop ticket' : 'stop'}
    </button>
  );
}

export function TicketHeader({ ticket, mode, onToggle, onCap }: Props) {
  return (
    <header class="hd">
      <h1 class="mono key">{ticket.key.toLowerCase()}</h1>
      <span class="title">{ticket.title}</span>
      <span class="mono end">{ticket.status} · turns {ticket.turnsUsed}/{ticket.turnCap}</span>
      <div class="toggle" role="group" aria-label="ticket">
        {ticket.status === 'stopped'
          ? <button type="button" onClick={() => onCap('continue')}>continue</button>
          : <StopButton key={ticket.id} onStop={() => onCap('stop')} />}
      </div>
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
