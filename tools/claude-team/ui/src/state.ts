// UI state and its reducer. No JSX and no DOM access: test/ui-state.test.ts imports this under node --test.
import type { Agreement, Message, Persona, TeamEvent, Ticket } from '../../src/types.ts';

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
    tickets: Ticket[]; questions: Message[];
  }
  | { type: 'pending'; pending: Agreement[] }
  | { type: 'open'; channel: string }
  | { type: 'feed'; channel: string };

export function initialState(): UiState {
  return {
    personas: [], messages: {}, status: {}, activity: {}, pending: [], agreements: {}, unread: {}, open: '',
    tickets: {}, questions: [], feed: {},
  };
}

/** Timeline shows typed messages only; transcript adds tool activity. */
const TIMELINE: ReadonlySet<Message['kind']> = new Set(['team', 'text', 'system', 'status']);

export function feedMode(s: UiState, channel: string): FeedMode {
  return s.feed[channel] ?? 'timeline';
}

export function visibleMessages(list: Message[], mode: FeedMode): Message[] {
  return mode === 'transcript' ? list : list.filter((m) => TIMELINE.has(m.kind));
}

/** A typed question addressed to the developer. */
export function isQuestionToYou(m: Message): boolean {
  return m.kind === 'team' && m.type === 'question' && m.to === 'you';
}

/** The system's turn-cap question; answered only through the cap API. */
export function isCapCard(m: Message): boolean {
  return isQuestionToYou(m) && m.author === 'system';
}

/** True when the ticket has an open question to the developer or is stopped (its cap reached or stopped by you). */
export function waitsOnYou(s: UiState, ticketId: string): boolean {
  return s.tickets[ticketId]?.status === 'stopped' || s.questions.some((q) => q.channel === ticketId);
}

const MIRROR = / asks you in ([A-Za-z][A-Za-z0-9]*-\d{3,}): /;

/** The ticket a PM-channel mirror line (`<name> asks you in <KEY>: ...`) points at, if any. */
export function mirrorTicket(m: Message, tickets: Record<string, Ticket>): Ticket | undefined {
  if (m.kind !== 'status' || m.author !== 'system' || !m.channel.startsWith('dm-')) return undefined;
  const key = MIRROR.exec(m.text)?.[1];
  return key ? Object.values(tickets).find((t) => t.key === key) : undefined;
}

/** Drops every question some message in `messages` replies to. */
function stillOpen(questions: Message[], messages: Record<string, Message[]>): Message[] {
  return questions.filter((q) => !(messages[q.channel] ?? []).some((m) => m.replyTo === q.id));
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function byId(list: Agreement[]): Record<string, Agreement> {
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
        agreements: { ...s.agreements, ...byId(e.accepted), ...byId(e.pending) },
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
      let questions = m.replyTo ? s.questions.filter((q) => q.id !== m.replyTo) : s.questions;
      if (isQuestionToYou(m) && !list.some((x) => x.replyTo === m.id)) questions = [...questions, m];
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
    case 'feed':
      return { ...s, feed: { ...s.feed, [e.channel]: feedMode(s, e.channel) === 'timeline' ? 'transcript' : 'timeline' } };
  }
}

/** `HH:MM` in the local time zone, or '' for an unparsable timestamp. */
export function time(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}
