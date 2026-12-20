import { useEffect, useRef, useState } from 'preact/hooks';
import type { AieCard as AieCardData, Agreement, Approval, BrainstormCard as BrainstormCardData, BrainstormSession, ChangeProposal, FeedbackSession, GapCard as GapCardData, GapRecord, Message, OfferGroup, Recruitment, ScoutingSession, SuggestionCard as Card, Ticket, TrainingCard as TrainingCardData, TrainingSession } from '../../../src/types.ts';
import { cardOutcome, mirrorTicket, proposalOutcome, recruitmentFor, time, visibleMessages, type FeedMode, type PersonaView } from '../state.ts';
import { AgreementCard, type Decision } from './AgreementCard.tsx';
import { ApprovalCard, type ApprovalDecision } from './ApprovalCard.tsx';
import { ChangeCard, type ProposalAction } from './ChangeCard.tsx';
import { Composer } from './Composer.tsx';
import { OfferGroupCard } from './OfferGroupCard.tsx';
import { AieCard, type AieAction } from './AieCard.tsx';
import { GapCard, type GapAction } from './GapCard.tsx';
import { SuggestionCard, type ItemAction } from './SuggestionCard.tsx';
import { TrainingCard, type TrainingAction } from './TrainingCard.tsx';
import { BrainstormCard, type BrainstormDecide } from './BrainstormCard.tsx';
import { TeamMessage, type CapAction, type OverlapAction } from './TeamMessage.tsx';
import { Mentions } from './Mentions.tsx';
import { TicketHeader } from './TicketHeader.tsx';

interface Props {
  /** The persona of a direct channel, or undefined in a ticket channel. */
  persona?: PersonaView;
  /** The ticket of a ticket channel, or undefined in a direct channel. */
  ticket?: Ticket;
  /** The session of a feedback channel (`fb-NNN`). */
  session?: FeedbackSession;
  /** The session of a scouting channel (`sc-NNN`). */
  scoutingSession?: ScoutingSession;
  /** The session of a training channel (`tr-NNN`). */
  trainingSession?: TrainingSession;
  /** The session of a brainstorm channel (`bs-NNN`). */
  brainstormSession?: BrainstormSession;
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
  interviews: Record<string, Recruitment>;
  proposals: Record<string, ChangeProposal>;
  feedback: Record<string, FeedbackSession>;
  cards: Record<string, Card>;
  aieCards: Record<string, AieCardData>;
  gapCards: Record<string, GapCardData>;
  gaps: Record<string, GapRecord>;
  scouting: Record<string, ScoutingSession>;
  trainingCards?: Record<string, TrainingCardData>;
  training?: Record<string, TrainingSession>;
  onDecideTraining?: (cardId: string, action: TrainingAction) => void | Promise<void>;
  brainstormCards?: Record<string, BrainstormCardData>;
  brainstorms?: Record<string, BrainstormSession>;
  onDecideBrainstorm?: BrainstormDecide;
  onCloseBrainstorm?: (id: string) => void | Promise<void>;
  /** Starts a brainstorm on an open question of this ticket. */
  onBrainstormQuestion?: (m: Message) => void | Promise<void>;
  onOpenChannel?: (id: string) => void;
  loaded: boolean;
  /** Ids of the open questions to the developer. */
  openQuestions: ReadonlySet<string>;
  /** A message to scroll to once, e.g. a question opened from the inbox. */
  focusId: string;
  onDecide: (id: string, decision: Decision) => void;
  onSend: (text: string, replyTo?: string) => Promise<void>;
  onDecideApproval: (id: string, decision: ApprovalDecision) => void;
  onInterview: (groupId: string) => void | Promise<void>;
  onDiscardOffer: (groupId: string) => void | Promise<void>;
  onDecideProposal: (id: string, action: ProposalAction) => void | Promise<void>;
  onDecideItem: (cardId: string, itemId: string, action: ItemAction) => void | Promise<void>;
  onDecideAie: (cardId: string, itemId: string, action: AieAction) => void | Promise<void>;
  onDecideGap: (cardId: string, action: GapAction) => void | Promise<void>;
  onCap: (action: CapAction) => void;
  onGate: () => void;
  onOverlap: (action: OverlapAction) => void;
  onOpenTicket: (id: string) => void;
  /** Opens a persona's direct chat, from an `@id` in a persona's message. */
  onOpenPersona: (id: string) => void;
  /** Observer runs of the open ticket, and how to open their details. */
  runs: number;
  onRuns: () => void;
}

function FeedbackCard({ m, personas, proposals, feedback, loaded, onDecide, onEdit }: {
  m: Message; personas: PersonaView[]; proposals: Record<string, ChangeProposal>; feedback: Record<string, FeedbackSession>;
  loaded: boolean; onDecide: Props['onDecideProposal']; onEdit: () => void;
}) {
  const proposal = m.proposalId ? proposals[m.proposalId] : undefined;
  const sessionId = proposal?.session ?? m.channel;
  const subject = personas.find((p) => p.id === feedback[sessionId]?.persona);
  const outcome = proposalOutcome({ feedback }, sessionId);
  return <ChangeCard proposal={proposal} loaded={loaded} subject={subject} outcome={outcome} onDecide={onDecide} onEdit={onEdit} />;
}

function ScoutingCard({ m, personas, cards, scouting, loaded, onDecide }: {
  m: Message; personas: PersonaView[]; cards: Record<string, Card>; scouting: Record<string, ScoutingSession>; loaded: boolean; onDecide: Props['onDecideItem'];
}) {
  const card = m.cardId ? cards[m.cardId] : undefined;
  const subject = card?.persona ?? '';
  const name = personas.find((p) => p.id === subject)?.name ?? subject;
  return <SuggestionCard card={card} loaded={loaded} subject={name} outcome={cardOutcome({ scouting }, card?.session ?? m.channel)} onDecide={onDecide} />;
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
  proposals: Record<string, ChangeProposal>;
  feedback: Record<string, FeedbackSession>;
  cards: Record<string, Card>;
  aieCards: Record<string, AieCardData>;
  gapCards: Record<string, GapCardData>;
  gaps: Record<string, GapRecord>;
  scouting: Record<string, ScoutingSession>;
  trainingCards: Record<string, TrainingCardData>;
  onDecideTraining: NonNullable<Props['onDecideTraining']>;
  brainstormCards: Record<string, BrainstormCardData>;
  brainstorms: Record<string, BrainstormSession>;
  onDecideBrainstorm: BrainstormDecide;
  loaded: boolean;
  onDecideAie: Props['onDecideAie'];
  onDecideGap: Props['onDecideGap'];
  onDecideItem: Props['onDecideItem'];
  onDecide: Props['onDecide'];
  onDecideApproval: Props['onDecideApproval'];
  onInterview: Props['onInterview'];
  interviews: Props['interviews'];
  onDiscardOffer: Props['onDiscardOffer'];
  onDecideProposal: Props['onDecideProposal'];
  onEdit: () => void;
  onOpenTicket: Props['onOpenTicket'];
  onOpenPersona: Props['onOpenPersona'];
}

function Item({ m, personas, tickets, agreements, approvals, offers, interviews, proposals, feedback, cards, aieCards, gapCards, gaps, scouting, trainingCards, onDecideTraining, brainstormCards, brainstorms, onDecideBrainstorm, loaded, onDecide, onDecideApproval, onInterview, onDiscardOffer, onDecideProposal, onDecideItem, onDecideAie, onDecideGap, onEdit, onOpenTicket, onOpenPersona }: ItemProps) {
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
        <OfferGroupCard group={m.offerGroup ? offers[m.offerGroup] : undefined} loaded={loaded} interview={m.offerGroup ? recruitmentFor({ interviews }, m.offerGroup) : undefined} onInterview={onInterview} onDiscard={onDiscardOffer} onEdit={onEdit} />
      ) : m.kind === 'feedback' ? (
        <FeedbackCard m={m} personas={personas} proposals={proposals} feedback={feedback} loaded={loaded} onDecide={onDecideProposal} onEdit={onEdit} />
      ) : m.kind === 'scouting' ? (
        <ScoutingCard m={m} personas={personas} cards={cards} scouting={scouting} loaded={loaded} onDecide={onDecideItem} />
      ) : m.kind === 'training' ? (
        <TrainingCard
          card={m.trainingCardId ? trainingCards[m.trainingCardId] : undefined}
          loaded={loaded}
          subject={personas.find((p) => p.id === trainingCards[m.trainingCardId ?? '']?.persona)?.name ?? ''}
          nameOf={(id) => personas.find((p) => p.id === id)?.name ?? id}
          onDecide={onDecideTraining}
        />
      ) : m.kind === 'brainstorm' ? (
        <BrainstormCard
          card={m.brainstormCardId ? brainstormCards[m.brainstormCardId] : undefined}
          loaded={loaded}
          session={(() => { const id = brainstormCards[m.brainstormCardId ?? '']?.session; return id ? brainstorms[id] : undefined; })()}
          people={personas}
          onDecide={onDecideBrainstorm}
        />
      ) : m.kind === 'aie' ? (
        <AieCard card={m.aieCardId ? aieCards[m.aieCardId] : undefined} loaded={loaded} personas={personas} agreements={agreements} onDecide={onDecideAie} />
      ) : m.kind === 'gap' ? (
        <GapCard card={m.gapCardId ? gapCards[m.gapCardId] : undefined} loaded={loaded} gap={m.gapCardId && gapCards[m.gapCardId] ? gaps[gapCards[m.gapCardId]!.gap] : undefined} nameOf={(id) => personas.find((p) => p.id === id)?.name ?? id} onDecide={onDecideGap} />
      ) : (
        <div class="body">{personas.some((p) => p.id === m.author) ? <Mentions text={m.text} personas={personas} onOpen={onOpenPersona} /> : m.text}</div>
      )}
    </li>
  );
}

/** The header's right corner: a pulsing dot and "working" while a persona works here, else the idle word. */
function Live({ working, idle }: { working: boolean; idle: string }) {
  return (
    <span class="mono end live">
      {working && <span class="st busy" aria-hidden="true" />}
      {working ? 'working' : idle}
    </span>
  );
}

export function Chat(props: Props) {
  const { persona, ticket, session, scoutingSession, trainingSession, brainstormSession, personas, tickets, messages, mode, working, activity, openQuestions, focusId } = props;
  const feed = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const channel = ticket?.id ?? session?.id ?? scoutingSession?.id ?? trainingSession?.id ?? brainstormSession?.id ?? persona?.channel ?? '';
  // Live brainstorms bound to a question of this ticket: the question shows their key instead of a brainstorm button.
  const boundTo = new Map(Object.values(props.brainstorms ?? {}).flatMap((x) => (
    x.phase !== 'closed' && x.outcome.kind === 'answer' && x.outcome.ticket === ticket?.id ? [[x.outcome.question, { id: x.id, key: x.key }] as const] : []
  )));
  const ideasIn = brainstormSession ? Object.keys(brainstormSession.ideas).length : 0;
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
  const subjectName = session ? nameOf(session.persona) : '';
  const scoutNames = scoutingSession ? scoutingSession.personas.map(nameOf).join(', ') : '';
  const label = ticket ? `ticket ${ticket.key}` : session ? `feedback ${session.key}` : scoutingSession ? `scouting ${scoutingSession.key}` : trainingSession ? `training ${trainingSession.key}` : brainstormSession ? `brainstorm ${brainstormSession.key}` : `chat with ${persona?.name ?? ''}`;

  return (
    <main class="chat" aria-label={label} ref={root}>
      {ticket ? (
        <TicketHeader ticket={ticket} tickets={tickets} working={working} mode={mode} onToggle={props.onToggleFeed} onCap={props.onCap} runs={props.runs} onRuns={props.onRuns} />
      ) : session ? (
        <header class="hd">
          <h1>{session.key} · {subjectName}</h1>
          <span class="sub">feedback with {nameOf(session.hr)}</span>
          <Live working={working} idle={session.status} />
        </header>
      ) : scoutingSession ? (
        <header class="hd">
          <h1>{scoutingSession.key} · {scoutNames}</h1>
          <span class="sub">skill scouting with {nameOf(scoutingSession.hr)}</span>
          <Live working={working} idle={scoutingSession.status} />
        </header>
      ) : trainingSession ? (
        <header class="hd">
          <h1>{trainingSession.key} · {nameOf(trainingSession.persona)}</h1>
          <span class="sub">training with {nameOf(trainingSession.hr)}</span>
          <Live working={working} idle={trainingSession.status} />
        </header>
      ) : brainstormSession ? (
        <header class="hd">
          <h1>{brainstormSession.key} · {brainstormSession.topic}</h1>
          <span class="sub">{brainstormSession.phase} · led by {nameOf(brainstormSession.lead)} · turns {brainstormSession.turnsUsed}/{brainstormSession.turnCap}</span>
          {brainstormSession.phase !== 'closed' && props.onCloseBrainstorm && (
            <button type="button" class="b sm g" onClick={() => void props.onCloseBrainstorm?.(brainstormSession.id)}>close</button>
          )}
          <Live working={working} idle={brainstormSession.phase} />
        </header>
      ) : (
        <header class="hd">
          <h1>{persona?.name}</h1>
          <span class="sub">{persona?.role}</span>
          <Live working={working} idle="idle" />
        </header>
      )}
      {brainstormSession?.phase === 'ideas' && (
        <div class="mono bswait" aria-live="polite">waiting for ideas: {ideasIn}/{brainstormSession.members.length}</div>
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
              onOpenPersona={props.onOpenPersona}
              bound={boundTo.get(m.id)}
              onBrainstorm={ticket && props.onBrainstormQuestion ? (q) => void props.onBrainstormQuestion?.(q) : undefined}
              onOpenChannel={props.onOpenChannel}
            />
          ) : (
            <Item key={m.id} m={m} personas={personas} tickets={tickets} agreements={props.agreements} approvals={props.approvals} offers={props.offers} interviews={props.interviews} proposals={props.proposals} feedback={props.feedback} cards={props.cards} aieCards={props.aieCards} gapCards={props.gapCards} gaps={props.gaps} scouting={props.scouting} trainingCards={props.trainingCards ?? {}} onDecideTraining={props.onDecideTraining ?? (() => {})} brainstormCards={props.brainstormCards ?? {}} brainstorms={props.brainstorms ?? {}} onDecideBrainstorm={props.onDecideBrainstorm ?? (() => {})} loaded={props.loaded} onDecide={props.onDecide} onDecideApproval={props.onDecideApproval} onInterview={props.onInterview} onDiscardOffer={props.onDiscardOffer} onDecideProposal={props.onDecideProposal} onDecideItem={props.onDecideItem} onDecideAie={props.onDecideAie} onDecideGap={props.onDecideGap} onEdit={focusComposer} onOpenTicket={props.onOpenTicket} onOpenPersona={props.onOpenPersona} />
          ))}
        </ol>
        {shown.length === 0 && (
          <p class="empty">{ticket || session || scoutingSession || trainingSession || brainstormSession ? 'no messages yet.' : `no messages yet. say hello to ${persona?.name ?? ''}.`}</p>
        )}
      </div>
      {working && <div class="activity mono" aria-live="polite">{activity ?? 'working…'}</div>}
      <Composer
        key={channel}
        draftKey={channel}
        placeholder={ticket ? `message ${ticket.key.toLowerCase()}` : session ? `reply in ${session.key.toLowerCase()}` : scoutingSession ? `reply in ${scoutingSession.key.toLowerCase()}` : trainingSession ? `reply in ${trainingSession.key.toLowerCase()}` : brainstormSession ? `reply in ${brainstormSession.key.toLowerCase()}` : `message ${persona?.name ?? ''}`}
        hint={ticket ? `to ${pm} · @name to address someone` : session ? `to ${nameOf(session.hr)} · @name to address someone` : scoutingSession ? `to ${nameOf(scoutingSession.hr)}` : trainingSession ? `to ${nameOf(trainingSession.hr)} · @name to address someone` : brainstormSession ? `to ${nameOf(brainstormSession.lead)}` : undefined}
        replyingTo={replyTo ? nameOf(replyTo.author) : undefined}
        onCancelReply={() => setReplyTo(null)}
        onSend={send}
      />
    </main>
  );
}
