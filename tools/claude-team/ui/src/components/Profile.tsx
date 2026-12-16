import type { Agreement, Traits } from '../../../src/types.ts';
import type { PersonaView } from '../state.ts';

interface Props {
  persona: PersonaView;
  agreements: Agreement[];
}

type Options = { [K in keyof Traits]: { label: string; values: string[] } };

const TRAITS: Options = {
  plan: { label: 'plan', values: ['none', 'per-unit'] },
  selfReview: { label: 'self-review', values: ['none', 'checklist', 'full-reviewer'] },
  tests: { label: 'tests', values: ['gates', 'edge-cases'] },
  asksWhen: { label: 'asks you when', values: ['blocked', 'any-ambiguity'] },
  turnsPerTask: { label: 'turns per task', values: [] },
  maxActiveTickets: { label: 'active tickets', values: [] },
};

const pretty = (v: string): string => v.replace(/-/g, ' ');

function Seg({ label, values, active }: { label: string; values: string[]; active: string }) {
  const shown = values.length > 0 ? values : [active];
  return (
    <div class="row">
      <span class="k">{label}</span>
      <div class="seg" role="group" aria-label={label}>
        {shown.map((v) => (
          <span key={v} class={v === active ? 'on' : undefined} aria-current={v === active ? 'true' : undefined}>
            {pretty(v)}
          </span>
        ))}
      </div>
    </div>
  );
}

function day(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).toLowerCase();
}

export function Profile({ persona, agreements }: Props) {
  return (
    <main class="pf" aria-label={`profile of ${persona.name}`}>
      <section>
        <h1 class="big">
          {persona.name}<span>{persona.role}</span>
        </h1>
        <p class="character">{persona.character}</p>
        <h2>defaults</h2>
        <div class="row"><span class="k">model</span><span class="val">{persona.model}</span></div>
        <Seg label="effort" values={['low', 'medium', 'high', 'xhigh', 'max']} active={persona.effort} />
        <h2>traits</h2>
        {(Object.keys(TRAITS) as (keyof Traits)[]).map((k) => (
          <Seg key={k} label={TRAITS[k].label} values={TRAITS[k].values} active={String(persona.traits[k])} />
        ))}
      </section>
      <section>
        <h2>agreements · {agreements.length}</h2>
        {agreements.length === 0 && <p class="empty">no accepted agreements yet.</p>}
        <ul>
          {agreements.map((a) => (
            <li key={a.id} class="ag">
              <div>{a.rule}</div>
              <div class="y">because {a.why}</div>
              <div class="src">with {a.withWhom} · {a.channel} · {day(a.at)}</div>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
