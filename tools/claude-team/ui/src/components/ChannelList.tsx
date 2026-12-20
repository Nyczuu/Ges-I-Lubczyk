import type { Ref } from 'preact';
import { useState } from 'preact/hooks';
import type { BrainstormSession, FeedbackSession, Recruitment, ScoutingSession, Ticket, TrainingSession } from '../../../src/types.ts';
import type { PersonaStatus, PersonaView } from '../state.ts';

interface Props {
  heading: string;
  /** Show `role · specialty` under each name (the team view) instead of the role alone. */
  showSpecialty?: boolean;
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
  /** Feedback sessions, newest first; empty to hide the group. */
  sessions: FeedbackSession[];
  onSelectSession: (s: FeedbackSession) => void;
  /** Scouting sessions, newest first; empty to hide the group. */
  scouting: ScoutingSession[];
  onSelectScouting: (s: ScoutingSession) => void;
  /** Training sessions, newest first; empty or absent to hide the group. */
  training?: TrainingSession[];
  onSelectTraining?: (s: TrainingSession) => void;
  /** Brainstorm sessions, live first; the group shows while `onNewBrainstorm` is given, so a first one can be started. */
  brainstorms?: BrainstormSession[];
  onSelectBrainstorm?: (s: BrainstormSession) => void;
  /** Starts a brainstorm from the group's form; rejects with the server's reason. */
  onNewBrainstorm?: (topic: string, context: string) => Promise<void>;
  /** Recruitment interviews, newest first; empty to hide the group. */
  recruitments: Recruitment[];
  onSelectRecruitment: (r: Recruitment) => void;
  /** Persona ids whose direct channel holds a card that waits on the developer (the AI Engineer's). */
  waitingPersonas?: ReadonlySet<string>;
  /** The team view's first row, which opens the org chart; undefined in the chats view. */
  orgRow?: { on: boolean; onSelect: () => void };
  filterRef: Ref<HTMLInputElement>;
}

export function ChannelList(props: Props) {
  const { heading, personas, tickets, waiting, status, unread, selected, onSelect, onSelectTicket, sessions, onSelectSession, scouting, onSelectScouting, training = [], onSelectTraining, brainstorms = [], onSelectBrainstorm, onNewBrainstorm, recruitments, onSelectRecruitment, waitingPersonas, orgRow, filterRef } = props;
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState<{ topic: string; context: string; error: string } | null>(null);
  const [starting, setStarting] = useState(false);
  const q = filter.trim().toLowerCase();
  const shown = q ? personas.filter((p) => p.name.toLowerCase().includes(q) || p.role.toLowerCase().includes(q)) : personas;
  const shownTickets = q ? tickets.filter((t) => t.key.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)) : tickets;

  const nameOf = (id: string): string => personas.find((p) => p.id === id)?.name ?? id;
  const shownSessions = q ? sessions.filter((x) => x.key.toLowerCase().includes(q) || nameOf(x.persona).toLowerCase().includes(q)) : sessions;

  const shownScouting = q
    ? scouting.filter((x) => x.key.toLowerCase().includes(q) || x.personas.some((id) => nameOf(id).toLowerCase().includes(q)))
    : scouting;
  const shownTraining = q
    ? training.filter((x) => x.key.toLowerCase().includes(q) || nameOf(x.persona).toLowerCase().includes(q))
    : training;
  const shownBrainstorms = q ? brainstorms.filter((x) => x.key.toLowerCase().includes(q) || x.topic.toLowerCase().includes(q)) : brainstorms;
  const submitBrainstorm = async (): Promise<void> => {
    if (!form || !onNewBrainstorm || starting || form.topic.trim() === '') return;
    setStarting(true);
    try {
      await onNewBrainstorm(form.topic.trim(), form.context.trim());
      setForm(null);
    } catch (e) {
      setForm({ ...form, error: (e as Error).message });
    } finally {
      setStarting(false);
    }
  };
  const shownRecruitments = q
    ? recruitments.filter((r) => r.key.toLowerCase().includes(q) || r.role.toLowerCase().includes(q) || r.candidates.some((c) => c.name.toLowerCase().includes(q)))
    : recruitments;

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
            else if (shownSessions[0]) onSelectSession(shownSessions[0]);
            else if (shownScouting[0]) onSelectScouting(shownScouting[0]);
            else if (shownTraining[0] && onSelectTraining) onSelectTraining(shownTraining[0]);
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
                    <span class={`st${waits ? ' wait' : ' none'}`} aria-hidden="true" />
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
      {shownSessions.length > 0 && (
        <>
          <div class="h">feedback</div>
          <ul class="grp">
            {shownSessions.map((x) => {
              const isUnread = unread[x.id] === true;
              return (
                <li key={x.id}>
                  <button
                    type="button"
                    class={`c${x.id === selected ? ' on' : ''}`}
                    aria-current={x.id === selected ? 'true' : undefined}
                    aria-label={`${x.key}, feedback about ${nameOf(x.persona)}, ${x.status}${isUnread ? ', unread' : ''}`}
                    onClick={() => onSelectSession(x)}
                  >
                    <span class={`st${x.status === 'proposed' ? ' wait' : ' none'}`} aria-hidden="true" />
                    <span class="ttl">{x.key} · {nameOf(x.persona)}</span>
                    <span class="st-word mono">{x.status}</span>
                    {isUnread && <span class="u" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {shownTraining.length > 0 && onSelectTraining && (
        <>
          <div class="h">training</div>
          <ul class="grp">
            {shownTraining.map((x) => {
              const isUnread = unread[x.id] === true;
              return (
                <li key={x.id}>
                  <button
                    type="button"
                    class={`c${x.id === selected ? ' on' : ''}`}
                    aria-current={x.id === selected ? 'true' : undefined}
                    aria-label={`${x.key}, training ${nameOf(x.persona)}, ${x.status}${isUnread ? ', unread' : ''}`}
                    onClick={() => onSelectTraining(x)}
                  >
                    <span class={`st${x.status === 'proposed' ? ' wait' : ' none'}`} aria-hidden="true" />
                    <span class="ttl">{x.key} · {nameOf(x.persona)}</span>
                    <span class="st-word mono">{x.status}</span>
                    {isUnread && <span class="u" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {onNewBrainstorm && onSelectBrainstorm && (
        <>
          <div class="h hrow">
            brainstorms
            <button type="button" class="b sm g" aria-label="new brainstorm" aria-expanded={form !== null} onClick={() => setForm(form ? null : { topic: '', context: '', error: '' })}>
              {form ? 'cancel' : 'new'}
            </button>
          </div>
          {form && (
            <form class="bsnew" aria-label="new brainstorm" onSubmit={(e) => { e.preventDefault(); void submitBrainstorm(); }}>
              <input
                type="text" maxLength={300} placeholder="topic" aria-label="brainstorm topic" value={form.topic}
                onInput={(e) => setForm({ ...form, topic: e.currentTarget.value })}
              />
              <textarea
                maxLength={2000} rows={3} placeholder="context (optional)" aria-label="brainstorm context" value={form.context}
                onInput={(e) => setForm({ ...form, context: e.currentTarget.value })}
              />
              {form.error && <div class="err mono" role="alert">{form.error}</div>}
              <button type="submit" class="b sm p" disabled={starting || form.topic.trim() === ''}>start</button>
            </form>
          )}
          <ul class="grp">
            {shownBrainstorms.map((x) => {
              const isUnread = unread[x.id] === true;
              return (
                <li key={x.id}>
                  <button
                    type="button"
                    class={`c${x.id === selected ? ' on' : ''}`}
                    aria-current={x.id === selected ? 'true' : undefined}
                    aria-label={`${x.key}, brainstorm on ${x.topic}, ${x.phase}${isUnread ? ', unread' : ''}`}
                    onClick={() => onSelectBrainstorm(x)}
                  >
                    <span class={`st${x.phase === 'proposed' || x.phase === 'lineup' ? ' wait' : ' none'}`} aria-hidden="true" />
                    <span class="ttl">{x.key} · {x.topic.length > 40 ? `${x.topic.slice(0, 40)}…` : x.topic}</span>
                    <span class="st-word mono">{x.phase}</span>
                    {isUnread && <span class="u" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {shownScouting.length > 0 && (
        <>
          <div class="h">scouting</div>
          <ul class="grp">
            {shownScouting.map((x) => {
              const isUnread = unread[x.id] === true;
              const names = x.personas.map(nameOf).join(', ');
              return (
                <li key={x.id}>
                  <button
                    type="button"
                    class={`c${x.id === selected ? ' on' : ''}`}
                    aria-current={x.id === selected ? 'true' : undefined}
                    aria-label={`${x.key}, scouting for ${names}, ${x.status}${isUnread ? ', unread' : ''}`}
                    onClick={() => onSelectScouting(x)}
                  >
                    <span class={`st${x.status === 'proposed' ? ' wait' : ' none'}`} aria-hidden="true" />
                    <span class="ttl">{x.key} · {names}</span>
                    <span class="st-word mono">{x.status}</span>
                    {isUnread && <span class="u" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {shownRecruitments.length > 0 && (
        <>
          <div class="h">recruitment</div>
          <ul class="grp">
            {shownRecruitments.map((r) => {
              const isUnread = unread[r.id] === true;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    class={`c${r.id === selected ? ' on' : ''}`}
                    aria-current={r.id === selected ? 'true' : undefined}
                    aria-label={`${r.key}, recruitment for ${r.role}, ${r.status}${isUnread ? ', unread' : ''}`}
                    onClick={() => onSelectRecruitment(r)}
                  >
                    <span class={`st${r.status === 'open' ? ' busy' : ' none'}`} aria-hidden="true" />
                    <span class="ttl">{r.key} · {r.role}</span>
                    <span class="st-word mono">{r.status}</span>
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
        {orgRow && (
          <li>
            <button type="button" class={`c${orgRow.on ? ' on' : ''}`} aria-current={orgRow.on ? 'true' : undefined} onClick={orgRow.onSelect}>
              <span class="st none" aria-hidden="true" />
              org chart
            </button>
          </li>
        )}
        {shown.map((p) => {
          const working = status[p.id]?.status === 'working';
          const isUnread = unread[p.channel] === true;
          const waits = waitingPersonas?.has(p.id) === true;
          return (
            <li key={p.id}>
              <button
                type="button"
                class={`c${p.channel === selected ? ' on' : ''}`}
                aria-current={p.channel === selected ? 'true' : undefined}
                aria-label={`${p.name}, ${p.role}${working ? ', working' : ''}${waits ? ', waiting on you' : ''}${isUnread ? ', unread' : ''}`}
                onClick={() => onSelect(p)}
              >
                <span class={`st${waits ? ' wait' : working ? ' busy' : ''}`} aria-hidden="true" />
                <span class="nm">{p.name}<small class="role">{props.showSpecialty && p.specialty ? `${p.role} · ${p.specialty}` : p.role}</small></span>
                {isUnread && <span class="u" aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
