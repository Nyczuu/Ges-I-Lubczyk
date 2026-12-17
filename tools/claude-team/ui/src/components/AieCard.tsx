import { useState } from 'preact/hooks';
import type { AieCard as Card, Agreement, MemoryItem, TuningItem } from '../../../src/types.ts';
import { aieItemOutcome, aieWhyLabel, mergedRules, promoteLine, tuningRow, type PersonaView } from '../state.ts';
import { Icon } from './icons.tsx';

export type AieAction = 'apply' | 'skip';

interface Props {
  /** The card the message points at; undefined until the cards have loaded. */
  card: Card | undefined;
  /** True once the first load finished: a card still missing then is decided and gone from the pending list. */
  loaded: boolean;
  personas: PersonaView[];
  /** Every agreement the UI has seen, retired ones included: a merge item shows the rules it folds together. */
  agreements: Record<string, Agreement>;
  onDecide: (cardId: string, itemId: string, action: AieAction) => void | Promise<void>;
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class="v">{value}</span>
    </div>
  );
}

function Rule({ id, agreements }: { id: string; agreements: Record<string, Agreement> }) {
  const [r] = mergedRules(agreements, [id]);
  const gone = r!.status !== undefined && r!.status !== 'accepted';
  return (
    <div class={`rule${gone ? ' dim' : ''}`}>
      {r!.rule ?? '(rule not loaded)'}
      {gone && <span class="mono"> · {r!.status}</span>}
    </div>
  );
}

function MemoryBody({ item, persona, agreements, personas }: { item: MemoryItem; persona: string; agreements: Record<string, Agreement>; personas: PersonaView[] }) {
  if (item.action === 'merge') {
    return (
      <>
        <div class="mono">merge</div>
        <ul class="merged">
          {item.agreements.map((id) => <li key={id}><Rule id={id} agreements={agreements} /></li>)}
        </ul>
        <Line label="into" value={item.rule} />
      </>
    );
  }
  if (item.action === 'retire') {
    return (
      <>
        <div class="mono">retire</div>
        <Rule id={item.agreement} agreements={agreements} />
      </>
    );
  }
  // The line as it will land: the agreement's own rule and why, not the item's why (the reason to promote).
  const line = promoteLine(item, persona, agreements, personas, new Date().toISOString());
  return (
    <>
      <div class="mono">promote</div>
      <Rule id={item.agreement} agreements={agreements} />
      <Line label="into" value={item.file} />
      {line !== undefined && <Line label="lands as" value={line} />}
    </>
  );
}

function List({ label, items, was }: { label: string; items: string[]; was: string[] }) {
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class="v">
        {items.length === 0 ? '(none)' : <ul class="plain">{items.map((x, i) => <li key={`${i}-${x}`}>{x}</li>)}</ul>}
        <span class="mono dim">was: {was.length === 0 ? '(none)' : was.join(' · ')}</span>
      </span>
    </div>
  );
}

function TuningBody({ item, nameOf }: { item: TuningItem; nameOf: (id: string) => string }) {
  const row = tuningRow(item);
  const scope = row.scope === 'team' ? '' : `${nameOf(row.scope)} · `;
  if (row.lists) {
    return (
      <>
        <div class="rule">{scope}{row.key}</div>
        <List label="keep" items={row.keep} was={row.wasKeep} />
        <List label="drop" items={row.drop} was={row.wasDrop} />
      </>
    );
  }
  return <div class="rule"><b>{scope}{row.key}</b>: <span class="mono">{row.from} → {row.to}</span></div>;
}

function Row({ item, persona, live, busy, personas, agreements, onDecide }: {
  item: MemoryItem | TuningItem; persona: string; live: boolean; busy: boolean; personas: PersonaView[]; agreements: Record<string, Agreement>; onDecide: (action: AieAction) => void;
}) {
  const nameOf = (id: string): string => personas.find((p) => p.id === id)?.name ?? id;
  return (
    <li class="item" aria-label={`item ${item.id}`}>
      {'target' in item ? <TuningBody item={item} nameOf={nameOf} /> : <MemoryBody item={item} persona={persona} agreements={agreements} personas={personas} />}
      <Line label={aieWhyLabel(item)} value={item.why} />
      {item.status === 'pending' && live ? (
        <div class="btns">
          <button type="button" class="b p" disabled={busy} onClick={() => onDecide('apply')}><Icon name="check" />apply</button>
          <button type="button" class="b" disabled={busy} onClick={() => onDecide('skip')}><Icon name="x" />skip</button>
        </div>
      ) : (
        aieItemOutcome(item) !== undefined && <div class="mono outcome">{aieItemOutcome(item)}</div>
      )}
    </li>
  );
}

/** The AI Engineer's memory or tuning card. Every value is persona-written: rendered as text nodes only. */
export function AieCard({ card, loaded, personas, agreements, onDecide }: Props) {
  const [busy, setBusy] = useState(false);
  if (!card) {
    return (
      <div class="card" aria-label="ai engineer card">
        <div class="why">{loaded ? 'decided' : 'card loading…'}</div>
      </div>
    );
  }
  const live = card.status === 'pending';
  const open = live && card.items.some((i) => i.status === 'pending');
  // One decision at a time per card: set before the call, cleared after.
  const decide = async (itemId: string, action: AieAction): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDecide(card.id, itemId, action);
    } finally {
      setBusy(false);
    }
  };
  const subject = card.persona ? personas.find((p) => p.id === card.persona)?.name ?? card.persona : '';
  return (
    <div class="card suggest aie" aria-label={open ? `${card.kind} card waiting on you` : `${card.kind} card`}>
      <div class="mono">{card.key}{subject && ` · ${subject}`}</div>
      <div class="why">{card.kind === 'memory' ? 'memory cleanup' : 'tuning'}</div>
      <Line label="evidence" value={card.evidence} />
      <ul class="items">
        {card.items.map((i) => <Row key={i.id} item={i} persona={card.persona ?? ''} live={live} busy={busy} personas={personas} agreements={agreements} onDecide={(action) => void decide(i.id, action)} />)}
      </ul>
      {card.status === 'superseded' && <div class="mono outcome">superseded</div>}
    </div>
  );
}
