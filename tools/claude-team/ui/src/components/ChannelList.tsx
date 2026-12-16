import type { Ref } from 'preact';
import { useState } from 'preact/hooks';
import type { Ticket } from '../../../src/types.ts';
import type { PersonaStatus, PersonaView } from '../state.ts';

interface Props {
  heading: string;
  personas: PersonaView[];
  /** Ticket channels, listed above the people; empty to hide the group. */
  tickets: Ticket[];
  /** Ticket ids that wait on the developer, as `waitsOnYou` in state.ts decides. */
  waiting: ReadonlySet<string>;
  status: Record<string, PersonaStatus>;
  unread: Record<string, boolean>;
  /** Channel of the highlighted row: `dm-<persona>` or a ticket id. */
  selected: string;
  onSelect: (p: PersonaView) => void;
  onSelectTicket: (t: Ticket) => void;
  filterRef: Ref<HTMLInputElement>;
}

export function ChannelList(props: Props) {
  const { heading, personas, tickets, waiting, status, unread, selected, onSelect, onSelectTicket, filterRef } = props;
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const shown = q ? personas.filter((p) => p.name.toLowerCase().includes(q) || p.role.toLowerCase().includes(q)) : personas;
  const shownTickets = q ? tickets.filter((t) => t.key.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)) : tickets;

  return (
    <nav class="list" aria-label="channels">
      <input
        ref={filterRef}
        class="filter"
        type="search"
        placeholder="filter"
        aria-label="filter channels (ctrl+k)"
        value={filter}
        onInput={(e) => setFilter(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (shownTickets[0]) onSelectTicket(shownTickets[0]);
            else if (shown[0]) onSelect(shown[0]);
          }
          if (e.key === 'Escape') { setFilter(''); e.currentTarget.blur(); }
        }}
      />
      {shownTickets.length > 0 && (
        <>
          <div class="h">tickets</div>
          <ul class="grp">
            {shownTickets.map((t) => {
              const waits = waiting.has(t.id);
              const isUnread = unread[t.id] === true;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    class={`c${t.id === selected ? ' on' : ''}`}
                    aria-current={t.id === selected ? 'true' : undefined}
                    aria-label={`${t.key}, ${t.title}${waits ? ', waiting on you' : ''}${isUnread ? ', unread' : ''}`}
                    onClick={() => onSelectTicket(t)}
                  >
                    <span class={`st${waits ? ' busy' : ' none'}`} aria-hidden="true" />
                    <span class="mono key">{t.key.toLowerCase()}</span>
                    <span class="ttl">{t.title}</span>
                    {isUnread && <span class="u" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div class="h">{heading}</div>
      <ul>
        {shown.map((p) => {
          const working = status[p.id]?.status === 'working';
          const isUnread = unread[p.channel] === true;
          return (
            <li key={p.id}>
              <button
                type="button"
                class={`c${p.channel === selected ? ' on' : ''}`}
                aria-current={p.channel === selected ? 'true' : undefined}
                aria-label={`${p.name}, ${p.role}${working ? ', working' : ''}${isUnread ? ', unread' : ''}`}
                onClick={() => onSelect(p)}
              >
                <span class={`st${working ? ' busy' : ''}`} aria-hidden="true" />
                {p.name}
                {isUnread && <span class="u" aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
