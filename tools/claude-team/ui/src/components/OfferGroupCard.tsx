import type { Candidate, OfferGroup } from '../../../src/types.ts';

interface Props {
  /** The group the message points at; undefined until the offers have loaded. */
  group: OfferGroup | undefined;
  onHire: (groupId: string, draftId: string) => void;
  onDiscard: (groupId: string) => void;
  /** Focuses the composer of HR's channel, to reply with changes. */
  onEdit: () => void;
}

function Column({ c, group, hired, onHire }: { c: Candidate; group: OfferGroup; hired: boolean; onHire: Props['onHire'] }) {
  const d = c.draft;
  const open = group.status === 'pending';
  return (
    <li class={`cand${hired ? ' hired' : ''}`} aria-label={`candidate ${d.name}`}>
      <div class="rule"><b>{d.name}</b> <span class="mono">{d.role}</span></div>
      <p class="pitch">{c.pitch}</p>
      <p class="character">{d.character}</p>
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
          </li>
        ))}
      </ul>
      <div class="mono tools">{d.tools.join(', ')}</div>
      {c.warnings.map((w, i) => <div key={i} class="warn">{w}</div>)}
      {open && (
        <div class="btns"><button type="button" class="b p" onClick={() => onHire(group.id, d.id)}>hire</button></div>
      )}
      {hired && <div class="mono outcome">hired</div>}
    </li>
  );
}

/** HR's candidate group. Every value comes from a persona-written draft: rendered as text nodes only. */
export function OfferGroupCard({ group, onHire, onDiscard, onEdit }: Props) {
  if (!group) return <div class="card" aria-label="candidates"><div class="why">offer loading…</div></div>;
  const hired = group.candidates.find((c) => c.draft.id === group.hired);
  return (
    <div class="card offer" aria-label={group.status === 'pending' ? 'candidates waiting on you' : 'candidates'}>
      <div class="why">candidates for: {group.request}</div>
      <ul class="cands">
        {group.candidates.map((c) => (
          <Column key={c.draft.id} c={c} group={group} hired={group.status === 'hired' && c.draft.id === group.hired} onHire={onHire} />
        ))}
      </ul>
      {group.status === 'pending' ? (
        <div class="btns">
          <button type="button" class="b" onClick={onEdit}>edit</button>
          <button type="button" class="b" onClick={() => onDiscard(group.id)}>discard</button>
        </div>
      ) : (
        <div class="mono outcome">
          {group.status === 'hired' ? `hired: ${hired?.draft.name ?? group.hired ?? ''}` : group.status}
        </div>
      )}
    </div>
  );
}
