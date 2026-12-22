import type { AieCard, Agreement, Approval, BrainstormCard, BrainstormSession, Change, ChangeProposal, FeedbackSession, GapCard, GapRecord, HealthView, HealthWindow, Message, OfferGroup, PersonaEdit, PersonaStatsRecord, Recruitment, RunDetail, RunSummary, ScoutingSession, SuggestionCard, TeamEvent, TeamSettings, Ticket, TrainingCard, TrainingSession } from '../../src/types.ts';
import type { OrgView } from '../../src/team/gap-desk.ts';
import type { PersonaView } from './state.ts';

// The server replaces __TEAM_TOKEN__ in index.html with the per-start UI token.
const token = document.querySelector('meta[name="team-token"]')?.getAttribute('content') ?? '';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let onUnauthorized: () => void = () => {};
/** Registers what to do when the server rejects the token (it restarted and issued a new one). */
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'x-team-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => null)) as unknown;
  if (res.status === 401) onUnauthorized();
  if (!res.ok) {
    const error = data && typeof data === 'object' && 'error' in data ? String(data.error) : res.statusText;
    throw new ApiError(res.status, error);
  }
  return data as T;
}

const enc = encodeURIComponent;

export const api = {
  personas: () => call<PersonaView[]>('GET', '/api/personas'),
  /** Sets only the fields given; 400 `{ error }` when a value is out of range. */
  editPersona: (id: string, edit: PersonaEdit) => call<PersonaView>('PATCH', `/api/personas/${enc(id)}`, edit),
  /** The persona's change log, newest first. */
  changes: (id: string) => call<Change[]>('GET', `/api/personas/${enc(id)}/changes`),
  messages: (channel: string) => call<Message[]>('GET', `/api/channels/${enc(channel)}/messages`),
  /** `candidate` is required in a recruitment channel (`iv-NNN`): the tab the message goes to. */
  send: (channel: string, text: string, replyTo?: string, candidate?: string) =>
    call<Message>('POST', `/api/channels/${enc(channel)}/messages`, { text, ...(replyTo ? { replyTo } : {}), ...(candidate ? { candidate } : {}) }),
  tickets: () => call<Ticket[]>('GET', '/api/tickets'),
  questions: () => call<Message[]>('GET', '/api/questions?status=open'),
  /** Stops a ticket or continues a stopped one (answering its cap card, if open); 409 when that does not fit its status. */
  cap: (ticket: string, action: 'continue' | 'stop') => call<Ticket>('POST', `/api/tickets/${enc(ticket)}/cap`, { action }),
  /** Approves a ticket's spec (gate card); 409 when it is not waiting for the gate. */
  gate: (ticket: string, action: 'approve') => call<Ticket>('POST', `/api/tickets/${enc(ticket)}/gate`, { action }),
  /** Answers an overlap card: run in parallel or hold the ticket. */
  overlap: (ticket: string, action: 'parallel' | 'hold') => call<Ticket>('POST', `/api/tickets/${enc(ticket)}/overlap`, { action }),
  approvals: () => call<Approval[]>('GET', '/api/approvals?status=pending'),
  decideApproval: (id: string, decision: 'approved' | 'denied') =>
    call<Approval>('POST', `/api/approvals/${enc(id)}`, { decision }),
  offers: () => call<OfferGroup[]>('GET', '/api/offers?status=pending'),
  /** Opens (or returns) the recruitment interview for an offer group. */
  startInterview: (groupId: string) => call<Recruitment>('POST', `/api/offers/${enc(groupId)}`, { action: 'interview' }),
  /** Every recruitment interview, closed ones included. */
  interviews: () => call<Recruitment[]>('GET', '/api/interviews'),
  /** Rejects one candidate; the WS `interview` event updates state. 409 when it is not open or still answering. */
  rejectCandidate: (id: string, candidate: string, reason?: string) =>
    call<Recruitment>('POST', `/api/interviews/${enc(id)}`, { action: 'reject', candidate, ...(reason ? { reason } : {}) }),
  /** Hires one candidate from its interview; the WS `persona`, `offer` and `interview` events update state. */
  hireCandidate: (id: string, candidate: string) => call<PersonaView>('POST', `/api/interviews/${enc(id)}`, { action: 'hire', candidate }),
  discardOffer: (groupId: string) => call<OfferGroup>('POST', `/api/offers/${enc(groupId)}`, { action: 'discard' }),
  feedback: () => call<FeedbackSession[]>('GET', '/api/feedback'),
  /** Change cards waiting on the developer. */
  proposals: () => call<ChangeProposal[]>('GET', '/api/feedback/proposals?status=pending'),
  /** Opens a feedback session about a persona; 409 (with the server's reason) when one is open, there is no HR, or the persona is HR. */
  startFeedback: (persona: string, text: string) => call<FeedbackSession>('POST', '/api/feedback', { persona, text }),
  /** Applies or drops a change card; the WS `feedback` and `persona` events update state. 409 when it was decided already. */
  decideProposal: (id: string, action: 'apply' | 'drop') => call<ChangeProposal>('POST', `/api/feedback/proposals/${enc(id)}`, { action }),
  scoutingSessions: () => call<ScoutingSession[]>('GET', '/api/scouting'),
  /** Every suggestion card, decided and superseded ones included. */
  cards: () => call<SuggestionCard[]>('GET', '/api/scouting/cards'),
  /** Starts a scouting session for the given personas; rejects with the server's reason (409 when HR, R&D or the AI Engineer is missing, 404 for an unknown persona). */
  startScouting: (personas: string[], request: string, includeSkipped?: boolean) =>
    call<ScoutingSession>('POST', '/api/scouting', includeSkipped ? { personas, request, includeSkipped } : { personas, request }),
  trainingSessions: () => call<TrainingSession[]>('GET', '/api/training'),
  /** Every training and recruit card, decided and superseded ones included. */
  trainingCards: () => call<TrainingCard[]>('GET', '/api/training/cards'),
  /** Starts a training session for one persona; rejects with the server's reason (409 when one is live or HR, R&D or the AI Engineer is missing). */
  startTraining: (persona: string, request: string) => call<TrainingSession>('POST', '/api/training', { persona, request }),
  /** Decides a training or recruit card; the WS `training` event (and `persona` after an apply) updates state. 409 and 404 mean reload; 422 carries why the persona file cannot be edited. */
  decideTraining: (card: string, action: 'apply' | 'drop' | 'recruit' | 'dismiss') =>
    call<TrainingCard>('POST', `/api/training/cards/${enc(card)}`, { action }),
  brainstormSessions: () => call<BrainstormSession[]>('GET', '/api/brainstorms'),
  /** Every brainstorm proposal, line-up and outcome card, decided and superseded ones included. */
  brainstormCards: () => call<BrainstormCard[]>('GET', '/api/brainstorms/cards'),
  /** Starts a brainstorm on a topic, or on an open question in a ticket; rejects with the server's reason (409 when the PO, TechLead or PM is missing). */
  startBrainstorm: (o: { topic: string; context?: string; question?: { ticket: string; message: string } }) => call<BrainstormSession>('POST', '/api/brainstorms', o),
  /** Closes a live brainstorm in any phase. */
  closeBrainstorm: (id: string) => call<BrainstormSession>('POST', `/api/brainstorms/${enc(id)}/close`, {}),
  /** Decides a brainstorm card; the WS `brainstorm` event updates state. 409 and 404 mean reload. */
  decideBrainstorm: (card: string, action: 'start' | 'decline' | 'confirm' | 'accept' | 'drop', o: { members?: string[]; option?: number } = {}) =>
    call<BrainstormCard>('POST', `/api/brainstorms/cards/${enc(card)}`, { action, ...o }),
  /** Adds or skips one suggested skill; the WS `scouting` event (and `persona` after an add) updates state. 409 and 404 mean reload; 422 carries why the persona file cannot be edited. */
  decideItem: (card: string, item: string, action: 'add' | 'skip') =>
    call<SuggestionCard>('POST', `/api/scouting/cards/${enc(card)}/items/${enc(item)}`, { action }),
  /** Every AI Engineer card, decided and superseded ones included. */
  aieCards: () => call<AieCard[]>('GET', '/api/aie/cards'),
  /** Applies or skips one memory or tuning item; the WS `aie`, `agreement`, `settings` and `persona` events update state. 409 and 404 mean reload; 422 carries why the persona file cannot be edited. */
  decideAieItem: (card: string, item: string, action: 'apply' | 'skip') =>
    call<AieCard>('POST', `/api/aie/cards/${enc(card)}/items/${enc(item)}`, { action }),
  /** The org chart: teams with their members, personas with no team, the current gaps. */
  org: () => call<OrgView>('GET', '/api/org'),
  /** Every gap record, resolved ones included (`status=all`; with no status the list leaves resolved ones out). */
  gaps: () => call<GapRecord[]>('GET', '/api/gaps?status=all'),
  /** Every gap card, decided and superseded ones included. */
  gapCards: () => call<GapCard[]>('GET', '/api/gaps/cards'),
  /** Recruits for, retrains for, or dismisses a gap; the WS `gap`, `offer`, `persona` and `org` events update state. 409 and 404 mean reload; 422 carries why the persona file cannot be edited. */
  decideGap: (card: string, action: 'recruit' | 'apply' | 'dismiss') => call<GapCard>('POST', `/api/gaps/cards/${enc(card)}`, { action }),
  /** Knowledge-base file paths a rule may be promoted into. */
  knowledgeFiles: () => call<string[]>('GET', '/api/knowledge-files'),
  /** Promotes an accepted agreement's rule into a knowledge-base file; the WS `agreement` event updates state. 409 when it is no longer accepted. */
  promote: (persona: string, agreement: string, file: string) =>
    call<{ agreement: Agreement; file: string }>('POST', `/api/personas/${enc(persona)}/agreements/${enc(agreement)}/promote`, { file }),
  /** The developer's own choices: the language personas write to them in. */
  preferences: () => call<{ language: string }>('GET', '/api/preferences'),
  /** Sets the language; rejects with the server's reason for a bad name. */
  setPreferences: (language: string) => call<{ language: string }>('PATCH', '/api/preferences', { language }),
  /** The live team settings and their defaults. */
  settings: () => call<TeamSettings & { defaults: TeamSettings }>('GET', '/api/settings'),
  /** The team-wide change log (AI Engineer tuning), newest first. */
  settingsChanges: () => call<Change[]>('GET', '/api/settings/changes'),
  /** One stats record per persona. */
  stats: () => call<PersonaStatsRecord[]>('GET', '/api/stats'),
  health: (w: HealthWindow) => call<HealthView>('GET', `/api/health?window=${w}`),
  /** Observer runs recorded for a ticket key. */
  runs: (key: string) => call<RunSummary[]>('GET', `/api/runs?ticket=${enc(key)}`),
  run: (id: string) => call<RunDetail>('GET', `/api/runs/${enc(id)}`),
  pending: () => call<Agreement[]>('GET', '/api/agreements?status=pending'),
  accepted: (persona: string) => call<Agreement[]>('GET', `/api/personas/${enc(persona)}/agreements`),
  /** Every agreement of a persona, whatever its status: retired and promoted ones included. */
  allAgreements: (persona: string) => call<Agreement[]>('GET', `/api/personas/${enc(persona)}/agreements?status=all`),
  decide: (id: string, decision: 'accepted' | 'rejected') => call<Agreement>('POST', `/api/agreements/${enc(id)}`, { decision }),
};

const RECONNECT_MS = 2000;

/**
 * Opens the event socket and keeps it open, reconnecting every 2 s after a drop.
 * `onOpen` runs on every (re)connect so the caller can refetch what it missed.
 * A reconnect that is refused after the socket had worked means the server restarted with a new
 * token: `onStale` runs and the retry loop stops, because only a page reload gets a valid token.
 * Returns a function that closes the socket for good.
 */
export function connect(onEvent: (e: TeamEvent) => void, onOpen: () => void, onStale: () => void): () => void {
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let everOpened = false;

  const open = (): void => {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${scheme}://${location.host}/ws?token=${enc(token)}`);
    let opened = false;
    ws.onopen = () => {
      opened = true;
      everOpened = true;
      onOpen();
    };
    ws.onmessage = (m) => {
      try {
        onEvent(JSON.parse(String(m.data)) as TeamEvent);
      } catch {
        // Ignore a frame that is not a TeamEvent.
      }
    };
    ws.onclose = () => {
      if (stopped) return;
      if (everOpened && !opened) {
        stopped = true;
        onStale();
        return;
      }
      timer = setTimeout(open, RECONNECT_MS);
    };
  };

  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ws?.close();
  };
}
