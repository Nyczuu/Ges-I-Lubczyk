import { useState } from 'preact/hooks';
import type { TrainingCard as Card } from '../../../src/types.ts';
import { SkillRow } from './SuggestionCard.tsx';
import { Icon } from './icons.tsx';

export type TrainingAction = 'apply' | 'drop' | 'recruit' | 'dismiss';

interface Props {
  /** The card the message points at; undefined until the cards have loaded. */
  card: Card | undefined;
  /** True once the first load finished: a card still missing then is decided and gone. */
  loaded: boolean;
  /** The trained persona's name. */
  subject: string;
  /** Persona id -> name, for the lead who judged fit. */
  nameOf: (id: string) => string;
  /** Session key shown above the card, e.g. `TR-001`. */
  source?: string;
  onDecide: (cardId: string, action: TrainingAction) => void | Promise<void>;
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class="v">{value}</span>
    </div>
  );
}

/** HR's training card, or its recruit-instead card. Every value is persona-written: rendered as text nodes only. */
export function TrainingCard({ card, loaded, subject, nameOf, source, onDecide }: Props) {
  const [busy, setBusy] = useState(false);
  if (!card) {
    return (
      <div class="card" aria-label="training card">
        <div class="why">{loaded ? 'decided' : 'card loading…'}</div>
      </div>
    );
  }
  const live = card.status === 'pending';
  // One decision at a time per card: set before the call, cleared after.
  const decide = async (action: TrainingAction): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDecide(card.id, action);
    } finally {
      setBusy(false);
    }
  };
  const recruit = card.kind === 'recruit';
  const u = card.usage;
  return (
    <div class="card suggest trcard" aria-label={live ? `${recruit ? 'recruit' : 'training'} card waiting on you` : `${recruit ? 'recruit' : 'training'} card`}>
      {source && <div class="mono">{source}</div>}
      <div class="why">{recruit ? `recruit instead of training ${subject}` : `training ${subject}`}</div>
      {recruit ? (
        <>
          <Line label="role" value={card.role ?? ''} />
          <Line label="team" value={card.team ?? ''} />
          {card.specialty !== undefined && <Line label="specialty" value={card.specialty} />}
          <Line label="why" value={card.reason ?? ''} />
        </>
      ) : (
        <>
          <Line label="function" value={card.duties ?? ''} />
          {card.skills && card.skills.length > 0 && (
            <ul class="items">{card.skills.map((i) => <SkillRow key={i.id} item={i} />)}</ul>
          )}
          {card.tools && card.tools.length > 0 && (
            <div class="tools" aria-label="new tools">
              <div class="k">new tools</div>
              <ul class="plain">
                {card.tools.map((t) => (
                  <li key={t.tool}>
                    <code>{t.tool}</code> — {t.why}
                    <div class="note">AI Engineer: {t.review}</div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {card.specialty !== undefined && <Line label="specialty" value={card.specialty} />}
          <Line
            label="fit"
            value={card.fit
              ? `${nameOf(card.fit.by)}: ${card.fit.verdict} — ${card.fit.reason}`
              : 'no separate team lead; applying confirms the function fits'}
          />
          <Line label="extension" value={card.extension ?? ''} />
          {u && (
            <div class="mono usage">uses {u.uses}/10 · tools {u.tools}/16 (+{u.toolsAdded}) · duties {u.duties}/1500</div>
          )}
        </>
      )}
      {live ? (
        <div class="btns">
          {recruit ? (
            <>
              <button type="button" class="b p" disabled={busy} onClick={() => void decide('recruit')}><Icon name="check" />recruit</button>
              <button type="button" class="b" disabled={busy} onClick={() => void decide('dismiss')}><Icon name="x" />dismiss</button>
            </>
          ) : (
            <>
              <button type="button" class="b p" disabled={busy} onClick={() => void decide('apply')}><Icon name="check" />apply</button>
              <button type="button" class="b" disabled={busy} onClick={() => void decide('drop')}><Icon name="x" />drop</button>
            </>
          )}
        </div>
      ) : (
        <div class="mono outcome">{card.status}</div>
      )}
    </div>
  );
}
