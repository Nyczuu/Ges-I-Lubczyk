import type { Agreement } from '../../../src/types.ts';
import { Icon } from './icons.tsx';

export type Decision = 'accepted' | 'rejected';

interface Props {
  agreement: Agreement | undefined;
  /** Shown when the agreement itself is not known (e.g. decided before this page loaded). */
  fallbackRule: string;
  /** Extra line above the rule, e.g. who proposed it (inbox). */
  source?: string;
  onDecide: (id: string, decision: Decision) => void;
}

export function AgreementCard({ agreement, fallbackRule, source, onDecide }: Props) {
  const open = agreement?.status === 'pending';
  const decide = (d: Decision): void => {
    if (agreement && open) onDecide(agreement.id, d);
  };

  return (
    <div
      class="card"
      tabIndex={open ? 0 : undefined}
      aria-label={open ? 'agreement waiting on you, press a to accept or r to reject' : 'agreement'}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === 'a') { e.preventDefault(); decide('accepted'); }
        if (e.key === 'r') { e.preventDefault(); decide('rejected'); }
      }}
    >
      {source && <div class="mono">{source}</div>}
      <div class="rule">{agreement?.rule ?? fallbackRule}</div>
      {agreement && <div class="why">because {agreement.why}</div>}
      {open ? (
        <div class="btns">
          <button type="button" class="b p" onClick={() => decide('accepted')}>
            <Icon name="check" />accept
          </button>
          <button type="button" class="b" onClick={() => decide('rejected')}>
            <Icon name="x" />reject
          </button>
        </div>
      ) : (
        <div class="mono outcome">{agreement?.status ?? 'decided'}</div>
      )}
    </div>
  );
}
