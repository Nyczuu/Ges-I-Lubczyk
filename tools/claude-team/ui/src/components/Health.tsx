import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { HealthMetric, HealthRow, HealthView, HealthWindow } from '../../../src/types.ts';
import { ApiError, api } from '../api.ts';
import { age, aiEngineer, cardMessageId, cursorIndex, healthKey, healthQueue, reviewText, sparkline, usd } from '../health.ts';
import type { UiState } from '../state.ts';

interface Props {
  state: UiState;
  /** Opens a chat, scrolled to the message with id `focus` when it is not ''. */
  onOpen: (channel: string, focus: string) => void;
  onProfile: (persona: string) => void;
}

const WINDOWS: HealthWindow[] = ['7d', '30d', 'all'];
const SHOWN_SETTINGS = new Set(['compactAt', 'ticketTurnCap']);

function Count({ v, flag }: { v: number | null; flag: boolean }) {
  return <span class={flag ? 'hv flag' : 'hv'}>{v === null ? '--' : v}{flag ? '!' : ''}</span>;
}

function Detail({ row, view }: { row: HealthRow; view: HealthView }) {
  const vs = (m: HealthMetric, label: string): string | null => {
    if (!row.flags.includes(m)) return null;
    const v = m === 'perTurnUsd' ? usd(row[m]) : String(row[m]);
    const med = view.medians[m];
    return `${label} ${v} vs median ${med === null ? '--' : m === 'perTurnUsd' ? usd(med) : med}`;
  };
  const flagged = [vs('reasked', 'reask'), vs('compactions', 'compact'), vs('capStops', 'capstop'), vs('perTurnUsd', '$/turn')].filter(Boolean);
  return (
    <div class="hdetail">
      {flagged.length > 0 && <div>{flagged.join(' · ')}</div>}
      {row.reasks.length > 0 && (
        <div>last re-asked: {row.reasks.map((r) => `"${r.text}" (${r.ticket}, ${age(r.at)})`).join(' · ')}</div>
      )}
      <div>agreements {row.agreements}{row.nearDuplicates > 0 ? ` (${row.nearDuplicates} near-duplicates)` : ''}</div>
      {row.changes.length > 0 && (
        <div>changes: {row.changes.map((c) => `${c.field} ${c.from}->${c.to} (${c.by}, ${age(c.at)})`).join(' · ')}</div>
      )}
      <div>cost {usd(row.costUsd)} over {row.costed} costed turns · model {row.model} · effort {row.effort}</div>
    </div>
  );
}

/** Team health: what the HR and AI side needs from the developer, and how well each persona is tuned. */
export function Health({ state: s, onOpen, onProfile }: Props) {
  const [win, setWin] = useState<HealthWindow>('7d');
  const [view, setView] = useState<HealthView | null>(null);
  /** The selected item (`q:<line id>` or `r:<persona>`) and its last index, so the cursor follows the item, not a position. */
  const [sel, setSel] = useState({ key: '', at: 0 });
  /** True while an `a`/`s`/`r` request runs: the next one waits for it. */
  const busy = useRef(false);
  const [open, setOpen] = useState('');
  const [footer, setFooter] = useState('');
  /** Time of the last `g`: the next key within a second is a view switch (`g s`), not a health key. */
  const gAt = useRef(0);

  // Refetch on a window change and whenever data behind it moves: a turn ending (status), settings, memory, AIE cards, the org.
  useEffect(() => {
    let live = true;
    api.health(win).then((v) => { if (live) setView(v); }, (e: Error) => { if (live) setFooter(`could not load health: ${e.message}`); });
    return () => { live = false; };
  }, [win, s.status, s.settings, s.agreements, s.aieCards, s.orgStale]);

  const queue = useMemo(() => healthQueue(s), [s]);
  const rows = useMemo(() => view?.teams.flatMap((t) => t.rows) ?? [], [view]);
  const keys = useMemo(() => [...queue.map((l) => `q:${l.id}`), ...rows.map((r) => `r:${r.persona}`)], [queue, rows]);
  const cursor = cursorIndex(keys, sel.key, sel.at);
  const select = (i: number): void => setSel({ key: keys[i] ?? '', at: i });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      const typing = t !== null && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      const chord = Date.now() - gAt.current <= 1000;
      gAt.current = e.key.toLowerCase() === 'g' ? Date.now() : 0;
      const a = healthKey({ key: e.key, typing, ctrl: e.ctrlKey || e.metaKey || e.altKey, chord, repeat: e.repeat }, {
        cursor, lines: queue.length, rows: rows.length,
        onQueue: cursor < queue.length ? queue[cursor]! : null,
        onRow: cursor >= queue.length ? rows[cursor - queue.length] ?? null : null,
      });
      if (!a) return;
      e.preventDefault();
      if ((a.type === 'aie' || a.type === 'review') && busy.current) return;
      if (a.type === 'move') select(a.to);
      else if (a.type === 'window') setWin(a.window);
      else if (a.type === 'toggle') { const id = rows[cursor - queue.length]!.persona; setOpen(open === id ? '' : id); }
      else if (a.type === 'many') setFooter(`${a.count} items wait: press o to open the card`);
      else if (a.type === 'open') onOpen(a.channel, cursor < queue.length ? cardMessageId(s, queue[cursor]!) : '');
      else if (a.type === 'profile') onProfile(a.persona);
      else if (a.type === 'aie') {
        busy.current = true;
        api.decideAieItem(a.card, a.item, a.action).then(
          () => setFooter(`${a.action === 'apply' ? 'applied' : 'skipped'}`),
          (err: Error) => setFooter(err instanceof ApiError && err.status < 500 ? `${err.message}` : `could not decide: ${err.message}`),
        ).finally(() => { busy.current = false; });
      } else if (a.type === 'review') {
        const aie = aiEngineer(s.personas);
        if (!aie) { setFooter('no AI Engineer on the team'); return; }
        busy.current = true;
        api.send(aie.channel, reviewText(a.persona)).then(
          () => setFooter(`review sent to ${aie.name}`),
          (err: Error) => setFooter(`could not send: ${err.message}`),
        ).finally(() => { busy.current = false; });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cursor, keys, queue, rows, open, s, onOpen, onProfile]);

  const prev = view?.prevCostUsd ?? null;
  const change = view && prev !== null && prev > 0 ? Math.round(((view.costUsd - prev) / prev) * 100) : null;
  let index = queue.length;

  return (
    <main class="health" aria-label="team health">
      <header class="hd">
        <h1>team health</h1>
        <div class="toggle" role="group" aria-label="window (1/2/3)">
          {WINDOWS.map((w) => (
            <button key={w} type="button" class={w === win ? 'on' : undefined} aria-pressed={w === win} onClick={() => setWin(w)}>{w}</button>
          ))}
        </div>
        {view && (
          <span class="mono">
            cost {usd(view.costUsd)}{change !== null ? ` ${change >= 0 ? '▲' : '▼'}${Math.abs(change)}%` : ''}
          </span>
        )}
        {view && (
          <span class="mono end">
            {view.settings.filter((x) => SHOWN_SETTINGS.has(x.key)).map((x) => `${x.key} ${x.value}${x.overridden ? '*' : ''}`).join('  ')}
          </span>
        )}
      </header>
      <section class="hq" aria-label="needs you">
        <h2 class="h">needs you {queue.length}</h2>
        {queue.length === 0 && <div class="empty">nothing waits on you</div>}
        {queue.map((l, i) => (
          <div key={l.id} class={`hl${i === cursor ? ' cur' : ''}`} onClick={() => select(i)}>
            <span class="mono key">{l.key}</span>
            <span class="kind">{l.kind}</span>
            {l.persona && <span class="who">{l.persona}</span>}
            <span class="ttl">{l.text}</span>
            <span class="mono keys">{l.kind === 'aie' && l.pendingItems?.length === 1 ? '[a]pply [s]kip ' : ''}[o]pen</span>
          </div>
        ))}
      </section>
      {!view && <div class="empty">loading…</div>}
      {view && view.teams.map((t) => (
        <section key={t.id ?? 'none'} class="ht" aria-label={t.name}>
          <h2 class="h">
            {t.name.toLowerCase()}
            <span class="mono">{t.lead ? ` lead ${t.lead}` : ' no lead'}{t.gaps.length > 0 ? ` · ${t.gaps.join(', ')}` : ''}</span>
          </h2>
          {t.rows.length === 0 && <div class="empty">no members</div>}
          {t.rows.map((r) => {
            const i = index++;
            const has = (m: HealthMetric): boolean => r.flags.includes(m);
            return (
              <div key={r.persona} class={`hrow${i === cursor ? ' cur' : ''}`} onClick={() => select(i)}>
                <div class="hcells">
                  <span class="nm">{r.persona}</span>
                  <span class="mono">{r.model}/{r.effort}</span>
                  <span class="mono">turns <Count v={r.turns} flag={false} /> {r.spark.length > 0 && <span class="spark">{sparkline(r.spark)}</span>}</span>
                  <span class="mono">$/turn <span class={has('perTurnUsd') ? 'hv flag' : 'hv'}>{usd(r.perTurnUsd)}{has('perTurnUsd') ? '!' : ''}</span></span>
                  <span class="mono">compact <Count v={r.compactions} flag={has('compactions')} /></span>
                  <span class="mono">reask <Count v={r.reasked} flag={has('reasked')} /></span>
                  <span class="mono">capstop <Count v={r.capStops} flag={has('capStops')} /></span>
                  <span class="mono">agree {r.agreements}</span>
                  <span class="mono">tuned {age(r.tunedAt)}</span>
                </div>
                {open === r.persona && <Detail row={r} view={view} />}
              </div>
            );
          })}
        </section>
      ))}
      <footer class="hfoot mono" aria-live="polite">
        {footer || 'j/k move · enter detail · a/s apply/skip · o open · p profile · r ask for review · 1/2/3 window'}
      </footer>
    </main>
  );
}

