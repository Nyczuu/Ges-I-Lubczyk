import { useEffect, useRef } from 'preact/hooks';
import type { Agreement, Message } from '../../../src/types.ts';
import type { PersonaStatus, PersonaView } from '../state.ts';
import { AgreementCard, type Decision } from './AgreementCard.tsx';
import { Composer } from './Composer.tsx';

interface Props {
  persona: PersonaView;
  personas: PersonaView[];
  messages: Message[];
  status: PersonaStatus | undefined;
  activity: string | undefined;
  agreements: Record<string, Agreement>;
  onDecide: (id: string, decision: Decision) => void;
  onSend: (text: string) => Promise<void>;
}

export function time(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

function Author({ m, personas }: { m: Message; personas: PersonaView[] }) {
  const p = personas.find((x) => x.id === m.author);
  return (
    <div class="meta">
      <span class="who">{p ? p.name : m.author}</span>
      {p && <span class="role">{p.role}</span>}
      <time class="mono" dateTime={m.at}>{time(m.at)}</time>
    </div>
  );
}

function Item({ m, personas, agreements, onDecide }: { m: Message; personas: PersonaView[]; agreements: Record<string, Agreement>; onDecide: Props['onDecide'] }) {
  if (m.kind === 'status') {
    return (
      <li class="m status mono">
        <time dateTime={m.at}>{time(m.at)}</time> {m.text}
      </li>
    );
  }
  const cls = m.author === 'you' ? 'm me' : m.kind === 'system' ? 'm sys' : 'm';
  return (
    <li class={cls}>
      <Author m={m} personas={personas} />
      {m.kind === 'agreement' ? (
        <AgreementCard agreement={m.agreementId ? agreements[m.agreementId] : undefined} fallbackRule={m.text} onDecide={onDecide} />
      ) : (
        <div class="body">{m.text}</div>
      )}
    </li>
  );
}

export function Chat({ persona, personas, messages, status, activity, agreements, onDecide, onSend }: Props) {
  const feed = useRef<HTMLDivElement>(null);
  const working = status?.status === 'working' && status.channel === persona.channel;

  useEffect(() => {
    const el = feed.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, activity, persona.channel]);

  return (
    <main class="chat" aria-label={`chat with ${persona.name}`}>
      <header class="hd">
        <h1>{persona.name}</h1>
        <span class="sub">{persona.role}</span>
        <span class="mono end">{working ? 'working' : 'idle'}</span>
      </header>
      <div class="feed" ref={feed}>
        <ol class="col" aria-live="polite" aria-relevant="additions">
          {messages.map((m) => (
            <Item key={m.id} m={m} personas={personas} agreements={agreements} onDecide={onDecide} />
          ))}
        </ol>
        {messages.length === 0 && <p class="empty">no messages yet. say hello to {persona.name}.</p>}
      </div>
      {working && <div class="activity mono" aria-live="polite">{activity ?? 'working…'}</div>}
      <Composer key={persona.channel} placeholder={`message ${persona.name}`} onSend={onSend} />
    </main>
  );
}
