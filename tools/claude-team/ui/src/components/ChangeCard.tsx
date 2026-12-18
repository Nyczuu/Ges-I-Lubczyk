import { useState } from 'preact/hooks';
import type { ChangeProposal } from '../../../src/types.ts';
import { proposalRows, type PersonaView } from '../state.ts';
import { Icon } from './icons.tsx';

export type ProposalAction = 'apply' | 'drop';

interface Props {
  /** The card the message points at; undefined until the cards have loaded. */
  proposal: ChangeProposal | undefined;
  /** True once the first load finished: a card still missing then is decided and gone from the pending list. */
  loaded: boolean;
  /** The persona the feedback is about; its current values are the old side of each knob. */
  subject: PersonaView | undefined;
  /** The session's outcome (`applied`, `dropped`, `closed (no change)`) shown when the card itself is not known. */
  outcome?: string;
  /** Session key shown above the card, e.g. `FB-001`. */
  source?: string;
  onDecide: (id: string, action: ProposalAction) => void | Promise<void>;
  /** Focuses the composer of the session channel, to reply to HR with changes. */
  onEdit: () => void;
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
export function ChangeCard({ proposal, loaded, subject, outcome, source, onDecide, onEdit }: Props) {
  const [busy, setBusy] = useState(false);
  if (!proposal) {
    return (
      <div class="card" aria-label="change card">
        {outcome ? <div class="mono outcome">{outcome}</div> : <div class="why">{loaded ? 'change card closed' : 'change card loading…'}</div>}
      </div>
    );
  }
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
  const rows = proposalRows(proposal, subject, !open);
  return (
    <div class="card change" aria-label={open ? 'change card waiting on you' : 'change card'}>
      {source && <div class="mono">{source}</div>}
      <Line label="situation" value={proposal.situation} />
      <Line label="behaviour" value={proposal.behaviour} />
      <Line label="impact" value={proposal.impact} />
      {rows.knobs.length > 0 && (
        <ul class="diffs mono">
          {rows.knobs.map((d) => (
            <li key={d.field}>
              {d.from === undefined ? `${d.field} → ${d.to}` : d.already ? `${d.field}: ${d.from} (already)` : `${d.field}: ${d.from} → ${d.to}`}
            </li>
          ))}
        </ul>
      )}
      {rows.texts.map((t) => (
        <div key={t.field} class="textdiff">
          <div class="mono">{t.field}{t.already ? ' (already matches)' : ''}</div>
          {t.old !== undefined && !t.already && <div class="old">{t.old}</div>}
          <div class="new">{t.new}</div>
        </div>
      ))}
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
