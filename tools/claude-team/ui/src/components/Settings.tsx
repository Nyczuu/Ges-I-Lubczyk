import { useEffect, useState } from 'preact/hooks';
import type { Change, TeamSettings } from '../../../src/types.ts';
import { api } from '../api.ts';

interface Props {
  settings: TeamSettings | null;
  defaults: TeamSettings | null;
}

const ROWS: { key: keyof TeamSettings; label: string; hint: string }[] = [
  { key: 'compactAt', label: 'compact at', hint: 'share of the context window that triggers a compaction' },
  { key: 'ticketTurnCap', label: 'ticket turn cap', hint: 'turns a ticket may use before it stops and asks you' },
  { key: 'gapTurnsPerDay', label: 'HR gap reviews per day (0 = off)', hint: 'HR turns that review org gaps each day; 0 keeps the detection rules only' },
  { key: 'sweepHours', label: 'sweep every', hint: 'how often the scouting sweep snapshots GitHub stars (0 = off)' },
];

function day(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).toLowerCase();
}

/** The team-wide values, their defaults and the log of changes the AI Engineer's tuning cards made. */
export function Settings({ settings, defaults }: Props) {
  const [changes, setChanges] = useState<Change[]>([]);
  // Reload the log when a value changes, including from another tab (the WS `settings` event updates `settings`).
  const sig = JSON.stringify(settings);
  useEffect(() => {
    let live = true;
    api.settingsChanges().then((list) => { if (live) setChanges(list); }, () => { if (live) setChanges([]); });
    return () => { live = false; };
  }, [sig]);

  return (
    <main class="pf settings" aria-label="settings">
      <section>
        <h1 class="big">settings<span>team</span></h1>
        {!settings && <p class="empty">settings loading…</p>}
        {settings && (
          <table class="vals">
            <thead>
              <tr><th scope="col">setting</th><th scope="col">now</th><th scope="col">default</th></tr>
            </thead>
            <tbody>
              {ROWS.map((r) => {
                const def = defaults?.[r.key];
                const tuned = def !== undefined && def !== settings[r.key];
                return (
                  <tr key={r.key}>
                    <th scope="row">{r.label}<div class="src">{r.hint}</div></th>
                    <td class="mono">{settings[r.key]}{tuned && ' · tuned'}</td>
                    <td class="mono">{def ?? '–'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <section>
        <h2>change log · {changes.length}</h2>
        {changes.length === 0 && <p class="empty">no changes yet.</p>}
        <ul>
          {changes.map((c, i) => (
            <li key={`${c.at}-${c.field}-${i}`} class="ag">
              <div>{c.field}: <span class="mono">{c.from} → {c.to}</span></div>
              <div class="src">by {c.by} · {day(c.at)}</div>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
