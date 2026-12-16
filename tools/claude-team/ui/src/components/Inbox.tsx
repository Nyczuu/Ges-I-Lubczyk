import type { Agreement, Message, Ticket } from '../../../src/types.ts';
import { isCapCard, time, type PersonaView } from '../state.ts';
import { AgreementCard, type Decision } from './AgreementCard.tsx';
import { Icon } from './icons.tsx';

interface Props {
  pending: Agreement[];
  questions: Message[];
  tickets: Record<string, Ticket>;
  personas: PersonaView[];
  onDecide: (id: string, decision: Decision) => void;
  onOpenQuestion: (q: Message) => void;
}

/** Needs you: pending agreements, then open questions grouped by ticket. */
export function Inbox({ pending, questions, tickets, personas, onDecide, onOpenQuestion }: Props) {
  const nameOf = (id: string): string => personas.find((p) => p.id === id)?.name ?? id;
  const groups = new Map<string, Message[]>();
  for (const q of questions) groups.set(q.channel, [...(groups.get(q.channel) ?? []), q]);
  const empty = pending.length === 0 && questions.length === 0;

  return (
    <main class="chat inbox" aria-label="inbox">
      <header class="hd"><h1>inbox</h1><span class="sub">waiting on you</span></header>
      <div class="feed">
        {empty && <p class="empty">nothing waits on you.</p>}
        {pending.length > 0 && (
          <section aria-label="agreements">
            <h2 class="h">agreements</h2>
            <ol class="col" aria-live="polite">
              {pending.map((a) => (
                <li key={a.id}>
                  <AgreementCard agreement={a} fallbackRule={a.rule} source={`${nameOf(a.persona)} · ${a.channel}`} onDecide={onDecide} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {[...groups].map(([channel, list]) => {
          const t = tickets[channel];
          return (
            <section key={channel} aria-label={`questions in ${t?.key ?? channel}`}>
              <h2 class="h">
                <span class="mono">{(t?.key ?? channel).toLowerCase()}</span> {t?.title}
              </h2>
              <ol class="col" aria-live="polite">
                {list.map((q) => (
                  <li key={q.id}>
                    <button type="button" class="card q" onClick={() => onOpenQuestion(q)}>
                      <span class="meta">
                        <span class="who">{isCapCard(q) ? 'turn cap' : nameOf(q.author)}</span>
                        <span class="type y"><Icon name="ask" />question</span>
                        {q.blocking && <span class="mono">blocking</span>}
                        <time class="mono" dateTime={q.at}>{time(q.at)}</time>
                      </span>
                      <span class="rule">{q.text}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
      </div>
    </main>
  );
}
