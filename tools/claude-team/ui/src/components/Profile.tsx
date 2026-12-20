import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Agreement, Change, PersonaStatsRecord, Effort, FeedbackSession, PersonaEdit, ScoutingSession, Traits, TrainingSession } from '../../../src/types.ts';
import { api } from '../api.ts';
import type { PersonaStats, PersonaView } from '../state.ts';
import { canPromote, personaStatRows } from '../state.ts';

interface Props {
  persona: PersonaView;
  /** The persona's accepted agreements first, then retired and promoted ones (shown dimmed with their status). */
  agreements: Agreement[];
  stats: PersonaStats;
  /** This persona's AI Engineer record; undefined until stats load. */
  record: PersonaStatsRecord | undefined;
  /** Promotes an accepted agreement's rule into a knowledge-base file; the caller reports failures itself. */
  onPromote: (agreementId: string, file: string) => void | Promise<void>;
  /** Asks the AI Engineer to review this persona's agreements; undefined when there is no AI Engineer. */
  onReview?: () => void;
  /** The AI Engineer's name, for the review button. */
  aieName?: string;
  /** Opens the persona's direct chat. */
  onMessage: () => void;
  /** Asks HR for a clone of this persona; undefined when there is no HR persona or this is HR. */
  onClone?: () => void;
  /** Hands the persona the server returned after an edit to the UI state. */
  onEdited: (p: PersonaView) => void;
  /** Starts a feedback session about this persona and opens it; rejects with the server's reason (409). Undefined when there is no HR persona or this is HR. */
  onFeedback?: (text: string) => Promise<void>;
  /** This persona's open feedback session, if any; the field is replaced by a link to it. */
  session?: FeedbackSession;
  onOpenSession: (id: string) => void;
  /** The teams of the org chart, for the team picker; empty until the org data loads. */
  teams: { id: string; name: string }[];
  /** Starts a skill-scouting session for this persona and opens it; rejects with the server's reason. Undefined when scouting is not available. */
  onScout?: (text: string, includeSkipped: boolean) => Promise<void>;
  /** This persona's open scouting session, if any; the field is replaced by a link to it. */
  scoutingSession?: ScoutingSession;
  /** Starts a training session for this persona and opens it; rejects with the server's reason. Undefined for HR or with no HR persona. */
  onTrain?: (text: string) => Promise<void>;
  /** This persona's live training session, if any; the field is replaced by a link to it. */
  trainingSession?: TrainingSession;
}

type EnumTrait = 'plan' | 'selfReview' | 'tests' | 'asksWhen';
const TRAITS: { [K in EnumTrait]: { label: string; values: Traits[K][] } } = {
  plan: { label: 'plan', values: ['none', 'per-unit'] },
  selfReview: { label: 'self-review', values: ['none', 'checklist', 'full-reviewer'] },
  tests: { label: 'tests', values: ['gates', 'edge-cases'] },
  asksWhen: { label: 'asks you when', values: ['blocked', 'any-ambiguity'] },
};
const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODELS = ['haiku', 'sonnet', 'opus'];

const pretty = (v: string): string => v.replace(/-/g, ' ');

function day(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).toLowerCase();
}

/**
 * One accepted agreement's promote control: a knowledge-base file and a button, guarded while the call runs. The picker
 * starts on an empty choice, so nothing is promoted into a file the developer did not pick.
 */
function Promote({ files, onPromote }: { files: string[]; onPromote: (file: string) => void | Promise<void> }) {
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  if (files.length === 0) return null;
  const go = async (): Promise<void> => {
    if (busy || !canPromote(files, file)) return;
    setBusy(true);
    try {
      await onPromote(file);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="btns promote">
      <select aria-label="knowledge-base file" value={canPromote(files, file) ? file : ''} onChange={(e) => setFile(e.currentTarget.value)}>
        <option value="">choose a file</option>
        {files.map((f) => <option key={f} value={f}>{f}</option>)}
      </select>
      <button type="button" class="b sm" disabled={busy || !canPromote(files, file)} onClick={() => void go()}>promote</button>
    </div>
  );
}

export function Profile({ persona, agreements, stats, record, onPromote, onReview, aieName, onMessage, onClone, onEdited, onFeedback, session, onOpenSession, onScout, scoutingSession, onTrain, trainingSession, teams }: Props) {
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackError, setFeedbackError] = useState('');
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [scoutText, setScoutText] = useState('');
  const [scoutSkipped, setScoutSkipped] = useState(false);
  const [scoutError, setScoutError] = useState('');
  const [scoutBusy, setScoutBusy] = useState(false);
  const [trainText, setTrainText] = useState('');
  const [trainError, setTrainError] = useState('');
  const [trainBusy, setTrainBusy] = useState(false);
  const [changes, setChanges] = useState<Change[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [filesFailed, setFilesFailed] = useState(false);
  const [error, setError] = useState('');
  /** Bumped after a rejected edit so uncontrolled inputs remount showing the persona's real value. */
  const [rev, setRev] = useState(0);
  const [effortDraft, setEffortDraft] = useState<number | null>(null);
  const shown = useRef(persona.id);
  shown.current = persona.id;

  const loadChanges = useCallback(async (id: string) => {
    try {
      const list = await api.changes(id);
      if (shown.current === id) setChanges(list);
    } catch {
      if (shown.current === id) setChanges([]);
    }
  }, []);

  useEffect(() => {
    setChanges([]);
    setError('');
    setEffortDraft(null);
    setFeedbackText('');
    setFeedbackError('');
    setScoutText('');
    setScoutSkipped(false);
    setScoutError('');
    setTrainText('');
    setTrainError('');
  }, [persona.id]);

  // The files a rule may be promoted into; a failed fetch just hides the controls.
  useEffect(() => {
    let live = true;
    api.knowledgeFiles().then((list) => { if (live) { setFiles(list); setFilesFailed(false); } }, () => { if (live) setFilesFailed(true); });
    return () => { live = false; };
  }, []);

  // Reload the log whenever the persona opens or its defaults or traits change, including from another tab.
  const sig = JSON.stringify([persona.model, persona.effort, persona.traits, persona.character, persona.duties]);
  useEffect(() => {
    void loadChanges(persona.id);
  }, [persona.id, sig, loadChanges]);

  // The turns value last sent or shown; stops Enter followed by blur from sending the same edit twice.
  const turnsSent = useRef(String(persona.traits.turnsPerTask));
  useEffect(() => {
    turnsSent.current = String(persona.traits.turnsPerTask);
  }, [persona.id, persona.traits.turnsPerTask]);

  const edit = async (e: PersonaEdit): Promise<void> => {
    const id = persona.id;
    try {
      const view = await api.editPersona(id, e);
      if (shown.current !== id) return;
      setError('');
      onEdited(view);
    } catch (err) {
      if (shown.current !== id) return;
      setError((err as Error).message);
      turnsSent.current = String(persona.traits.turnsPerTask);
      setRev((r) => r + 1);
    } finally {
      if (shown.current === id) setEffortDraft(null);
    }
  };

  const startFeedback = async (): Promise<void> => {
    const id = persona.id;
    const text = feedbackText.trim();
    if (!onFeedback || !text || feedbackBusy) return;
    setFeedbackBusy(true);
    try {
      await onFeedback(text);
      if (shown.current === id) { setFeedbackText(''); setFeedbackError(''); }
    } catch (err) {
      if (shown.current === id) setFeedbackError((err as Error).message);
    } finally {
      setFeedbackBusy(false);
    }
  };

  const startScouting = async (): Promise<void> => {
    const id = persona.id;
    const text = scoutText.trim();
    if (!onScout || !text || scoutBusy) return;
    setScoutBusy(true);
    try {
      await onScout(text, scoutSkipped);
      if (shown.current === id) { setScoutText(''); setScoutError(''); }
    } catch (err) {
      if (shown.current === id) setScoutError((err as Error).message);
    } finally {
      setScoutBusy(false);
    }
  };

  const startTraining = async (): Promise<void> => {
    const id = persona.id;
    const text = trainText.trim();
    if (!onTrain || !text || trainBusy) return;
    setTrainBusy(true);
    try {
      await onTrain(text);
      if (shown.current === id) { setTrainText(''); setTrainError(''); }
    } catch (err) {
      if (shown.current === id) setTrainError((err as Error).message);
    } finally {
      setTrainBusy(false);
    }
  };

  const models = MODELS.includes(persona.model) ? MODELS : [...MODELS, persona.model];
  const effortIdx = Math.max(0, EFFORTS.indexOf(persona.effort));
  const effortShown = effortDraft ?? effortIdx;
  const maxActive = persona.traits.maxActiveTickets;
  const commitTurns = (el: HTMLInputElement): void => {
    if (el.value === turnsSent.current) return;
    turnsSent.current = el.value;
    void edit({ traits: { turnsPerTask: Number(el.value) } });
  };

  // The server rejects an empty specialty, so an emptied field just snaps back to the stored value.
  const commitSpecialty = (el: HTMLInputElement): void => {
    const next = el.value.trim();
    if (next === (persona.specialty ?? '')) return;
    if (next === '') { setRev((r) => r + 1); return; }
    void edit({ specialty: next });
  };

  return (
    <main class="pf" aria-label={`profile of ${persona.name}`}>
      <section>
        <h1 class="big">
          {persona.name}<span>{persona.role}</span>
        </h1>
        <p class="character">{persona.character}</p>
        <div class="btns"><button type="button" class="b p" onClick={onMessage}>message</button>{onClone && <button type="button" class="b" onClick={onClone}>clone</button>}{onReview && <button type="button" class="b" onClick={onReview}>review memory with {aieName}</button>}</div>
        <h2>stats</h2>
        <div class="stats">
          <span><b>{stats.active}</b> active</span>
          <span><b>{stats.withPr}</b> draft prs</span>
          <span><b>{stats.asks}</b> asks waiting</span>
          <span><b>{stats.agreements}</b> agreements</span>
          {personaStatRows(record).map((r) => <span key={r.label}><b>{r.value}</b> {r.label}</span>)}
        </div>
        {error && <p class="err" role="alert">{error}</p>}
        {onFeedback && (
          <>
            <h2>feedback</h2>
            {session ? (
              <p>
                <button type="button" class="link" onClick={() => onOpenSession(session.id)}>{session.key} is {session.status} · open the session</button>
              </p>
            ) : (
              <>
                <label class="k" for="pf-feedback">what should change about {persona.name}?</label>
                <textarea
                  id="pf-feedback" rows={3} maxLength={1000} value={feedbackText} placeholder="a situation, what they did, what it caused"
                  onInput={(e) => setFeedbackText(e.currentTarget.value)}
                />
                {feedbackError && <p class="err" role="alert">{feedbackError}</p>}
                <div class="btns">
                  <button type="button" class="b" disabled={feedbackBusy || feedbackText.trim() === ''} onClick={() => void startFeedback()}>start feedback session</button>
                </div>
              </>
            )}
          </>
        )}
        {onScout && (
          <>
            <h2>scout skills</h2>
            {scoutingSession ? (
              <p>
                <button type="button" class="link" onClick={() => onOpenSession(scoutingSession.id)}>{scoutingSession.key} is {scoutingSession.status} · open the session</button>
              </p>
            ) : (
              <>
                <label class="k" for="pf-scout">what is {persona.name} missing?</label>
                <textarea
                  id="pf-scout" rows={3} maxLength={1000} value={scoutText} placeholder="the gap: what they cannot do well today"
                  onInput={(e) => { setScoutText(e.currentTarget.value); setScoutError(''); }}
                />
                <label class="chk">
                  <input type="checkbox" checked={scoutSkipped} onChange={(e) => setScoutSkipped(e.currentTarget.checked)} />
                  include skipped
                </label>
                {scoutError && <p class="err" role="alert">{scoutError}</p>}
                <div class="btns">
                  <button type="button" class="b" disabled={scoutBusy || scoutText.trim() === ''} onClick={() => void startScouting()}>start scouting</button>
                </div>
              </>
            )}
          </>
        )}
        {onTrain && (
          <>
            <h2>train</h2>
            {trainingSession ? (
              <p>
                <button type="button" class="link" onClick={() => onOpenSession(trainingSession.id)}>{trainingSession.key} is {trainingSession.status} · open the session</button>
              </p>
            ) : (
              <>
                <label class="k" for="pf-train">what should {persona.name} learn to do?</label>
                <textarea
                  id="pf-train" rows={3} maxLength={1000} value={trainText} placeholder="the new function: what they should do, and when"
                  onInput={(e) => { setTrainText(e.currentTarget.value); setTrainError(''); }}
                />
                {trainError && <p class="err" role="alert">{trainError}</p>}
                <div class="btns">
                  <button type="button" class="b" disabled={trainBusy || trainText.trim() === ''} onClick={() => void startTraining()}>start training</button>
                </div>
              </>
            )}
          </>
        )}
        <h2>defaults</h2>
        <div class="row">
          <label class="k" for="pf-model">model</label>
          <select
            id="pf-model" key={`model-${rev}`} value={persona.model}
            onChange={(e) => void edit({ model: e.currentTarget.value })}
          >
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div class="row">
          <label class="k" for="pf-effort">effort</label>
          <input
            id="pf-effort" type="range" min={0} max={4} step={1} key={`effort-${rev}`}
            value={effortShown} aria-valuetext={EFFORTS[effortShown]}
            onInput={(e) => setEffortDraft(Number(e.currentTarget.value))}
            onChange={(e) => void edit({ effort: EFFORTS[Number(e.currentTarget.value)] })}
          />
          <span class="val">{EFFORTS[effortShown]}</span>
        </div>
        <div class="row">
          <span class="k" id="pf-active">active tickets</span>
          <div class="step" role="group" aria-labelledby="pf-active">
            <button
              type="button" class="b g sm" aria-label="fewer active tickets"
              onClick={() => void edit({ traits: { maxActiveTickets: maxActive - 1 } })}
              disabled={maxActive <= 1}
            >−</button>
            <span class="val" aria-live="polite">{maxActive}</span>
            <button
              type="button" class="b g sm" aria-label="more active tickets"
              onClick={() => void edit({ traits: { maxActiveTickets: maxActive + 1 } })}
              disabled={maxActive >= 20}
            >+</button>
          </div>
        </div>
        <div class="row">
          <label class="k" for="pf-team">team</label>
          <select
            id="pf-team" key={`team-${rev}-${persona.team ?? ''}`} value={persona.team ?? ''}
            onChange={(e) => { if (e.currentTarget.value !== '') void edit({ team: e.currentTarget.value }); }}
          >
            {!teams.some((t) => t.id === persona.team) && <option value="">{persona.team ? `${persona.team} (unknown)` : 'no team'}</option>}
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div class="row">
          <label class="k" for="pf-specialty">specialty</label>
          <input
            id="pf-specialty" type="text" maxLength={120} key={`specialty-${rev}-${persona.id}-${persona.specialty ?? ''}`}
            defaultValue={persona.specialty ?? ''}
            onBlur={(e) => commitSpecialty(e.currentTarget)}
            onKeyDown={(e) => { if (e.key === 'Enter') commitSpecialty(e.currentTarget); }}
          />
        </div>
        <h2>traits</h2>
        {(Object.keys(TRAITS) as EnumTrait[]).map((k) => (
          <div class="row" key={k}>
            <span class="k" id={`pf-${k}`}>{TRAITS[k].label}</span>
            <div class="seg" role="group" aria-labelledby={`pf-${k}`}>
              {TRAITS[k].values.map((v) => (
                <button
                  type="button" key={v} aria-pressed={v === persona.traits[k]}
                  onClick={() => { if (v !== persona.traits[k]) void edit({ traits: { [k]: v } }); }}
                >{pretty(v)}</button>
              ))}
            </div>
          </div>
        ))}
        <div class="row">
          <label class="k" for="pf-turns">turns per task</label>
          <input
            id="pf-turns" class="num" type="number" min={1} max={500} step={1} key={`turns-${rev}-${persona.traits.turnsPerTask}`}
            defaultValue={persona.traits.turnsPerTask}
            onBlur={(e) => commitTurns(e.currentTarget)}
            onKeyDown={(e) => { if (e.key === 'Enter') commitTurns(e.currentTarget); }}
          />
        </div>
      </section>
      <section>
        <h2>agreements · {agreements.filter((a) => a.status === 'accepted').length}</h2>
        {agreements.every((a) => a.status !== 'accepted') && <p class="empty">no accepted agreements yet.</p>}
        {filesFailed && <p class="empty">knowledge files unavailable</p>}
        <ul>
          {agreements.map((a) => (
            <li key={a.id} class={`ag${a.status === 'accepted' ? '' : ' dim'}`}>
              <div>{a.rule}</div>
              <div class="y">because {a.why}</div>
              <div class="src">with {a.withWhom} · {a.channel} · {day(a.at)}{a.status !== 'accepted' && ` · ${a.status}`}</div>
              {a.status === 'accepted' && <Promote files={files} onPromote={(file) => onPromote(a.id, file)} />}
            </li>
          ))}
        </ul>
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
        <h2>tools</h2>
        <ul class="mono-list">{persona.tools.map((x) => <li key={x} class="mono">{x}</li>)}</ul>
        <h2>uses</h2>
        <ul class="mono-list">{persona.uses.map((x) => <li key={x} class="mono">{x}</li>)}</ul>
      </section>
    </main>
  );
}
