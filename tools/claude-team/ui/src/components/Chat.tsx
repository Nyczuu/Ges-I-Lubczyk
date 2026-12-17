import { useEffect, useRef, useState } from 'preact/hooks';
import type { Agreement, Approval, Message, OfferGroup, Ticket } from '../../../src/types.ts';
import { mirrorTicket, time, visibleMessages, type FeedMode, type PersonaView } from '../state.ts';
import { AgreementCard, type Decision } from './AgreementCard.tsx';
import { ApprovalCard, type ApprovalDecision } from './ApprovalCard.tsx';
import { Composer } from './Composer.tsx';
import { OfferGroupCard } from './OfferGroupCard.tsx';
import { TeamMessage, type CapAction, type OverlapAction } from './TeamMessage.tsx';
import { TicketHeader } from './TicketHeader.tsx';

interface Props {
  /** The persona of a direct channel, or undefined in a ticket channel. */
  persona?: PersonaView;
  /** The ticket of a ticket channel, or undefined in a direct channel. */
  ticket?: Ticket;
  personas: PersonaView[];
  tickets: Record<string, Ticket>;
  messages: Message[];
  /** Ticket channels only; direct channels always show everything. */
  mode: FeedMode;
  onToggleFeed: () => void;
  working: boolean;
  activity: string | undefined;
  agreements: Record<string, Agreement>;
  approvals: Record<string, Approval>;
  offers: Record<string, OfferGroup>;
  loaded: boolean;
  /** Ids of the open questions to the developer. */
  openQuestions: ReadonlySet<string>;
  /** A message to scroll to once, e.g. a question opened from the inbox. */
  focusId: string;
  onDecide: (id: string, decision: Decision) => void;
  onSend: (text: string, replyTo?: string) => Promise<void>;
  onDecideApproval: (id: string, decision: ApprovalDecision) => void;
  onHire: (groupId: string, draftId: string) => void | Promise<void>;
  onDiscardOffer: (groupId: string) => void | Promise<void>;
  onCap: (action: CapAction) => void;
  onGate: () => void;
  onOverlap: (action: OverlapAction) => void;
  onOpenTicket: (id: string) => void;
  /** Observer runs of the open ticket, and how to open their details. */
  runs: number;
  onRuns: () => void;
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

interface ItemProps {
  m: Message;
  personas: PersonaView[];
  tickets: Record<string, Ticket>;
  agreements: Record<string, Agreement>;
  approvals: Record<string, Approval>;
  offers: Record<string, OfferGroup>;
  loaded: boolean;
  onDecide: Props['onDecide'];
  onDecideApproval: Props['onDecideApproval'];
  onHire: Props['onHire'];
  onDiscardOffer: Props['onDiscardOffer'];
  onEdit: () => void;
  onOpenTicket: Props['onOpenTicket'];
}

function Item({ m, personas, tickets, agreements, approvals, offers, loaded, onDecide, onDecideApproval, onHire, onDiscardOffer, onEdit, onOpenTicket }: ItemProps) {
  if (m.kind === 'status' || m.kind === 'activity') {
    const mirror = mirrorTicket(m, tickets);
    const who = m.kind === 'activity' ? personas.find((p) => p.id === m.author)?.name ?? m.author : '';
    const line = <><time dateTime={m.at}>{time(m.at)}</time> {who && <>{who} · </>}{m.text}</>;
    return (
      <li class={`m status mono${m.kind === 'activity' ? ' act' : ''}`} data-id={m.id}>
        {mirror
          ? <button type="button" class="link" aria-label={`open ${mirror.key}: ${m.text}`} onClick={() => onOpenTicket(mirror.id)}>{line}</button>
          : line}
      </li>
    );
  }
  const cls = m.author === 'you' ? 'm me' : m.kind === 'system' ? 'm sys' : 'm';
  return (
    <li class={cls} data-id={m.id}>
      <Author m={m} personas={personas} />
      {m.kind === 'agreement' ? (
        <AgreementCard agreement={m.agreementId ? agreements[m.agreementId] : undefined} fallbackRule={m.text} onDecide={onDecide} />
      ) : m.kind === 'approval' ? (
        <ApprovalCard approval={m.approvalId ? approvals[m.approvalId] : undefined} fallbackText={m.text} onDecide={onDecideApproval} />
      ) : m.kind === 'offer' ? (
        <OfferGroupCard group={m.offerGroup ? offers[m.offerGroup] : undefined} loaded={loaded} onHire={onHire} onDiscard={onDiscardOffer} onEdit={onEdit} />
      ) : (
        <div class="body">{m.text}</div>
      )}
    </li>
  );
}

export function Chat(props: Props) {
  const { persona, ticket, personas, tickets, messages, mode, working, activity, openQuestions, focusId } = props;
  const feed = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const channel = ticket?.id ?? persona?.channel ?? '';
  const shown = ticket ? visibleMessages(messages, mode) : messages;
  const nameOf = (id: string): string => personas.find((p) => p.id === id)?.name ?? id;

  useEffect(() => {
    const el = feed.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length, activity, channel]);

  // Runs after the scroll-to-bottom above, so the focused message wins on open.
  useEffect(() => {
    if (!focusId) return;
    const el = feed.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(focusId)}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.focus({ preventScroll: true });
    }
  }, [focusId, channel]);

  // The group's card sits in HR's channel, so its composer is the one on screen.
  const focusComposer = (): void => root.current?.querySelector<HTMLTextAreaElement>('.cmp textarea')?.focus();

  const send = async (text: string): Promise<void> => {
    await props.onSend(text, replyTo?.id);
    setReplyTo(null);
  };

  const pm = ticket ? nameOf(ticket.members[0] ?? '') : '';
  const label = ticket ? `ticket ${ticket.key}` : `chat with ${persona?.name ?? ''}`;

  return (
    <main class="chat" aria-label={label} ref={root}>
      {ticket ? (
        <TicketHeader ticket={ticket} tickets={tickets} mode={mode} onToggle={props.onToggleFeed} onCap={props.onCap} runs={props.runs} onRuns={props.onRuns} />
      ) : (
        <header class="hd">
          <h1>{persona?.name}</h1>
          <span class="sub">{persona?.role}</span>
          <span class="mono end">{working ? 'working' : 'idle'}</span>
        </header>
      )}
      <div class="feed" ref={feed}>
        <ol class="col" aria-live="polite" aria-relevant="additions">
          {shown.map((m) => m.kind === 'team' ? (
            <TeamMessage
              key={m.id}
              m={m}
              personas={personas}
              open={openQuestions.has(m.id)}
              focused={m.id === focusId}
              onAnswer={(q, option) => void props.onSend(option, q.id).then(() => setReplyTo(null), () => {})}
              onReply={setReplyTo}
              onCap={props.onCap}
              onGate={props.onGate}
              onOverlap={props.onOverlap}
            />
          ) : (
            <Item key={m.id} m={m} personas={personas} tickets={tickets} agreements={props.agreements} approvals={props.approvals} offers={props.offers} loaded={props.loaded} onDecide={props.onDecide} onDecideApproval={props.onDecideApproval} onHire={props.onHire} onDiscardOffer={props.onDiscardOffer} onEdit={focusComposer} onOpenTicket={props.onOpenTicket} />
          ))}
        </ol>
        {shown.length === 0 && (
          <p class="empty">{ticket ? 'no messages yet.' : `no messages yet. say hello to ${persona?.name ?? ''}.`}</p>
        )}
      </div>
      {working && <div class="activity mono" aria-live="polite">{activity ?? 'working…'}</div>}
      <Composer
        key={channel}
        placeholder={ticket ? `message ${ticket.key.toLowerCase()}` : `message ${persona?.name ?? ''}`}
        hint={ticket ? `to ${pm} · @name to address someone` : undefined}
        replyingTo={replyTo ? nameOf(replyTo.author) : undefined}
        onCancelReply={() => setReplyTo(null)}
        onSend={send}
      />
    </main>
  );
}
