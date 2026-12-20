import { useState } from 'preact/hooks';
import type { Candidate, OfferGroup, Recruitment } from '../../../src/types.ts';
import { InstallCommand } from './SuggestionCard.tsx';

interface Props {
  /** The group the message points at; undefined until the offers have loaded. */
  group: OfferGroup | undefined;
  /** True once the first load finished: a group still missing then is decided and gone from the pending list. */
  loaded: boolean;
  /** The recruitment that interviews this group (or the one it revises), if one is open or was. */
  interview?: Recruitment;
  /** Opens the group's recruitment interview, creating it on first use. */
  onInterview: (groupId: string) => void | Promise<void>;
  onDiscard: (groupId: string) => void | Promise<void>;
  /** Focuses the composer of HR's channel, to reply with changes. */
  onEdit: () => void;
}

function Column({ c, hired }: { c: Candidate; hired: boolean }) {
  const d = c.draft;
  return (
    <li class={`cand${hired ? ' hired' : ''}`} aria-label={`candidate ${d.name}`}>
      <div class="rule"><b>{d.name}</b> <span class="mono">{d.role}</span> <span class="mono">{d.team}</span></div>
      {d.specialty && <p class="specialty">{d.specialty}</p>}
      <p class="pitch">{c.pitch}</p>
      <p class="character">{d.character}</p>
      <p class="duties"><span class="mono">duties</span> {d.duties}</p>
      <div class="mono">{d.model} · {d.effort}</div>
      <ul class="traits mono">
        {Object.entries(d.traits).map(([k, v]) => <li key={k}>{k}: {String(v)}</li>)}
      </ul>
      <ul class="skills">
        {c.skills.map((sk) => (
          <li key={sk.name}>
            <span class="mono">{sk.name}</span>
            {c.reasons[sk.name] && <div class="why">{c.reasons[sk.name]}</div>}
            <div class="mono why">{sk.installed ? sk.source : 'not installed'}</div>
            {sk.install && <InstallCommand command={sk.install} />}
          </li>
        ))}
      </ul>
      <div class="mono tools">{d.tools.join(', ')}</div>
      {c.warnings.map((w, i) => <div key={i} class="warn">{w}</div>)}
      {hired && <div class="mono outcome">hired</div>}
    </li>
  );
}

/** HR's candidate group. Every value comes from a persona-written draft: rendered as text nodes only. */
export function OfferGroupCard({ group, loaded, interview, onInterview, onDiscard, onEdit }: Props) {
  const [busy, setBusy] = useState(false);
  if (!group) return <div class="card" aria-label="candidates"><div class="why">{loaded ? 'offer closed' : 'offer loading…'}</div></div>;
  // One decision at a time per card: set before the call, cleared after.
  const decide = async (call: () => void | Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await call();
    } finally {
      setBusy(false);
    }
  };
  const hired = group.candidates.find((c) => c.draft.id === group.hired);
  return (
    <div class="card offer" aria-label={group.status === 'pending' ? 'candidates waiting on you' : 'candidates'}>
      <div class="why">candidates for: {group.request}</div>
      {group.brief && <p class="brief"><span class="mono">brief</span> {group.brief}</p>}
      <ul class="cands">
        {group.candidates.map((c) => (
          <Column key={c.draft.id} c={c} hired={group.status === 'hired' && c.draft.id === group.hired} />
        ))}
      </ul>
      {group.status === 'pending' ? (
        <div class="btns">
          <button type="button" class="b p" disabled={busy} onClick={() => void decide(() => onInterview(group.id))}>
            {interview ? `open ${interview.key}` : 'interview'}
          </button>
          <button type="button" class="b" onClick={onEdit}>edit</button>
          <button type="button" class="b" disabled={busy} onClick={() => void decide(() => onDiscard(group.id))}>discard</button>
        </div>
      ) : (
        <div class="mono outcome">
          {group.status === 'hired' ? `hired: ${hired?.draft.name ?? group.hired ?? ''}` : group.status}
        </div>
      )}
    </div>
  );
}
