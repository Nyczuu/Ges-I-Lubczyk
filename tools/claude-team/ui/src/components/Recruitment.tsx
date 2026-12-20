import { useEffect, useRef, useState } from 'preact/hooks';
import type { InterviewCandidate, Message, Recruitment } from '../../../src/types.ts';
import { nextOpenTab, tabMessages, time } from '../state.ts';
import { Composer } from './Composer.tsx';

/** Turns one candidate may take; the backend enforces it (INTERVIEW_TURN_CAP). */
const TURN_CAP = 12;

interface Props {
  recruitment: Recruitment;
  /** The `iv-` channel's whole log; each tab shows its own part. */
  messages: Message[];
  /** HR's display name, for the "all rejected" line. */
  hrName: string;
  /** Draft ids with a turn running now. */
  working: ReadonlySet<string>;
  activity: string | undefined;
  onSend: (text: string, candidate: string) => Promise<void>;
  onReject: (candidate: string, reason?: string) => Promise<void>;
  onHire: (candidate: string) => Promise<void>;
}

const MARK: Record<InterviewCandidate['status'], string> = { open: '', hired: ' ✓', rejected: ' ✗', withdrawn: '' };

/** A recruitment interview: one tab per candidate, its thread, and hire / reject. Candidate text is rendered as text nodes only. */
export function RecruitmentView({ recruitment: r, messages, hrName, working, activity, onSend, onReject, onHire }: Props) {
  const firstOpen = r.candidates.find((c) => c.status === 'open') ?? r.candidates[0];
  const [active, setActive] = useState(firstOpen?.draft ?? '');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const tab = r.candidates.find((c) => c.draft === active) ?? firstOpen;
  const shown = tab ? tabMessages(messages, tab.draft) : messages;
  const nameOf = (id: string): string => (id === 'you' ? 'you' : r.candidates.find((c) => c.draft === id)?.name ?? id);
  const current = r.groups.at(-1);
  const allRejected = r.status === 'open' && r.candidates.filter((c) => c.group === current).every((c) => c.status === 'rejected');
  const isWorking = tab !== undefined && working.has(tab.draft);
  const capped = tab !== undefined && tab.turnsUsed >= TURN_CAP;
  const canAct = r.status === 'open' && tab?.status === 'open';

  useEffect(() => {
    const el = feed.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length, active, activity]);

  // A new revision can add tabs or close the active one; fall back to an open tab.
  useEffect(() => {
    if (!r.candidates.some((c) => c.draft === active) && firstOpen) setActive(firstOpen.draft);
  }, [r.candidates, active, firstOpen]);

  const act = async (call: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await call();
    } finally {
      setBusy(false);
    }
  };

  const reject = (): Promise<void> => act(async () => {
    if (!tab) return;
    const next = nextOpenTab(r, tab.draft);
    await onReject(tab.draft, reason.trim() || undefined);
    setRejecting(false);
    setReason('');
    if (next) setActive(next);
  });

  return (
    <main class="chat recruitment" aria-label={`recruitment ${r.key}`}>
      <header class="hd">
        <h1>{r.key} · {r.role}</h1>
        <span class="sub">interview · {r.candidates.length} candidates</span>
        <span class="mono end">{isWorking ? 'working' : r.status}</span>
      </header>
      <div class="tabs" role="tablist" aria-label="candidates">
        {r.candidates.map((c) => (
          <button
            key={c.draft}
            type="button"
            role="tab"
            class={`tab ${c.status}`}
            aria-selected={c.draft === tab?.draft}
            onClick={() => { setActive(c.draft); setRejecting(false); }}
          >
            {c.name}{MARK[c.status]}
          </button>
        ))}
      </div>
      <div class="feed" ref={feed}>
        <ol class="col" aria-live="polite" aria-relevant="additions">
          {shown.map((m) => (m.kind === 'status' || m.kind === 'activity') ? (
            <li key={m.id} class="m status mono" data-id={m.id}><time dateTime={m.at}>{time(m.at)}</time> {m.text}</li>
          ) : (
            <li key={m.id} class={m.author === 'you' ? 'm me' : m.kind === 'system' ? 'm sys' : 'm'} data-id={m.id}>
              <div class="who mono">{nameOf(m.author)}</div>
              <div class="body">{m.text}</div>
            </li>
          ))}
        </ol>
        {shown.length === 0 && <p class="empty">no messages yet. give {tab?.name ?? 'the candidate'} a task or ask an opinion.</p>}
        {allRejected && <p class="empty">All candidates rejected: reply to {hrName} with changes, or discard the offer.</p>}
      </div>
      {isWorking && <div class="activity mono" aria-live="polite">{activity ?? 'working…'}</div>}
      {canAct && (
        <div class="btns iv-actions">
          {rejecting ? (
            <>
              <input
                class="reason"
                type="text"
                maxLength={300}
                placeholder="reason (optional)"
                aria-label={`why reject ${tab?.name ?? ''}`}
                value={reason}
                onInput={(e) => setReason(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void reject(); }}
              />
              <button type="button" class="b" disabled={busy || isWorking} onClick={() => void reject()}>confirm reject</button>
              <button type="button" class="b g" onClick={() => setRejecting(false)}>cancel</button>
            </>
          ) : (
            <>
              <button type="button" class="b" disabled={busy || isWorking} onClick={() => setRejecting(true)}>reject</button>
              <button type="button" class="b p" disabled={busy || isWorking} onClick={() => void act(() => onHire(tab!.draft))}>hire</button>
            </>
          )}
        </div>
      )}
      {canAct && !capped ? (
        <Composer
          key={`${r.id}:${tab?.draft ?? ''}`}
          draftKey={`${r.id}:${tab?.draft ?? ''}`}
          placeholder={`message ${tab?.name ?? ''}`}
          hint={`to ${tab?.name ?? ''} · read-only interview`}
          onSend={(text) => onSend(text, tab!.draft)}
        />
      ) : (
        <div class="mono why iv-closed">
          {r.status !== 'open' ? `${r.key} is ${r.status}` : capped ? 'turn cap reached: hire or reject' : `${tab?.name ?? ''} is ${tab?.status ?? ''}`}
        </div>
      )}
    </main>
  );
}
