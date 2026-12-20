import { useState } from 'preact/hooks';
import type { SkillSuggestion, SuggestionCard as Card, Trust } from '../../../src/types.ts';
import { itemOutcome } from '../state.ts';
import { Icon } from './icons.tsx';

export type ItemAction = 'add' | 'skip';

interface Props {
  /** The card the message points at; undefined until the cards have loaded. */
  card: Card | undefined;
  /** True once the first load finished: a card still missing then is decided and gone from the pending list. */
  loaded: boolean;
  /** The persona the skills are for. */
  subject: string;
  /** The session's outcome shown when the card itself is not known. */
  outcome?: string;
  /** Session key shown above the card, e.g. `SC-001`. */
  source?: string;
  onDecide: (cardId: string, itemId: string, action: ItemAction) => void | Promise<void>;
}

const TRUST: Record<Trust, string> = { installed: 'installed', 'known-marketplace': 'known marketplace', reviewed: 'reviewed third party' };

const sha7 = (sha: string | undefined): string => (sha ?? '').slice(0, 7);

/** `plugin@marketplace` or `repo@sha7`, whichever the item carries. */
function sourceOf(i: SkillSuggestion): string {
  if (i.plugin) return i.marketplace ? `${i.plugin}@${i.marketplace}` : i.plugin;
  if (i.repo) return i.sha ? `${i.repo}@${sha7(i.sha)}` : i.repo;
  return '';
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div class="fld">
      <span class="k">{label}</span>
      <span class="v">{value}</span>
    </div>
  );
}

/** The install command in a code block with a copy button. Shared with the offer card. */
export function InstallCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div class="install">
      <code>{command}</code>
      <button type="button" class="b g sm" onClick={() => void copy()}>{copied ? 'copied' : 'copy'}</button>
    </div>
  );
}

function Row({ item, live, busy, onDecide }: { item: SkillSuggestion; live: boolean; busy: boolean; onDecide: (action: ItemAction) => void }) {
  const source = sourceOf(item);
  return (
    <li class="item" aria-label={`suggestion ${item.uses}`}>
      <div class="rule"><b>{item.uses}</b> <span class={`badge ${item.trust}`}>{TRUST[item.trust] ?? item.trust}</span></div>
      {source && <div class="mono">{source}</div>}
      {item.trust === 'reviewed' && (
        <div class="warn">
          {item.sha ? `reviewed at ${sha7(item.sha)}` : 'reviewed'}; the install takes the repository's current default branch, check it still matches
        </div>
      )}
      <Line label="adds" value={item.adds} />
      <Line label="why" value={item.why} />
      <Line label="overlap" value={item.overlap} />
      {item.install !== null && <InstallCommand command={item.install} />}
      {item.status === 'pending' && live ? (
        <div class="btns">
          <button type="button" class="b p" disabled={busy} onClick={() => onDecide('add')}><Icon name="check" />add</button>
          <button type="button" class="b" disabled={busy} onClick={() => onDecide('skip')}><Icon name="x" />skip</button>
        </div>
      ) : (
        itemOutcome(item) !== undefined && <div class="mono outcome">{itemOutcome(item)}</div>
      )}
    </li>
  );
}

/** The AI Engineer's skill suggestions for one persona. Every value is persona-written: rendered as text nodes only. */
export function SuggestionCard({ card, loaded, subject, outcome, source, onDecide }: Props) {
  const [busy, setBusy] = useState(false);
  if (!card) {
    return (
      <div class="card" aria-label="skill suggestions">
        {outcome ? <div class="mono outcome">{outcome}</div> : <div class="why">{loaded ? 'decided' : 'suggestions loading…'}</div>}
      </div>
    );
  }
  const live = card.status === 'pending';
  const open = live && card.items.some((i) => i.status === 'pending');
  // One decision at a time per card: set before the call, cleared after.
  const decide = async (itemId: string, action: ItemAction): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await onDecide(card.id, itemId, action);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="card suggest" aria-label={open ? 'skill suggestions waiting on you' : 'skill suggestions'}>
      {source && <div class="mono">{source}</div>}
      <div class="why">skills for {subject}</div>
      <ul class="items">
        {card.items.map((i) => <Row key={i.id} item={i} live={live} busy={busy} onDecide={(action) => void decide(i.id, action)} />)}
      </ul>
      {card.status === 'superseded' && <div class="mono outcome">superseded</div>}
    </div>
  );
}

/** One skill row without decision buttons, for a card decided as a whole (training). */
export function SkillRow({ item }: { item: SkillSuggestion }) {
  return <Row item={item} live={false} busy={false} onDecide={() => {}} />;
}
