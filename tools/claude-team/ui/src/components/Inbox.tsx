import type { AieCard as AieCardData, Agreement, Approval, BrainstormCard as BrainstormCardData, BrainstormSession, ChangeProposal, FeedbackSession, GapCard as GapCardData, GapRecord, Message, OfferGroup, Recruitment, SuggestionCard as Card, ScoutingSession, Ticket, TrainingCard as TrainingCardData, TrainingSession } from '../../../src/types.ts';
import { isCapCard, recruitmentFor, time, type PersonaView } from '../state.ts';
import { AgreementCard, type Decision } from './AgreementCard.tsx';
import { ApprovalCard, type ApprovalDecision } from './ApprovalCard.tsx';
import { ChangeCard, type ProposalAction } from './ChangeCard.tsx';
import { OfferGroupCard } from './OfferGroupCard.tsx';
import { AieCard, type AieAction } from './AieCard.tsx';
import { GapCard, type GapAction } from './GapCard.tsx';
import { SuggestionCard, type ItemAction } from './SuggestionCard.tsx';
import { TrainingCard, type TrainingAction } from './TrainingCard.tsx';
import { BrainstormCard, type BrainstormDecide } from './BrainstormCard.tsx';
import { Icon } from './icons.tsx';

interface Props {
  pending: Agreement[];
  approvals: Approval[];
  offers: OfferGroup[];
  interviews: Record<string, Recruitment>;
  /** Change cards waiting on the developer. */
  proposals: ChangeProposal[];
  feedback: Record<string, FeedbackSession>;
  /** Suggestion cards with a pending item. */
  cards: Card[];
  scouting: Record<string, ScoutingSession>;
  /** AI Engineer cards with a pending item. */
  aieCards: AieCardData[];
  /** Pending training and recruit cards. */
  trainingCards?: TrainingCardData[];
  training?: Record<string, TrainingSession>;
  onDecideTraining?: (cardId: string, action: TrainingAction) => void | Promise<void>;
  /** Pending brainstorm proposal, line-up and outcome cards. */
  brainstormCards?: BrainstormCardData[];
  brainstorms?: Record<string, BrainstormSession>;
  onDecideBrainstorm?: BrainstormDecide;
  /** Pending gap cards. */
  gapCards: GapCardData[];
  /** Every gap record seen, so a gap card shows its gap's detail. */
  gaps: Record<string, GapRecord>;
  /** Every agreement seen, so a merge item can show the rules it folds together. */
  agreements: Record<string, Agreement>;
  questions: Message[];
  tickets: Record<string, Ticket>;
  personas: PersonaView[];
  onDecide: (id: string, decision: Decision) => void;
  onDecideApproval: (id: string, decision: ApprovalDecision) => void;
  onInterview: (groupId: string) => void | Promise<void>;
  onDiscardOffer: (groupId: string) => void | Promise<void>;
  /** Opens the channel of HR's group, where its composer is. */
  onEditOffer: (g: OfferGroup) => void;
  onDecideProposal: (id: string, action: ProposalAction) => void | Promise<void>;
  /** Opens the session channel of a change card, where its composer is. */
  onEditProposal: (p: ChangeProposal) => void;
  onDecideItem: (cardId: string, itemId: string, action: ItemAction) => void | Promise<void>;
  onDecideAie: (cardId: string, itemId: string, action: AieAction) => void | Promise<void>;
  onDecideGap: (cardId: string, action: GapAction) => void | Promise<void>;
  onOpenQuestion: (q: Message) => void;
}

/** Needs you: pending agreements, then open questions grouped by ticket. */
export function Inbox({ pending, approvals, offers, interviews, proposals, feedback, cards, scouting, trainingCards = [], training = {}, onDecideTraining, brainstormCards = [], brainstorms = {}, onDecideBrainstorm, aieCards, gapCards, gaps, agreements, questions, tickets, personas, onDecide, onDecideApproval, onInterview, onDiscardOffer, onEditOffer, onDecideProposal, onEditProposal, onDecideItem, onDecideAie, onDecideGap, onOpenQuestion }: Props) {
  const nameOf = (id: string): string => personas.find((p) => p.id === id)?.name ?? id;
  const groups = new Map<string, Message[]>();
  for (const q of questions) groups.set(q.channel, [...(groups.get(q.channel) ?? []), q]);
  const empty = pending.length === 0 && approvals.length === 0 && offers.length === 0 && proposals.length === 0 && cards.length === 0 && trainingCards.length === 0 && brainstormCards.length === 0 && aieCards.length === 0 && gapCards.length === 0 && questions.length === 0;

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
        {approvals.length > 0 && (
          <section aria-label="tool approvals">
            <h2 class="h">tool approvals</h2>
            <ol class="col" aria-live="polite">
              {approvals.map((a) => (
                <li key={a.id}>
                  <ApprovalCard approval={a} fallbackText={a.tool} source={`${nameOf(a.persona)} · ${tickets[a.channel]?.key ?? a.channel}`} onDecide={onDecideApproval} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {offers.length > 0 && (
          <section aria-label="candidates">
            <h2 class="h">candidates</h2>
            <ol class="col" aria-live="polite">
              {offers.map((g) => (
                <li key={g.id}>
                  <div class="mono">{nameOf(g.by)} · {g.channel}</div>
                  <OfferGroupCard group={g} loaded interview={recruitmentFor({ interviews }, g.id)} onInterview={onInterview} onDiscard={onDiscardOffer} onEdit={() => onEditOffer(g)} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {proposals.length > 0 && (
          <section aria-label="change cards">
            <h2 class="h">change cards</h2>
            <ol class="col" aria-live="polite">
              {proposals.map((p) => {
                const session = feedback[p.session];
                const subject = personas.find((x) => x.id === session?.persona);
                return (
                  <li key={p.id}>
                    <ChangeCard proposal={p} loaded subject={subject} source={`${session?.key ?? p.session} · ${subject?.name ?? ''}`} onDecide={onDecideProposal} onEdit={() => onEditProposal(p)} />
                  </li>
                );
              })}
            </ol>
          </section>
        )}
        {cards.length > 0 && (
          <section aria-label="skill suggestions">
            <h2 class="h">skill suggestions</h2>
            <ol class="col" aria-live="polite">
              {cards.map((c) => (
                <li key={c.id}>
                  <SuggestionCard card={c} loaded subject={nameOf(c.persona)} source={scouting[c.session]?.key ?? c.session} onDecide={onDecideItem} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {trainingCards.length > 0 && onDecideTraining && (
          <section aria-label="training cards">
            <h2 class="h">training</h2>
            <ol class="col" aria-live="polite">
              {trainingCards.map((c) => (
                <li key={c.id}>
                  <TrainingCard card={c} loaded subject={nameOf(c.persona)} nameOf={nameOf} source={training[c.session]?.key ?? c.session} onDecide={onDecideTraining} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {brainstormCards.length > 0 && onDecideBrainstorm && (
          <section aria-label="brainstorm cards">
            <h2 class="h">brainstorm</h2>
            <ol class="col" aria-live="polite">
              {brainstormCards.map((c) => (
                <li key={c.id}>
                  <BrainstormCard card={c} loaded session={c.session ? brainstorms[c.session] : undefined} people={personas} onDecide={onDecideBrainstorm} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {aieCards.length > 0 && (
          <section aria-label="memory and tuning">
            <h2 class="h">memory and tuning</h2>
            <ol class="col" aria-live="polite">
              {aieCards.map((c) => (
                <li key={c.id}>
                  <AieCard card={c} loaded personas={personas} agreements={agreements} onDecide={onDecideAie} />
                </li>
              ))}
            </ol>
          </section>
        )}
        {gapCards.length > 0 && (
          <section aria-label="gap cards">
            <h2 class="h">gap cards</h2>
            <ol class="col" aria-live="polite">
              {gapCards.map((c) => (
                <li key={c.id}>
                  <div class="mono">{nameOf(c.by)} · {c.channel}</div>
                  <GapCard card={c} loaded gap={gaps[c.gap]} nameOf={nameOf} onDecide={onDecideGap} />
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
