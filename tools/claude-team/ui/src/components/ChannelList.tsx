import type { Ref } from 'preact';
import { useState } from 'preact/hooks';
import type { PersonaStatus, PersonaView } from '../state.ts';

interface Props {
  heading: string;
  personas: PersonaView[];
  status: Record<string, PersonaStatus>;
  unread: Record<string, boolean>;
  /** Id of the highlighted persona. */
  selected: string;
  onSelect: (p: PersonaView) => void;
  filterRef: Ref<HTMLInputElement>;
}

export function ChannelList({ heading, personas, status, unread, selected, onSelect, filterRef }: Props) {
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const shown = q ? personas.filter((p) => p.name.toLowerCase().includes(q) || p.role.toLowerCase().includes(q)) : personas;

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
          if (e.key === 'Enter' && shown[0]) onSelect(shown[0]);
          if (e.key === 'Escape') { setFilter(''); e.currentTarget.blur(); }
        }}
      />
      <div class="h">{heading}</div>
      <ul>
        {shown.map((p) => {
          const working = status[p.id]?.status === 'working';
          const isUnread = unread[p.channel] === true;
          return (
            <li key={p.id}>
              <button
                type="button"
                class={`c${p.id === selected ? ' on' : ''}`}
                aria-current={p.id === selected ? 'true' : undefined}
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
