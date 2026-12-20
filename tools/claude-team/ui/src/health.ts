import type { HealthRow, HealthWindow } from '../../src/types.ts';
import { brainstormCardPersona, pendingAie, pendingBrainstorm, pendingCards, pendingGaps, pendingOffers, pendingProposals, pendingTraining, type PersonaView, type UiState } from './state.ts';

/** One line of the health view's NEEDS YOU queue: an HR or AI card waiting on the developer. */
export interface QueueLine {
  kind: 'aie' | 'skills' | 'gap' | 'offer' | 'change' | 'training' | 'brainstorm';
  id: string;
  key: string;
  /** The persona the card is about, when it names one. */
  persona?: string;
  text: string;
  /** Where `o` takes the developer: the channel holding the card. */
  channel: string;
  at: string;
  /** AIE cards only: the ids of the items still pending. */
  pendingItems?: string[];
}

export type HealthAction =
  | { type: 'move'; to: number }
  | { type: 'toggle' }
  | { type: 'window'; window: HealthWindow }
  | { type: 'aie'; action: 'apply' | 'skip'; card: string; item: string }
  | { type: 'many'; count: number }
  | { type: 'open'; channel: string }
  | { type: 'profile'; persona: string }
  | { type: 'review'; persona: string };

/** Every HR and AI card waiting on the developer, newest first. */
export function healthQueue(s: UiState): QueueLine[] {
  const lines: QueueLine[] = [
    ...pendingAie(s).map((c): QueueLine => {
      const persona = c.persona ?? c.items.map((i) => ('persona' in i ? i.persona : undefined)).find((p) => p !== undefined);
      return {
        kind: 'aie', id: c.id, key: c.key, ...(persona ? { persona } : {}), text: `${c.kind} · ${c.evidence}`, channel: c.channel, at: c.at,
        pendingItems: c.items.filter((i) => i.status === 'pending').map((i) => i.id),
      };
    }),
    ...pendingCards(s).map((c): QueueLine => {
      const waiting = c.items.filter((i) => i.status === 'pending').length;
      return { kind: 'skills', id: c.id, key: s.scouting[c.session]?.key ?? c.session, persona: c.persona, text: `${waiting} of ${c.items.length} suggestions pending`, channel: c.session, at: c.at };
    }),
    ...pendingGaps(s).map((c): QueueLine => ({
      kind: 'gap', id: c.id, key: c.key, ...(c.persona ? { persona: c.persona } : {}), text: `${c.proposal} ${c.role}: ${c.why}`, channel: c.channel, at: c.at,
    })),
    ...pendingOffers(s).map((g): QueueLine => ({
      kind: 'offer', id: g.id, key: g.candidates[0]?.draft.role ?? 'hire', text: `${g.candidates.length} candidates: ${g.request}`, channel: g.channel, at: g.at,
    })),
    ...pendingProposals(s).map((p): QueueLine => {
      const fb = s.feedback[p.session];
      return { kind: 'change', id: p.id, key: fb?.key ?? p.session, ...(fb ? { persona: fb.persona } : {}), text: `change card: ${p.situation}`, channel: p.session, at: p.at };
    }),
    ...pendingTraining(s).map((c): QueueLine => ({
      kind: 'training', id: c.id, key: s.training[c.session]?.key ?? c.session, persona: c.persona,
      text: c.kind === 'recruit' ? `recruit instead: ${c.reason ?? ''}` : `training: ${(c.duties ?? '').slice(0, 80)}`,
      channel: c.session, at: c.at,
    })),
    ...pendingBrainstorm(s).map((c): QueueLine => {
      const persona = brainstormCardPersona(s, c);
      const session = c.session ? s.brainstorms[c.session] : undefined;
      const text = c.kind === 'proposal' ? `proposal: ${(c.topic ?? '').slice(0, 80)}`
        : c.kind === 'lineup' ? `line-up: ${(c.members ?? []).join(', ')}`
        : `outcome: ${(c.summary ?? '').slice(0, 80)}`;
      return { kind: 'brainstorm', id: c.id, key: session?.key ?? 'proposal', ...(persona ? { persona } : {}), text, channel: c.channel, at: c.at };
    }),
  ];
  return lines.sort((a, b) => b.at.localeCompare(a.at));
}

interface KeyContext {
  /** Index over the queue lines, then the table rows. */
  cursor: number;
  lines: number;
  rows: number;
  onQueue: QueueLine | null;
  onRow: HealthRow | null;
}

const WINDOWS: Record<string, HealthWindow> = { 1: '7d', 2: '30d', 3: 'all' };

/**
 * What a key does in the health view; null when it does nothing there, the developer is typing, or the key is the
 * second half of a `g` chord (`chord`), which belongs to the view switcher.
 */
export function healthKey(e: { key: string; typing: boolean; ctrl: boolean; chord?: boolean; repeat?: boolean }, c: KeyContext): HealthAction | null {
  if (e.typing || e.ctrl || e.chord) return null;
  const k = e.key === 'Enter' ? 'Enter' : e.key.toLowerCase();
  // A held key repeats: moving may repeat, acting must not (a held `a` would decide the next card unseen).
  if (e.repeat && (k === 'a' || k === 's' || k === 'r' || k === 'o')) return null;
  const last = c.lines + c.rows - 1;
  if (k === 'j' || k === 'k') return last < 0 ? null : { type: 'move', to: Math.max(0, Math.min(last, c.cursor + (k === 'j' ? 1 : -1))) };
  if (WINDOWS[k]) return { type: 'window', window: WINDOWS[k]! };
  if (k === 'Enter') return c.onRow ? { type: 'toggle' } : null;
  if (k === 'a' || k === 's') {
    const items = c.onQueue?.kind === 'aie' ? c.onQueue.pendingItems ?? [] : null;
    if (!items || items.length === 0) return null;
    if (items.length > 1) return { type: 'many', count: items.length };
    return { type: 'aie', action: k === 'a' ? 'apply' : 'skip', card: c.onQueue!.id, item: items[0]! };
  }
  if (k === 'o') {
    if (c.onQueue) return { type: 'open', channel: c.onQueue.channel };
    if (c.onRow) return { type: 'open', channel: `dm-${c.onRow.persona}` };
    return null;
  }
  if (k === 'p' && c.onRow) return { type: 'profile', persona: c.onRow.persona };
  if (k === 'r' && c.onRow) return { type: 'review', persona: c.onRow.persona };
  return null;
}

/**
 * Where the cursor is: the index of its item (`q:<line id>` or `r:<persona>`) among `keys`, so it follows the item when
 * lines arrive or leave; when the item is gone, the old index clamped to the list.
 */
export function cursorIndex(keys: string[], key: string, fallback: number): number {
  const i = keys.indexOf(key);
  if (i >= 0) return i;
  return keys.length === 0 ? 0 : Math.max(0, Math.min(keys.length - 1, fallback));
}

/** What `r` sends the AI Engineer. */
export function reviewText(persona: string): string {
  return `Review @${persona}: memory (agreements) and tuning (stats in Team Health).`;
}

/** The team's AI Engineer, who runs memory and tuning reviews. */
export function aiEngineer(personas: PersonaView[]): PersonaView | undefined {
  return personas.find((p) => p.role === 'AI Engineer');
}

/** `$0.42`, or `--` when there is no value. */
export function usd(v: number | null): string {
  return v === null ? '--' : `$${v.toFixed(2)}`;
}

const BARS = '▁▂▃▄▅▆▇█';

/** A one-line sparkline, scaled to the largest value; all zero is a flat baseline. */
export function sparkline(values: number[]): string {
  const max = Math.max(0, ...values);
  return values.map((v) => (max === 0 ? BARS[0] : BARS[Math.min(BARS.length - 1, Math.round((v / max) * (BARS.length - 1)))])).join('');
}

/** `2d` style age of an ISO time, `--` when there is none. */
export function age(iso: string | null, now: number = Date.now()): string {
  if (!iso) return '--';
  const ms = Math.max(0, now - Date.parse(iso));
  const h = Math.floor(ms / 3600000);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** The id of the message in the line's channel that carries its card, for `o` to scroll to; '' when it is not loaded. */
export function cardMessageId(s: Pick<UiState, 'messages'>, line: QueueLine): string {
  const field = { aie: 'aieCardId', skills: 'cardId', gap: 'gapCardId', offer: 'offerGroup', change: 'proposalId', training: 'trainingCardId', brainstorm: 'brainstormCardId' } as const;
  const key = field[line.kind];
  return (s.messages[line.channel] ?? []).find((m) => m[key] === line.id)?.id ?? '';
}
