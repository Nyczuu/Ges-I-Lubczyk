import { useState } from 'preact/hooks';
import type { ChangeProposal } from '../../../src/types.ts';
import type { PersonaView } from '../state.ts';
import { Icon } from './icons.tsx';

export type ProposalAction = 'apply' | 'drop';

interface Props {
  /** The card the message points at; undefined until the cards have loaded. */
  proposal: ChangeProposal | undefined;
  /** True once the first load finished: a card still missing then is decided and gone from the pending list. */
  loaded: boolean;
  /** The persona the feedback is about; its current values are the old side of each knob. */
  subject: PersonaView | undefined;
  /** Session key shown above the card, e.g. `FB-001`. */
  source?: string;
  onDecide: (id: string, action: ProposalAction) => void | Promise<void>;
  /** Focuses the composer of the session channel, to reply to HR with changes. */
  onEdit: () => void;
}

/** `field: old → new` for each knob the card sets; old is the persona's value now, not when the card was written. */
export function knobDiffs(proposal: ChangeProposal, subject: PersonaView | undefined): { field: string; from: string; to: string }[] {
  const out: { field: string; from: string; to: string }[] = [];
  const edit = proposal.edit;
  if (!edit) return out;
  if (edit.model !== undefined) out.push({ field: 'model', from: subject?.model ?? '?', to: edit.model });
  if (edit.effort !== undefined) out.push({ field: 'effort', from: subject?.effort ?? '?', to: edit.effort });
  for (const [k, v] of Object.entries(edit.traits ?? {})) {
    const now = subject?.traits[k as keyof PersonaView['traits']];
    out.push({ field: k, from: now === undefined ? '?' : String(now), to: String(v) });
  }
  return out;
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class="v">{value}</span>
    </div>
  );
}

/** HR's change card from a feedback session. Every value is persona-written: rendered as text nodes only. */
export function ChangeCard({ proposal, loaded, subject, source, onDecide, onEdit }: Props) {
  const [busy, setBusy] = useState(false);
  if (!proposal) return <div class="card" aria-label="change card"><div class="why">{loaded ? 'change card closed' : 'change card loading…'}</div></div>;
  const open = proposal.status === 'pending';
  // One decision at a time per card: set before the call, cleared after.
  const decide = async (action: ProposalAction): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDecide(proposal.id, action);
    } finally {
      setBusy(false);
    }
  };
  const diffs = knobDiffs(proposal, subject);
  return (
    <div class="card change" aria-label={open ? 'change card waiting on you' : 'change card'}>
      {source && <div class="mono">{source}</div>}
      <Line label="situation" value={proposal.situation} />
      <Line label="behaviour" value={proposal.behaviour} />
      <Line label="impact" value={proposal.impact} />
      {diffs.length > 0 && (
        <ul class="diffs mono">
          {diffs.map((d) => <li key={d.field}>{d.field}: {d.from} → {d.to}</li>)}
        </ul>
      )}
      {proposal.character !== undefined && (
        <div class="textdiff">
          <div class="mono">character</div>
          <div class="old">{subject?.character ?? ''}</div>
          <div class="new">{proposal.character}</div>
        </div>
      )}
      {proposal.duties !== undefined && (
        <div class="textdiff">
          <div class="mono">duties</div>
          <div class="old">{subject?.duties ?? ''}</div>
          <div class="new">{proposal.duties}</div>
        </div>
      )}
      {proposal.agreement && (
        <div class="agr">
          <div class="mono">agreement</div>
          <div class="rule">{proposal.agreement.rule}</div>
          <div class="why">because {proposal.agreement.why}</div>
        </div>
      )}
      {open ? (
        <div class="btns">
          <button type="button" class="b p" disabled={busy} onClick={() => void decide('apply')}><Icon name="check" />apply</button>
          <button type="button" class="b" onClick={onEdit}>edit</button>
          <button type="button" class="b" disabled={busy} onClick={() => void decide('drop')}><Icon name="x" />drop</button>
        </div>
      ) : (
        <div class="mono outcome">{proposal.status === 'applied' ? 'applied' : proposal.status === 'dropped' ? 'dropped' : 'superseded'}</div>
      )}
    </div>
  );
}
