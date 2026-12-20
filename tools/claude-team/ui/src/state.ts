// UI state and its reducer. No JSX and no DOM access: test/ui-state.test.ts imports this under node --test.
import type { AieCard, Agreement, BrainstormCard, BrainstormSession, GapCard, GapRecord, Approval, MemoryItem, PersonaStatsRecord, TeamSettings, TuningItem, ChangeProposal, FeedbackSession, Message, OfferGroup, Persona, Recruitment, ScoutingSession, Stage, SuggestionCard, TeamEvent, Ticket, TrainingCard, TrainingSession } from '../../src/types.ts';
// The open-question rule is shared with the server: src/team/questions.ts is its one definition.
import { closesQuestion, isCapCard, isQuestionToYou } from '../../src/team/questions.ts';
import { STAGES, ticketStage } from '../../src/team/stage.ts';
import { isActive } from '../../src/team/ticket-state.ts';
import { promotedLine } from '../../src/kb/promote-line.ts';
import type { OrgView } from '../../src/team/gap-desk.ts';

export { isCapCard, isQuestionToYou };

/** A persona as GET /api/personas returns it: no file path, plus its direct channel. */
export type PersonaView = Omit<Persona, 'file'> & { channel: string };

export interface PersonaStatus {
  status: 'idle' | 'working';
  channel: string;
}

export interface UiState {
  personas: PersonaView[];
  messages: Record<string, Message[]>;
  status: Record<string, PersonaStatus>;
  /** Last activity text per channel while its persona works. */
  activity: Record<string, string>;
  pending: Agreement[];
  /** Every agreement the UI has seen, by id, so inline cards can show their outcome. */
  agreements: Record<string, Agreement>;
  /** Every approval the UI has seen, by id; pending ones are listed in Needs you, decided ones keep their card's outcome. */
  approvals: Record<string, Approval>;
  /** Every candidate group the UI has seen, by id; pending ones are listed in Needs you, decided ones keep their card's outcome. */
  offers: Record<string, OfferGroup>;
  /** Every recruitment interview (`iv-NNN`), by id, closed ones included. */
  interviews: Record<string, Recruitment>;
  /** Every feedback session the UI has seen, by channel id (`fb-001`). */
  feedback: Record<string, FeedbackSession>;
  /** Every change card the UI has seen, by id; pending ones are listed in Needs you, decided ones keep their card's outcome. */
  proposals: Record<string, ChangeProposal>;
  /** Every scouting session the UI has seen, by channel id (`sc-001`). */
  scouting: Record<string, ScoutingSession>;
  /** Every suggestion card, by id, decided and superseded ones included; cards with a pending item are listed in Needs you. */
  cards: Record<string, SuggestionCard>;
  /** Every training session the UI has seen, by channel id (`tr-001`). */
  training: Record<string, TrainingSession>;
  /** Every training or recruit card, by id, decided and superseded ones included. */
  trainingCards: Record<string, TrainingCard>;
  /** Every brainstorm session the UI has seen, by channel id (`bs-001`). */
  brainstorms: Record<string, BrainstormSession>;
  /** Every brainstorm proposal, line-up and outcome card, by id, decided and superseded ones included. */
  brainstormCards: Record<string, BrainstormCard>;
  /** Every AI Engineer card, by id, decided and superseded ones included; cards with a pending item are listed in Needs you. */
  aieCards: Record<string, AieCard>;
  /** Every gap card, by id, decided and superseded ones included. */
  gapCards: Record<string, GapCard>;
  /** Every gap record the UI has seen, by id (decided ones too): a gap card shows its record's detail. */
  gaps: Record<string, GapRecord>;
  /** The org chart data as `GET /api/org` last returned it; null until the team view first fetches it. */
  org: OrgView | null;
  /** True after an `org` event: the data in `org` may be out of date until the next fetch. */
  orgStale: boolean;
  /** The team settings and their defaults; null until the first load. */
  settings: TeamSettings | null;
  defaults: TeamSettings | null;
  /** Per-persona stats by persona id; refreshed when the team view opens. */
  stats: Record<string, PersonaStatsRecord>;
  /** True once the first `loaded` action has been applied, so a group missing from `offers` is known to be closed. */
  loaded: boolean;
  unread: Record<string, boolean>;
  /** The channel on screen, or '' when no chat is on screen. */
  open: string;
  tickets: Record<string, Ticket>;
  /** Open questions to the developer across tickets, oldest first (cap cards included). */
  questions: Message[];
  /** Feed mode per ticket channel; absent means 'timeline'. */
  feed: Record<string, FeedMode>;
}

export type FeedMode = 'timeline' | 'transcript';

export type UiAction =
  | TeamEvent
  | {
    type: 'loaded'; personas: PersonaView[]; messages: Record<string, Message[]>; pending: Agreement[]; accepted: Agreement[];
    tickets: Ticket[]; questions: Message[]; approvals?: Approval[]; offers?: OfferGroup[]; interviews?: Recruitment[]; feedback?: FeedbackSession[]; proposals?: ChangeProposal[];
    scouting?: ScoutingSession[]; cards?: SuggestionCard[]; training?: TrainingSession[]; trainingCards?: TrainingCard[];
    brainstorms?: BrainstormSession[]; brainstormCards?: BrainstormCard[];
    aieCards?: AieCard[]; gapCards?: GapCard[]; gaps?: GapRecord[]; settings?: TeamSettings; defaults?: TeamSettings; stats?: PersonaStatsRecord[];
    /** Retired and promoted agreements (the rest of `status=all`): a merge card shows the rules it merged. */
    inactive?: Agreement[];
  }
  | { type: 'org'; org: OrgView }
  /** Every gap record as `GET /api/gaps?status=all` returned it, refetched after an `org` or `gap` event. */
  | { type: 'gaps'; gaps: GapRecord[] }
  | { type: 'stats'; stats: PersonaStatsRecord[] }
  | { type: 'pending'; pending: Agreement[] }
  | { type: 'approvals'; approvals: Approval[] }
  | { type: 'open'; channel: string }
  | { type: 'feed'; channel: string };

export function initialState(): UiState {
  return {
    personas: [], messages: {}, status: {}, activity: {}, pending: [], agreements: {}, approvals: {}, offers: {}, interviews: {}, feedback: {}, proposals: {}, scouting: {}, cards: {}, training: {}, trainingCards: {}, brainstorms: {}, brainstormCards: {}, aieCards: {}, gapCards: {}, gaps: {}, org: null, orgStale: false, settings: null, defaults: null, stats: {}, loaded: false, unread: {}, open: '',
    tickets: {}, questions: [], feed: {},
  };
}

/** Timeline shows typed messages only; transcript adds tool activity. */
const TIMELINE: ReadonlySet<Message['kind']> = new Set(['team', 'text', 'system', 'status', 'approval']);

/** A recruitment tab's thread: its candidate's messages plus recruitment-wide lines (no `candidate`). */
export function tabMessages(list: Message[], draft: string): Message[] {
  return list.filter((m) => m.candidate === undefined || m.candidate === draft);
}

/** The next open candidate after `after`, in tab order and wrapping around; never `after` itself. */
export function nextOpenTab(r: Recruitment, after: string): string | undefined {
  const i = r.candidates.findIndex((c) => c.draft === after);
  const n = r.candidates.length;
  for (let k = 1; k < n; k++) {
    const c = r.candidates[(i + k + n) % n]!;
    if (c.status === 'open' && c.draft !== after) return c.draft;
  }
  return undefined;
}

/** The recruitment that interviews an offer group, as its first or a later (revised) group. */
export function recruitmentFor(s: Pick<UiState, 'interviews'>, groupId: string): Recruitment | undefined {
  return Object.values(s.interviews).find((r) => r.groups.includes(groupId));
}

export function feedMode(s: UiState, channel: string): FeedMode {
  return s.feed[channel] ?? 'timeline';
}

export function visibleMessages(list: Message[], mode: FeedMode): Message[] {
  return mode === 'transcript' ? list : list.filter((m) => TIMELINE.has(m.kind));
}

/**
 * True while the ticket has an open question to the developer, its cap card included. A stopped ticket alone does
 * not wait: its header shows a continue button.
 */
export function waitsOnYou(s: UiState, ticketId: string): boolean {
  return s.questions.some((q) => q.channel === ticketId);
}

export type BoardFilter = { kind: 'all' } | { kind: 'waits' } | { kind: 'person'; id: string };

export interface BoardCard {
  ticket: Ticket;
  stage: Stage;
  /** Members other than the PM; a persona working in this channel comes first. */
  workers: string[];
  /** Share of the stages reached, 1/6 for spec to 1 for draft pr. */
  progress: number;
  /** Open questions to you in this ticket, gate and overlap cards excluded (the cap card counts). */
  asks: number;
  /** A gate card is open. */
  gate: boolean;
  /** Waits on you: an ask, a gate, a pending tool approval, or any other open card (overlap). The filter and the accent edge both use it. */
  waits: boolean;
  flags: string[];
}

/** The tickets as board cards, one column per stage, after the filter. Empty columns stay in the result. */
export function boardCards(s: UiState, filter: BoardFilter): Record<Stage, BoardCard[]> {
  const roleOf = (id: string): string | undefined => s.personas.find((p) => p.id === id)?.role;
  const cols = Object.fromEntries(STAGES.map((st) => [st, [] as BoardCard[]])) as Record<Stage, BoardCard[]>;
  const tickets = Object.values(s.tickets).sort((a, b) => a.at.localeCompare(b.at));
  for (const ticket of tickets) {
    if (filter.kind === 'person' && !ticket.members.includes(filter.id)) continue;
    const mine = s.questions.filter((q) => q.channel === ticket.id);
    const asks = mine.filter((q) => q.card !== 'gate' && q.card !== 'overlap').length;
    const gate = mine.some((q) => q.card === 'gate');
    const approval = pendingApprovals(s).some((a) => a.channel === ticket.id);
    const waits = asks > 0 || gate || approval || waitsOnYou(s, ticket.id);
    if (filter.kind === 'waits' && !waits) continue;
    const stage = ticketStage(ticket, s.messages[ticket.id] ?? [], roleOf);
    const working = (id: string): boolean => s.status[id]?.status === 'working' && s.status[id]?.channel === ticket.id;
    const others = ticket.members.filter((id) => roleOf(id) !== 'PM');
    const flags = [...(mine.some((q) => q.card === 'overlap') ? ['overlap'] : []), ...(approval ? ['approval'] : []), ...(ticket.status === 'stopped' ? ['stopped'] : []), ...(ticket.status === 'held' ? ['held'] : [])];
    cols[stage].push({
      ticket, stage, asks, gate, waits, flags,
      workers: [...others.filter(working), ...others.filter((id) => !working(id))],
      progress: (STAGES.indexOf(stage) + 1) / STAGES.length,
    });
  }
  return cols;
}

export interface PersonaStats { active: number; withPr: number; asks: number; agreements: number }

/** Profile numbers for one persona: active and PR tickets it is a member of, its open asks and accepted agreements. */
export function personaStats(s: UiState, id: string): PersonaStats {
  const mine = Object.values(s.tickets).filter((t) => t.members.includes(id));
  return {
    active: mine.filter(isActive).length,
    withPr: mine.filter((t) => t.pr).length,
    asks: s.questions.filter((q) => q.author === id).length,
    agreements: Object.values(s.agreements).filter((a) => a.persona === id && a.status === 'accepted').length,
  };
}

const MIRROR = / asks you in ([A-Za-z][A-Za-z0-9]*-\d{3,}): /;

/** The ticket a PM-channel mirror line (`<name> asks you in <KEY>: ...`) points at, if any. */
export function mirrorTicket(m: Message, tickets: Record<string, Ticket>): Ticket | undefined {
  if (m.kind !== 'status' || m.author !== 'system' || !m.channel.startsWith('dm-')) return undefined;
  const key = MIRROR.exec(m.text)?.[1];
  return key ? Object.values(tickets).find((t) => t.key === key) : undefined;
}

/** Drops every question some message in `messages` closes. */
function stillOpen(questions: Message[], messages: Record<string, Message[]>): Message[] {
  return questions.filter((q) => !(messages[q.channel] ?? []).some((m) => closesQuestion(m, q)));
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/** Approvals still waiting on the developer, oldest first. */
export function pendingApprovals(s: UiState): Approval[] {
  return Object.values(s.approvals).filter((a) => a.status === 'pending').sort((a, b) => a.at.localeCompare(b.at));
}

/** The fetched list is every pending approval: a known pending one missing from it was decided meanwhile. */
function withPending(known: Record<string, Approval>, fetched: Approval[]): Record<string, Approval> {
  const now = byId(fetched);
  const kept = Object.fromEntries(Object.entries(known).filter(([id, a]) => a.status !== 'pending' || id in now));
  return { ...kept, ...now };
}

/** Candidate groups still waiting on the developer, oldest first. */
export function pendingOffers(s: UiState): OfferGroup[] {
  return Object.values(s.offers).filter((g) => g.status === 'pending').sort((a, b) => a.at.localeCompare(b.at));
}

/** The fetched list is every pending group: a known pending one missing from it was decided meanwhile. */
function withPendingOffers(known: Record<string, OfferGroup>, fetched: OfferGroup[]): Record<string, OfferGroup> {
  const now = byId(fetched);
  const kept = Object.fromEntries(Object.entries(known).filter(([id, g]) => g.status !== 'pending' || id in now));
  return { ...kept, ...now };
}

/** Change cards still waiting on the developer, oldest first. A card whose session is known to have ended no longer waits. */
export function pendingProposals(s: UiState): ChangeProposal[] {
  return Object.values(s.proposals)
    .filter((p) => p.status === 'pending' && (s.feedback[p.session] === undefined || s.feedback[p.session]!.status === 'proposed'))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The fetched list is every pending card: a known pending one missing from it was decided meanwhile. */
function withPendingProposals(known: Record<string, ChangeProposal>, fetched: ChangeProposal[]): Record<string, ChangeProposal> {
  const now = byId(fetched);
  const kept = Object.fromEntries(Object.entries(known).filter(([id, p]) => p.status !== 'pending' || id in now));
  return { ...kept, ...now };
}

/** Feedback sessions, newest first, for the channel list. */
export function feedbackSessions(s: UiState): FeedbackSession[] {
  return Object.values(s.feedback).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

export interface ProposalRows {
  knobs: { field: string; from?: string; to: string; already: boolean }[];
  texts: { field: 'character' | 'duties'; old?: string; new: string; already: boolean }[];
}

/**
 * What a change card proposes, row by row. A pending card is compared with the persona as it is now (`already` marks a
 * no-op); a decided card is not, because after an apply the persona already holds the new values.
 */
export function proposalRows(p: ChangeProposal, persona: PersonaView | undefined, decided: boolean): ProposalRows {
  const knobs: ProposalRows['knobs'] = [];
  const add = (field: string, to: string, now: unknown): void => {
    if (decided) knobs.push({ field, to, already: false });
    else knobs.push({ field, from: now === undefined ? '?' : String(now), to, already: now !== undefined && String(now) === to });
  };
  const edit = p.edit;
  if (edit?.model !== undefined) add('model', edit.model, persona?.model);
  if (edit?.effort !== undefined) add('effort', edit.effort, persona?.effort);
  for (const [k, v] of Object.entries(edit?.traits ?? {})) add(k, String(v), persona?.traits[k as keyof PersonaView['traits']]);
  const texts: ProposalRows['texts'] = [];
  for (const field of ['character', 'duties'] as const) {
    const next = p[field];
    if (next === undefined) continue;
    if (decided) texts.push({ field, new: next, already: false });
    else texts.push({ field, old: persona?.[field] ?? '', new: next, already: persona?.[field] === next });
  }
  return { knobs, texts };
}

/** The outcome of a session's change card when the card itself is not in state (decided before this page loaded). */
export function proposalOutcome(s: Pick<UiState, 'feedback'>, session: string): string | undefined {
  const status = s.feedback[session]?.status;
  if (status === 'applied' || status === 'dropped') return status;
  return status === 'closed' ? 'closed (no change)' : undefined;
}

/** True while some item of the card still waits on the developer. */
const hasPendingItem = (c: SuggestionCard): boolean => c.items.some((i) => i.status === 'pending');

/** Suggestion cards still waiting on the developer, oldest first. A superseded card, or one whose session is known to be closed, no longer waits. */
export function pendingCards(s: Pick<UiState, 'cards' | 'scouting'>): SuggestionCard[] {
  return Object.values(s.cards)
    .filter((c) => c.status === 'pending' && hasPendingItem(c) && s.scouting[c.session]?.status !== 'closed')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * What a card row shows once it has no buttons: `added` or `skipped`, or nothing for an item left pending, since its
 * card was superseded and says so once.
 */
export function itemOutcome(item: { status: string }): string | undefined {
  return item.status === 'pending' ? undefined : item.status;
}

/** Scouting sessions, newest first, for the channel list. */
export function scoutingSessions(s: Pick<UiState, 'scouting'>): ScoutingSession[] {
  return Object.values(s.scouting).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

/** The outcome of a session's card when the card itself is not in state (decided before this page loaded). */
export function cardOutcome(s: Pick<UiState, 'scouting'>, session: string): string | undefined {
  return s.scouting[session]?.status === 'closed' ? 'closed' : undefined;
}

/** True while some item of the card still waits on the developer. */
const hasPendingAieItem = (c: AieCard): boolean => c.items.some((i) => i.status === 'pending');

/** AI Engineer cards still waiting on the developer, oldest first. A decided or superseded card no longer waits. */
export function pendingAie(s: Pick<UiState, 'aieCards'>): AieCard[] {
  return Object.values(s.aieCards)
    .filter((c) => c.status === 'pending' && hasPendingAieItem(c))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** Gap cards still waiting on the developer, oldest first. A decided or superseded card no longer waits. */
export function pendingGaps(s: Pick<UiState, 'gapCards'>): GapCard[] {
  return Object.values(s.gapCards).filter((c) => c.status === 'pending').sort((a, b) => a.at.localeCompare(b.at));
}

/** Training and recruit cards still waiting on the developer, oldest first. A superseded card, or one whose session is known to be closed, no longer waits. */
export function pendingTraining(s: Pick<UiState, 'training' | 'trainingCards'>): TrainingCard[] {
  return Object.values(s.trainingCards)
    .filter((c) => c.status === 'pending' && s.training[c.session]?.status !== 'closed')
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** Training sessions, newest first, for the channel list. */
export function trainingSessions(s: Pick<UiState, 'training'>): TrainingSession[] {
  return Object.values(s.training).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

/** Brainstorm cards still waiting on the developer, oldest first. A superseded card, or one whose session is known to be closed, no longer waits. */
export function pendingBrainstorm(s: Pick<UiState, 'brainstorms' | 'brainstormCards'>): BrainstormCard[] {
  return Object.values(s.brainstormCards)
    .filter((c) => c.status === 'pending' && (c.session === undefined || s.brainstorms[c.session]?.phase !== 'closed'))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** Brainstorm sessions for the channel list: live ones first, then newest first. */
export function brainstormSessions(s: Pick<UiState, 'brainstorms'>): BrainstormSession[] {
  const live = (x: BrainstormSession) => (x.phase === 'closed' ? 1 : 0);
  return Object.values(s.brainstorms).sort((a, b) => live(a) - live(b) || b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

/** Who a pending brainstorm card waits with: the proposer of a proposal, the lead of a line-up or outcome card. */
export function brainstormCardPersona(s: Pick<UiState, 'brainstorms'>, c: BrainstormCard): string | undefined {
  return c.kind === 'proposal' ? c.by : c.session ? s.brainstorms[c.session]?.lead : undefined;
}

/**
 * Personas with a card waiting on the developer (an AI Engineer card, a gap card, the HR of a training session with a
 * pending card, or the proposer or lead of a pending brainstorm card): their row shows the waiting dot.
 */
export function waitingPersonas(s: Pick<UiState, 'aieCards' | 'gapCards' | 'training' | 'trainingCards' | 'brainstorms' | 'brainstormCards'>): Set<string> {
  return new Set([
    ...pendingAie(s).map((c) => c.by), ...pendingGaps(s).map((c) => c.by),
    ...pendingTraining(s).flatMap((c) => (s.training[c.session] ? [s.training[c.session]!.hr] : [])),
    ...pendingBrainstorm(s).flatMap((c) => brainstormCardPersona(s, c) ?? []),
  ]);
}

/**
 * True for an event after which the gap records may have changed: the UI refetches them all, in any view, so a gap
 * card shows its gap's detail even before the team view first loads the chart.
 */
export function refetchesGaps(e: TeamEvent): boolean {
  return e.type === 'org' || e.type === 'gap';
}

/** What an AI Engineer item shows once it has no buttons: `applied` or `skipped`, or nothing for one left pending. */
export function aieItemOutcome(item: { status: string }): string | undefined {
  return item.status === 'pending' ? undefined : item.status;
}

/** The rules a merge item folds together. Looked up among every agreement seen, because after the apply they are retired. */
export function mergedRules(agreements: Record<string, Agreement>, ids: string[]): { id: string; rule: string | undefined; status: Agreement['status'] | undefined }[] {
  return ids.map((id) => ({ id, rule: agreements[id]?.rule, status: agreements[id]?.status }));
}

/** The label of an item's why: a merge's why becomes the reason in the persona's prompt, so it says so. */
export function aieWhyLabel(item: MemoryItem | TuningItem): string {
  return 'action' in item && item.action === 'merge' ? 'because (goes into the prompt)' : 'why';
}

/**
 * The exact line a promote item lands in the knowledge-base file: built from the agreement (its rule and why) and the
 * persona's name, dated `now`. Undefined while the agreement is not loaded.
 */
export function promoteLine(item: Extract<MemoryItem, { action: 'promote' }>, persona: string, agreements: Record<string, Agreement>, personas: PersonaView[], now: string): string | undefined {
  const a = agreements[item.agreement];
  if (!a) return undefined;
  return promotedLine({ rule: a.rule, why: a.why, persona: personas.find((p) => p.id === persona)?.name ?? persona, at: now });
}

/** The profile's promote button is enabled only for a file chosen from the list. */
export function canPromote(files: string[], file: string): boolean {
  return file !== '' && files.includes(file);
}

export type TuningRow =
  | { scope: string; key: string; from: string; to: string; lists?: undefined }
  | { scope: string; key: 'compactFocus'; lists: true; keep: string[]; drop: string[]; wasKeep: string[]; wasDrop: string[] };

/** One tuning item as display parts: `scope` is `team` or a persona id. */
export function tuningRow(item: TuningItem): TuningRow {
  const scope = item.target === 'team' ? 'team' : item.persona;
  if (item.key === 'compactFocus') {
    const v = item.value as { keep: string[]; drop: string[] };
    const f = item.from as { keep: string[]; drop: string[] };
    return { scope, key: 'compactFocus', lists: true, keep: v.keep, drop: v.drop, wasKeep: f.keep, wasDrop: f.drop };
  }
  return { scope, key: item.key, from: String(item.from), to: String(item.value) };
}

/** A persona's agreements for its profile: accepted ones first, then retired and promoted ones (dimmed there). Pending and rejected ones are not shown. */
export function profileAgreements(agreements: Record<string, Agreement>, persona: string): Agreement[] {
  const mine = Object.values(agreements).filter((a) => a.persona === persona);
  const by = (a: Agreement, b: Agreement): number => a.at.localeCompare(b.at);
  return [
    ...mine.filter((a) => a.status === 'accepted').sort(by),
    ...mine.filter((a) => a.status === 'retired' || a.status === 'promoted').sort(by),
  ];
}

const tickets = (r: PersonaStatsRecord): number => Object.keys(r.tickets).length;
const sum = (o: Record<string, number>): number => Object.values(o).reduce((a, b) => a + b, 0);

/** Turns per ticket the persona worked on; undefined when it has worked on none. */
export function avgTurnsPerTicket(r: PersonaStatsRecord | undefined): number | undefined {
  return r && tickets(r) > 0 ? sum(r.tickets) / tickets(r) : undefined;
}

/** Questions to the developer per ticket the persona worked on; undefined when it has worked on none. */
export function asksPerTicket(r: PersonaStatsRecord | undefined): number | undefined {
  return r && tickets(r) > 0 ? sum(r.asks) / tickets(r) : undefined;
}

const oneDecimal = (n: number | undefined): string => (n === undefined ? '–' : String(Math.round(n * 10) / 10));

/** The profile's AI Engineer numbers, in display order. A persona with no record yet reads zeros and dashes. */
export function personaStatRows(r: PersonaStatsRecord | undefined): { label: string; value: string }[] {
  return [
    { label: 'compactions', value: String(r?.compactions ?? 0) },
    { label: 're-asked', value: String(r?.reasked ?? 0) },
    { label: 'avg turns per ticket', value: oneDecimal(avgTurnsPerTicket(r)) },
    { label: 'asks per ticket', value: oneDecimal(asksPerTicket(r)) },
    { label: 'cap stops', value: String(r?.capStops ?? 0) },
  ];
}

function byId<T extends { id: string }>(list: T[]): Record<string, T> {
  return Object.fromEntries(list.map((a) => [a.id, a]));
}

export function reduce(s: UiState, e: UiAction): UiState {
  switch (e.type) {
    case 'loaded': {
      // Keep messages that arrived over the socket while the fetch was in flight.
      const messages: Record<string, Message[]> = {};
      for (const [channel, fetched] of Object.entries(e.messages)) {
        const ids = new Set(fetched.map((m) => m.id));
        messages[channel] = [...fetched, ...(s.messages[channel] ?? []).filter((m) => !ids.has(m.id))];
      }
      // Questions that arrived over the socket during the fetch stay, unless the fetched log answers them.
      const fetchedIds = new Set(e.questions.map((q) => q.id));
      const questions = stillOpen([...e.questions, ...s.questions.filter((q) => !fetchedIds.has(q.id))], messages);
      return {
        ...s,
        personas: e.personas,
        messages,
        pending: e.pending,
        agreements: { ...s.agreements, ...byId(e.inactive ?? []), ...byId(e.accepted), ...byId(e.pending) },
        approvals: withPending(s.approvals, e.approvals ?? []),
        offers: withPendingOffers(s.offers, e.offers ?? []),
        interviews: { ...s.interviews, ...byId(e.interviews ?? []) },
        feedback: { ...s.feedback, ...byId(e.feedback ?? []) },
        proposals: withPendingProposals(s.proposals, e.proposals ?? []),
        scouting: { ...s.scouting, ...byId(e.scouting ?? []) },
        // The fetched list is every card; one that arrived over the socket during the fetch stays.
        cards: { ...s.cards, ...byId(e.cards ?? []) },
        training: { ...s.training, ...byId(e.training ?? []) },
        trainingCards: { ...s.trainingCards, ...byId(e.trainingCards ?? []) },
        brainstorms: { ...s.brainstorms, ...byId(e.brainstorms ?? []) },
        brainstormCards: { ...s.brainstormCards, ...byId(e.brainstormCards ?? []) },
        aieCards: { ...s.aieCards, ...byId(e.aieCards ?? []) },
        gapCards: { ...s.gapCards, ...byId(e.gapCards ?? []) },
        gaps: { ...s.gaps, ...byId(e.gaps ?? []) },
        settings: e.settings ?? s.settings,
        defaults: e.defaults ?? s.defaults,
        stats: e.stats ? { ...s.stats, ...Object.fromEntries(e.stats.map((r) => [r.persona, r])) } : s.stats,
        loaded: true,
        tickets: Object.fromEntries(e.tickets.map((t) => [t.id, t])),
        questions,
      };
    }
    case 'open':
      return { ...s, open: e.channel, unread: e.channel ? without(s.unread, e.channel) : s.unread };
    case 'message': {
      const m = e.message;
      const list = s.messages[m.channel] ?? [];
      if (list.some((x) => x.id === m.id)) return s;
      const unread = m.channel !== s.open && m.author !== 'you' && m.kind !== 'activity'
        ? { ...s.unread, [m.channel]: true }
        : s.unread;
      let questions = m.replyTo ? s.questions.filter((q) => !closesQuestion(m, q)) : s.questions;
      if (isQuestionToYou(m) && !list.some((x) => closesQuestion(x, m))) questions = [...questions, m];
      return { ...s, messages: { ...s.messages, [m.channel]: [...list, m] }, unread, questions };
    }
    case 'status': {
      const status = { ...s.status, [e.persona]: { status: e.status, channel: e.channel } };
      return { ...s, status, activity: e.status === 'idle' ? without(s.activity, e.channel) : s.activity };
    }
    case 'activity':
      return { ...s, activity: { ...s.activity, [e.channel]: e.text } };
    case 'agreement': {
      const a = e.agreement;
      const rest = s.pending.filter((p) => p.id !== a.id);
      const pending = a.status === 'pending'
        ? (rest.length === s.pending.length ? [...s.pending, a] : s.pending.map((p) => (p.id === a.id ? a : p)))
        : rest;
      return { ...s, pending, agreements: { ...s.agreements, [a.id]: a } };
    }
    case 'pending':
      return { ...s, pending: e.pending, agreements: { ...s.agreements, ...byId(e.pending) } };
    case 'ticket':
      return { ...s, tickets: { ...s.tickets, [e.ticket.id]: e.ticket } };
    case 'approval':
      return { ...s, approvals: { ...s.approvals, [e.approval.id]: e.approval } };
    case 'offer':
      return { ...s, offers: { ...s.offers, [e.group.id]: e.group } };
    case 'feedback':
      return {
        ...s,
        feedback: { ...s.feedback, [e.session.id]: e.session },
        proposals: e.proposal ? { ...s.proposals, [e.proposal.id]: e.proposal } : s.proposals,
      };
    case 'scouting':
      return {
        ...s,
        scouting: { ...s.scouting, [e.session.id]: e.session },
        cards: e.card ? { ...s.cards, [e.card.id]: e.card } : s.cards,
      };
    case 'aie':
      return { ...s, aieCards: { ...s.aieCards, [e.card.id]: e.card } };
    case 'interview':
      return { ...s, interviews: { ...s.interviews, [e.recruitment.id]: e.recruitment } };
    case 'training':
      return {
        ...s,
        training: { ...s.training, [e.session.id]: e.session },
        trainingCards: e.card ? { ...s.trainingCards, [e.card.id]: e.card } : s.trainingCards,
      };
    case 'brainstorm':
      return {
        ...s,
        brainstorms: e.session ? { ...s.brainstorms, [e.session.id]: e.session } : s.brainstorms,
        brainstormCards: { ...s.brainstormCards, ...byId(e.superseded ?? []), ...(e.card ? { [e.card.id]: e.card } : {}) },
      };
    case 'gap':
      return { ...s, gapCards: { ...s.gapCards, [e.card.id]: e.card } };
    // The bare `org` event only says the data changed; the fetched view (carried by the same action type) replaces it.
    case 'org':
      return 'org' in e ? { ...s, org: e.org, orgStale: false, gaps: { ...s.gaps, ...byId(e.org.gaps) } } : { ...s, orgStale: true };
    case 'gaps':
      return { ...s, gaps: { ...s.gaps, ...byId(e.gaps) } };
    case 'settings':
      return { ...s, settings: e.settings };
    case 'stats':
      return { ...s, stats: { ...s.stats, ...Object.fromEntries(e.stats.map((r) => [r.persona, r])) } };
    case 'persona': {
      // Upsert by id. A known persona keeps its channel; a new one (a hire) gets its direct channel and an empty log.
      const { file: _file, ...rest } = e.persona;
      if (s.personas.some((p) => p.id === rest.id)) {
        return { ...s, personas: s.personas.map((p) => (p.id === rest.id ? { ...rest, channel: p.channel } : p)) };
      }
      const channel = `dm-${rest.id}`;
      return { ...s, personas: [...s.personas, { ...rest, channel }], messages: { ...s.messages, [channel]: s.messages[channel] ?? [] } };
    }
    case 'approvals':
      return { ...s, approvals: withPending(s.approvals, e.approvals) };
    case 'feed':
      return { ...s, feed: { ...s.feed, [e.channel]: feedMode(s, e.channel) === 'timeline' ? 'transcript' : 'timeline' } };
  }
}

/** `HH:MM` in the local time zone, or '' for an unparsable timestamp. */
export function time(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Dollars with two decimals; anything under half a cent reads `$0.00`. */
export function formatCost(usd: number): string {
  return usd < 0.005 ? '$0.00' : `$${usd.toFixed(2)}`;
}

/** `1234` -> `1.2k`, `1234567` -> `1.2m`; below 1000 unchanged. */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** `1h 2m`, `3m 4s` or `5s` for a duration in milliseconds. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${total % 60}s`;
  return `${total}s`;
}

/** Personas on at least one ticket, whatever its status, in persona order: the board's person chips. */
export function boardPeople(s: Pick<UiState, 'personas' | 'tickets'>): PersonaView[] {
  const on = new Set(Object.values(s.tickets).flatMap((t) => t.members));
  return s.personas.filter((p) => on.has(p.id));
}
