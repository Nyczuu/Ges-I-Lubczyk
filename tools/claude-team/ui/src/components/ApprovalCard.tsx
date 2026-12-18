import type { Approval } from '../../../src/types.ts';
import { Icon } from './icons.tsx';

export type ApprovalDecision = 'approved' | 'denied';

interface Props {
  approval: Approval | undefined;
  /** Shown when the approval itself is not known (e.g. decided before this page loaded). */
  fallbackText: string;
  /** Extra line above the tool, e.g. who asks (inbox). */
  source?: string;
  onDecide: (id: string, decision: ApprovalDecision) => void;
}

/** A tool approval request. The tool and the why are persona-written: rendered as text nodes only. */
export function ApprovalCard({ approval, fallbackText, source, onDecide }: Props) {
  const open = approval?.status === 'pending';
  const decide = (d: ApprovalDecision): void => {
    if (approval && open) onDecide(approval.id, d);
  };

  return (
    <div class="card" aria-label={open ? 'tool approval waiting on you' : 'tool approval'}>
      {source && <div class="mono">{source}</div>}
      {approval ? <div class="rule mono tool">{approval.tool}</div> : <div class="rule">{fallbackText}</div>}
      {approval && <div class="why">because {approval.why}</div>}
      {approval?.channel.startsWith('dm-') && <div class="mono">runs in the main checkout</div>}
      {open ? (
        <div class="btns">
          <button type="button" class="b p" onClick={() => decide('approved')}>
            <Icon name="check" />approve
          </button>
          <button type="button" class="b" onClick={() => decide('denied')}>
            <Icon name="x" />deny
          </button>
        </div>
      ) : (
        <div class="mono outcome">{approval?.status ?? 'decided'}</div>
      )}
    </div>
  );
}
