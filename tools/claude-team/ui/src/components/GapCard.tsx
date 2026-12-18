import { useState } from 'preact/hooks';
import type { GapCard as Card, GapRecord } from '../../../src/types.ts';
import { Icon } from './icons.tsx';

export type GapAction = 'recruit' | 'apply' | 'dismiss';

interface Props {
  /** The card the message points at; undefined until the cards have loaded. */
  card: Card | undefined;
  /** True once the first load finished: a card still missing then is gone. */
  loaded: boolean;
  /** The record the card answers; undefined while the gap data is not loaded, then only its id shows. */
  gap: GapRecord | undefined;
  /** Persona id -> name, for the retrained persona. */
  nameOf: (id: string) => string;
  onDecide: (cardId: string, action: GapAction) => void | Promise<void>;
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class="v">{value}</span>
    </div>
  );
}

/** HR's answer to a gap: hire or retrain. Every value is persona-written: rendered as text nodes only. */
export function GapCard({ card, loaded, gap, nameOf, onDecide }: Props) {
  const [busy, setBusy] = useState(false);
  if (!card) {
    return (
      <div class="card" aria-label="gap card">
        <div class="why">{loaded ? 'gone' : 'card loading…'}</div>
      </div>
    );
  }
  const live = card.status === 'pending';
  // One decision at a time per card: set before the call, cleared after.
  const decide = async (action: GapAction): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDecide(card.id, action);
    } finally {
      setBusy(false);
    }
  };
  const hire = card.proposal === 'hire';
  return (
    <div class="card suggest gapcard" aria-label={live ? 'gap card waiting on you' : 'gap card'}>
      <div class="mono">{card.key} · {card.gap}{gap ? ` · ${gap.detail}` : ''}</div>
      <div class="why">{hire ? 'hire' : 'retrain'}</div>
      <Line label="role" value={card.role} />
      <Line label="team" value={card.team || '(none)'} />
      {card.specialty !== undefined && <Line label="specialty" value={card.specialty} />}
      {card.persona !== undefined && <Line label="persona" value={nameOf(card.persona)} />}
      <div class="fld">
        <span class="k">uses</span>
        <span class="v">
          {card.uses.length === 0 ? '(none)' : (
            <ul class="plain">
              {card.uses.map((u, i) => <li key={`${i}-${u.entry}`}><span class="mono">{u.entry}</span> — {u.reason}</li>)}
            </ul>
          )}
        </span>
      </div>
      <Line label="why" value={card.why} />
      {live ? (
        <div class="btns">
          {hire
            ? <button type="button" class="b p" disabled={busy} onClick={() => void decide('recruit')}><Icon name="check" />recruit</button>
            : <button type="button" class="b p" disabled={busy} onClick={() => void decide('apply')}><Icon name="check" />apply</button>}
          <button type="button" class="b" disabled={busy} onClick={() => void decide('dismiss')}><Icon name="x" />dismiss</button>
        </div>
      ) : (
        <div class="mono outcome">{card.status}{card.offerGroup !== undefined && ` · offer ${card.offerGroup}`}</div>
      )}
    </div>
  );
}
