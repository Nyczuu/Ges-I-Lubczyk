import { useState } from 'preact/hooks';
import type { Ticket } from '../../../src/types.ts';
import type { FeedMode } from '../state.ts';
import type { CapAction } from './TeamMessage.tsx';

interface Props {
  ticket: Ticket;
  /** A persona is working in this ticket's channel. */
  working: boolean;
  /** Every ticket, to name the one this ticket is held by. */
  tickets: Record<string, Ticket>;
  mode: FeedMode;
  onToggle: () => void;
  /** Calls the cap API: `stop` on a running ticket, `continue` on a stopped one. */
  onCap: (action: CapAction) => void;
  /** How many observer runs the ticket has; the `runs` button shows only when above zero. */
  runs: number;
  onRuns: () => void;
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

/** A PR url becomes a link only when it is https; anything else persona-written is shown as plain text. */
function PrLink({ url }: { url: string }) {
  if (!url.startsWith('https://')) return <span class="mono">{url}</span>;
  return <a class="mono" href={url} rel="noreferrer" target="_blank">{url}</a>;
}

export function TicketHeader({ ticket, tickets, working, mode, onToggle, onCap, runs, onRuns }: Props) {
  return (
    <header class="hd">
      <h1 class="mono key">{ticket.key.toLowerCase()}</h1>
      <span class="title">{ticket.title}</span>
      {ticket.branch && <span class="mono">{ticket.branch}</span>}
      {ticket.gate === 'approved' ? <span class="mono">gate approved</span> : ticket.status === 'ready-for-gate' && <span class="mono">gate waiting</span>}
      {ticket.heldBy && <span class="mono">held by {tickets[ticket.heldBy]?.key ?? ticket.heldBy}</span>}
      {ticket.pr && <PrLink url={ticket.pr} />}
      <span class="mono end live">{working && <span class="st busy" aria-hidden="true" />}{working ? 'working · ' : ''}{ticket.status} · turns {ticket.turnsUsed}/{ticket.turnCap}</span>
      {runs > 0 && <button type="button" class="b sm g" onClick={onRuns}>runs {runs}</button>}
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
