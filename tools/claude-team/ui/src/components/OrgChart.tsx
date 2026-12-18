import type { GapRecord } from '../../../src/types.ts';
import type { OrgView } from '../../../src/team/gap-desk.ts';
import type { PersonaView } from '../state.ts';

interface Props {
  /** Null until the first fetch of `GET /api/org`. */
  org: OrgView | null;
  personas: PersonaView[];
  /** The HR persona: a gap badge links to its direct channel. Undefined when there is none. */
  hr: PersonaView | undefined;
  onOpenPerson: (id: string) => void;
  onOpenChannel: (channel: string) => void;
}

/** A gap HR reviews: it wakes a review and is open or proposed. */
const reviewed = (g: GapRecord): boolean => g.wakes && (g.status === 'open' || g.status === 'proposed');

/**
 * One gap on the chart. A reviewed gap is a red badge linking to HR's channel (a red note when there is no HR persona);
 * a chart-only flag is a muted note. Dismissed gaps are left off the chart before this.
 */
function Badge({ gap, hr, onOpenChannel }: { gap: GapRecord; hr: PersonaView | undefined; onOpenChannel: (channel: string) => void }) {
  if (!reviewed(gap)) return <span class="gapb note mono">{gap.detail}</span>;
  if (!hr) return <span class="gapb mono">{gap.detail} · no HR persona</span>;
  return (
    <button type="button" class="gapb mono" aria-label={`gap: ${gap.detail}; open ${hr.name}'s channel`} onClick={() => onOpenChannel(hr.channel)}>
      {gap.detail}
    </button>
  );
}

/** Moves focus between the people with the arrow keys; Enter on a focused person is the button's own click. */
function onArrows(e: KeyboardEvent): void {
  const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
  if (step === 0) return;
  const root = e.currentTarget as HTMLElement;
  const people = Array.from(root.querySelectorAll<HTMLButtonElement>('button.person'));
  if (people.length === 0) return;
  const at = people.indexOf(document.activeElement as HTMLButtonElement);
  e.preventDefault();
  people[at === -1 ? (step === 1 ? 0 : people.length - 1) : (at + step + people.length) % people.length]!.focus();
}

/** The org chart: you on top, one box per team, a No team box when needed. Persona-written values are text nodes. */
export function OrgChart({ org, personas, hr, onOpenPerson, onOpenChannel }: Props) {
  if (!org) return <main class="pf orgchart" aria-label="org chart"><p class="empty">org chart loading…</p></main>;
  const byId = (id: string): PersonaView | undefined => personas.find((p) => p.id === id);
  const shown = org.gaps.filter((g) => g.status !== 'dismissed' && g.status !== 'resolved');
  const forPerson = (id: string): GapRecord[] => shown.filter((g) => g.persona === id);
  const forTeam = (id: string): GapRecord[] => shown.filter((g) => g.team === id && g.persona === undefined);
  const loose = shown.filter((g) => g.team === undefined && g.persona === undefined);

  const person = (id: string, lead: boolean) => {
    const p = byId(id);
    return (
      <li key={id}>
        <button type="button" class="person" aria-label={`${p?.name ?? id}${lead ? ', lead' : ''}, ${p?.role ?? ''}`} onClick={() => onOpenPerson(id)}>
          <span class="nm">{p?.name ?? id}{lead && <span class="lead" aria-hidden="true"> ★</span>}</span>
          <span class="rl">{p?.role ?? ''}</span>
          {p?.specialty && <span class="sp">{p.specialty}</span>}
        </button>
        {forPerson(id).map((g) => <Badge key={g.id} gap={g} hr={hr} onOpenChannel={onOpenChannel} />)}
      </li>
    );
  };

  return (
    <main class="pf orgchart" aria-label="org chart" onKeyDown={onArrows}>
      <section>
        <h1 class="big">org chart<span>team</span></h1>
        {org.warning && <p class="err" role="status">{org.warning}</p>}
        <div class="org">
          <div class="you">You<span class="mono"> developer</span></div>
          <div class="teams">
            {org.teams.map((t) => {
              const empty = t.members.length === 0;
              return (
                <section key={t.id} class={`tm${empty ? ' empty' : ''}`} aria-label={`team ${t.name}`}>
                  <h2>{t.name}{empty && <span class="badge mono"> empty</span>}</h2>
                  {forTeam(t.id).map((g) => <Badge key={g.id} gap={g} hr={hr} onOpenChannel={onOpenChannel} />)}
                  <ul>{[...t.members.filter((id) => id === t.lead), ...t.members.filter((id) => id !== t.lead)].map((id) => person(id, id === t.lead))}</ul>
                </section>
              );
            })}
            {org.noTeam.length > 0 && (
              <section class="tm" aria-label="no team">
                <h2>No team</h2>
                <ul>{org.noTeam.map((id) => person(id, false))}</ul>
              </section>
            )}
          </div>
        </div>
        {loose.length > 0 && (
          <>
            <h2>other gaps</h2>
            <ul class="loose">{loose.map((g) => <li key={g.id}><Badge gap={g} hr={hr} onOpenChannel={onOpenChannel} /></li>)}</ul>
          </>
        )}
      </section>
    </main>
  );
}
