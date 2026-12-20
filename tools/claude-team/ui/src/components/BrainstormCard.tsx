import { useState } from 'preact/hooks';
import type { BrainstormCard as Card, BrainstormSession } from '../../../src/types.ts';
import { Icon } from './icons.tsx';

export type BrainstormAction = 'start' | 'decline' | 'confirm' | 'accept' | 'drop';
export type BrainstormDecide = (cardId: string, action: BrainstormAction, o?: { members?: string[]; option?: number }) => void | Promise<void>;

/** Extra members a lead may bring besides itself and the TechLead (`BRAINSTORM_MAX_EXTRA` on the backend). */
const MAX_EXTRA = 4;

interface Props {
  /** The card the message points at; undefined until the cards have loaded. */
  card: Card | undefined;
  /** True once the first load finished: a card still missing then is decided and gone. */
  loaded: boolean;
  /** The card's session, for the lead and the TechLead of a line-up and the key above the card. */
  session?: BrainstormSession;
  /** Every persona, for the line-up checkboxes and supporter names. */
  people: { id: string; name: string }[];
  onDecide: BrainstormDecide;
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class="v">{value}</span>
    </div>
  );
}

/** A brainstorm proposal, line-up or outcome card. Every value is persona-written: rendered as text nodes only. */
export function BrainstormCard({ card, loaded, session, people, onDecide }: Props) {
  const [busy, setBusy] = useState(false);
  const [extra, setExtra] = useState<string[] | null>(null);
  const [option, setOption] = useState<number | null>(null);
  if (!card) {
    return (
      <div class="card" aria-label="brainstorm card">
        <div class="why">{loaded ? 'decided' : 'card loading…'}</div>
      </div>
    );
  }
  const nameOf = (id: string): string => people.find((p) => p.id === id)?.name ?? id;
  const live = card.status === 'pending';
  // One decision at a time per card: set before the call, cleared after.
  const decide = async (action: BrainstormAction, o?: { members?: string[]; option?: number }): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDecide(card.id, action, o);
    } finally {
      setBusy(false);
    }
  };
  const label = `brainstorm ${card.kind}${live ? ' waiting on you' : ''}`;

  if (card.kind === 'proposal') {
    return (
      <div class="card bscard" aria-label={label}>
        <div class="why">brainstorm proposed by {nameOf(card.by ?? '')}</div>
        <Line label="topic" value={card.topic ?? ''} />
        <Line label="why" value={card.why ?? ''} />
        {card.suggested && card.suggested.length > 0 && <Line label="suggested" value={card.suggested.map(nameOf).join(', ')} />}
        {live ? (
          <div class="btns">
            <button type="button" class="b p" disabled={busy} onClick={() => void decide('start')}><Icon name="play" />start</button>
            <button type="button" class="b" disabled={busy} onClick={() => void decide('decline')}><Icon name="x" />decline</button>
          </div>
        ) : (
          <div class="mono outcome">{card.status}</div>
        )}
      </div>
    );
  }

  if (card.kind === 'lineup') {
    const fixed = session ? [session.lead, session.techLead] : (card.members ?? []).slice(0, 2);
    const chosen = extra ?? (card.members ?? []).filter((id) => !fixed.includes(id));
    const toggle = (id: string): void => {
      setExtra(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
    };
    return (
      <div class="card bscard" aria-label={label}>
        {session && <div class="mono">{session.key}</div>}
        <div class="why">line-up</div>
        <Line label="why" value={card.why ?? ''} />
        {live ? (
          <>
            <ul class="plain lineup" aria-label="members">
              {people.map((p) => {
                const isFixed = fixed.includes(p.id);
                const on = isFixed || chosen.includes(p.id);
                const full = !on && chosen.length >= MAX_EXTRA;
                return (
                  <li key={p.id}>
                    <label>
                      <input type="checkbox" checked={on} disabled={isFixed || full || busy} onChange={() => toggle(p.id)} />
                      {p.name}{isFixed ? ' (always)' : ''}
                    </label>
                  </li>
                );
              })}
            </ul>
            <div class="btns">
              <button type="button" class="b p" disabled={busy} onClick={() => void decide('confirm', extra ? { members: chosen } : undefined)}>
                <Icon name="check" />confirm
              </button>
            </div>
          </>
        ) : (
          <>
            <Line label="members" value={(card.members ?? []).map(nameOf).join(', ')} />
            <div class="mono outcome">{card.status}</div>
          </>
        )}
      </div>
    );
  }

  const options = card.options ?? [];
  const picked = option ?? card.chosen ?? card.recommended ?? 0;
  return (
    <div class="card bscard" aria-label={label}>
      {session && <div class="mono">{session.key}</div>}
      <div class="why">outcome{card.consensus === false ? ' · no consensus' : ''}</div>
      <Line label="summary" value={card.summary ?? ''} />
      <ol class="plain options" aria-label="options">
        {options.map((o, i) => (
          <li key={i} class={i === picked ? 'on' : undefined}>
            <label>
              {live && <input type="radio" name={`bs-${card.id}`} checked={i === picked} disabled={busy} onChange={() => setOption(i)} />}
              <strong>{o.title}</strong>{i === card.recommended ? ' ★ recommended' : ''}
            </label>
            <div>{o.description}</div>
            <div class="note">pros: {o.pros}</div>
            <div class="note">cons: {o.cons}</div>
            <div class="note">supporters: {o.supporters.length > 0 ? o.supporters.map(nameOf).join(', ') : 'none'}</div>
          </li>
        ))}
      </ol>
      <Line label="why" value={card.recommendWhy ?? ''} />
      {card.consensus === false && <Line label="dissent" value={card.dissent ?? ''} />}
      {live ? (
        <>
          <div class="btns">
            <button type="button" class="b p" disabled={busy} onClick={() => void decide('accept', { option: picked })}><Icon name="check" />accept</button>
            <button type="button" class="b" disabled={busy} onClick={() => void decide('drop')}><Icon name="x" />drop</button>
          </div>
          {session && <div class="mono">reply to {nameOf(session.lead)} to ask for changes</div>}
        </>
      ) : (
        <div class="mono outcome">{card.status}{card.status === 'accepted' && card.chosen !== undefined ? `: ${options[card.chosen]?.title ?? ''}` : ''}</div>
      )}
    </div>
  );
}
