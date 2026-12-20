import { render } from 'preact';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import type { BrainstormSession, ChangeProposal, FeedbackSession, Message, OfferGroup, Recruitment, ScoutingSession, TrainingSession } from '../../src/types.ts';
import { api, ApiError, connect, setUnauthorizedHandler } from './api.ts';
import { brainstormSessions, pendingBrainstorm, profileAgreements, feedMode, feedbackSessions, initialState, pendingAie, pendingApprovals, pendingCards, pendingGaps, pendingOffers, pendingProposals, personaStats, pendingTraining, reduce, refetchesGaps, scoutingSessions, trainingSessions, waitingPersonas, waitsOnYou } from './state.ts';
import type { Decision } from './components/AgreementCard.tsx';
import type { ApprovalDecision } from './components/ApprovalCard.tsx';
import { ChannelList } from './components/ChannelList.tsx';
import { Board } from './components/Board.tsx';
import type { ProposalAction } from './components/ChangeCard.tsx';
import { Chat } from './components/Chat.tsx';
import { RecruitmentView } from './components/Recruitment.tsx';
import { OrgChart } from './components/OrgChart.tsx';
import type { GapAction } from './components/GapCard.tsx';
import { Inbox } from './components/Inbox.tsx';
import { Profile } from './components/Profile.tsx';
import { Settings } from './components/Settings.tsx';
import type { AieAction } from './components/AieCard.tsx';
import type { ItemAction } from './components/SuggestionCard.tsx';
import type { TrainingAction } from './components/TrainingCard.tsx';
import type { BrainstormAction } from './components/BrainstormCard.tsx';
import { Rail, type View } from './components/Rail.tsx';
import { Health } from './components/Health.tsx';
import { RunDetails } from './components/RunDetails.tsx';
import type { CapAction, OverlapAction } from './components/TeamMessage.tsx';
import './theme.css';

function App() {
  const [s, dispatch] = useReducer(reduce, undefined, initialState);
  const [view, setView] = useState<View>('chats');
  /** The chat on screen: `dm-<persona>` or a ticket id. */
  const [channel, setChannel] = useState('');
  /** A message to scroll to in `channel`, set when a question is opened from the inbox. */
  const [focusId, setFocusId] = useState('');
  const [profileId, setProfileId] = useState('');
  /** Observer run count of the open ticket, loaded when it opens; a failed fetch leaves it at 0. */
  const [runCount, setRunCount] = useState(0);
  /** The ticket whose run details are on screen (view `runs`). */
  const [runsTicket, setRunsTicket] = useState('');
  const [error, setError] = useState('');
  /** A success line (a promote changed a file). Stays until dismissed, or until the view or shown persona changes. */
  const [notice, setNotice] = useState('');
  const [stale, setStale] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  /** Time of the last `g` press, for the `g b` / `g i` sequences. */
  const gAt = useRef(0);

  const load = useCallback(async () => {
    try {
      const [personas, tickets, questions, pending, approvals, offers, feedback, proposals, scouting, cards, aieCards, gapCards, gaps, settingsNow, stats, interviews, training, trainingCards, brainstorms, brainstormCards] = await Promise.all([
        api.personas(), api.tickets(), api.questions(), api.pending(), api.approvals(), api.offers(), api.feedback(), api.proposals(), api.scoutingSessions(), api.cards(),
        api.aieCards(), api.gapCards(), api.gaps(), api.settings(), api.stats(), api.interviews(), api.trainingSessions(), api.trainingCards(),
        api.brainstormSessions(), api.brainstormCards(),
      ]);
      const channels = [...personas.map((p) => p.channel), ...tickets.map((t) => t.id), ...feedback.map((f) => f.id), ...scouting.map((x) => x.id), ...training.map((x) => x.id), ...brainstorms.map((x) => x.id), ...interviews.map((r) => r.id)];
      const [lists, perPersona] = await Promise.all([
        Promise.all(channels.map((c) => api.messages(c))),
        // Every status: a merge card shows rules that are retired by now, and the profile dims retired and promoted ones.
        Promise.all(personas.map((p) => api.allAgreements(p.id))),
      ]);
      const messages = Object.fromEntries(channels.map((c, i) => [c, lists[i]]));
      const everyAgreement = perPersona.flat();
      const { defaults, ...settings } = settingsNow;
      dispatch({
        type: 'loaded', personas, messages, pending, accepted: everyAgreement.filter((a) => a.status === 'accepted'),
        inactive: everyAgreement.filter((a) => a.status === 'retired' || a.status === 'promoted'),
        tickets, questions, approvals, offers, interviews, feedback, proposals, scouting, cards, training, trainingCards, brainstorms, brainstormCards, aieCards, gapCards, gaps, settings, defaults, stats,
      });
      setError('');
    } catch (e) {
      setError(`could not load: ${(e as Error).message}`);
    }
  }, []);

  // Every (re)connect refetches, so events missed while disconnected are not lost.
  useEffect(() => {
    setUnauthorizedHandler(() => setStale(true));
    return connect((e) => {
      dispatch(e);
      // Gap records have no event of their own: a gap card shows its record's detail, resolved ones included.
      if (refetchesGaps(e)) api.gaps().then((gaps) => dispatch({ type: 'gaps', gaps }), () => {});
    }, () => void load(), () => setStale(true));
  }, [load]);

  // The chats view opens on the first persona; the team view opens on the org chart (profileId stays '' until a person is chosen).
  useEffect(() => {
    const first = s.personas[0];
    if (!channel && first) setChannel(first.channel);
  }, [s.personas, channel]);

  const ticket = s.tickets[channel];
  const session = ticket ? undefined : s.feedback[channel];
  const scoutingSession = ticket || session ? undefined : s.scouting[channel];
  const trainingSession = ticket || session || scoutingSession ? undefined : s.training[channel];
  const brainstormSession = ticket || session || scoutingSession || trainingSession ? undefined : s.brainstorms[channel];
  const recruitment = ticket || session || scoutingSession || trainingSession || brainstormSession ? undefined : s.interviews[channel];
  const chat = ticket || session || scoutingSession || trainingSession || brainstormSession || recruitment ? undefined : s.personas.find((p) => p.channel === channel);
  const profile = s.personas.find((p) => p.id === profileId);
  const runsFor = s.tickets[runsTicket];
  const openChannel = view === 'chats' && (chat || ticket || session || scoutingSession || trainingSession || brainstormSession || recruitment) ? channel : '';
  const tickets = useMemo(() => Object.values(s.tickets).sort((a, b) => a.at.localeCompare(b.at)), [s.tickets]);
  const waiting = useMemo(() => new Set(tickets.filter((t) => waitsOnYou(s, t.id)).map((t) => t.id)), [tickets, s]);
  const approvals = useMemo(() => pendingApprovals(s), [s.approvals]);
  const offers = useMemo(() => pendingOffers(s), [s.offers]);
  const proposals = useMemo(() => pendingProposals(s), [s.proposals, s.feedback]);
  const sessions = useMemo(() => feedbackSessions(s), [s.feedback]);
  const cards = useMemo(() => pendingCards(s), [s.cards, s.scouting]);
  const aieCards = useMemo(() => pendingAie(s), [s.aieCards]);
  const gapCards = useMemo(() => pendingGaps(s), [s.gapCards]);
  const personasWaiting = useMemo(() => waitingPersonas(s), [s.aieCards, s.gapCards, s.training, s.trainingCards, s.brainstorms, s.brainstormCards]);
  const trainingWaiting = useMemo(() => pendingTraining(s), [s.training, s.trainingCards]);
  const trainings = useMemo(() => trainingSessions(s), [s.training]);
  const brainstormWaiting = useMemo(() => pendingBrainstorm(s), [s.brainstorms, s.brainstormCards]);
  const brainstormList = useMemo(() => brainstormSessions(s), [s.brainstorms]);
  const aie = s.personas.find((p) => p.role === 'AI Engineer');
  const scoutings = useMemo(() => scoutingSessions(s), [s.scouting]);
  const recruitments = useMemo(() => Object.values(s.interviews).sort((a, b) => b.at.localeCompare(a.at)), [s.interviews]);
  const hr = s.personas.find((p) => p.role === 'HR');
  const openQuestions = useMemo(() => new Set(s.questions.map((q) => q.id)), [s.questions]);

  const ticketKey = ticket?.key;
  useEffect(() => {
    setRunCount(0);
    if (!ticketKey) return;
    let live = true;
    api.runs(ticketKey).then((list) => { if (live) setRunCount(list.length); }, () => {});
    return () => { live = false; };
  }, [ticketKey]);

  // A reminder from the last promote belongs to the profile it was made in.
  useEffect(() => setNotice(''), [view, profileId]);

  // Stats have no event: refetch when a view that shows them opens or the shown persona changes.
  useEffect(() => {
    if (view !== 'team') return;
    let live = true;
    api.stats().then((stats) => { if (live) dispatch({ type: 'stats', stats }); }, () => {});
    return () => { live = false; };
  }, [view, profileId]);

  // The org chart (and the profile's team picker) refetch when the team view opens and after an `org` or `persona` event.
  const orgFetched = useRef<{ view: View; personas: unknown } | null>(null);
  useEffect(() => {
    if (view !== 'team') { orgFetched.current = null; return; }
    const seen = orgFetched.current;
    if (s.org && !s.orgStale && seen && seen.personas === s.personas) return;
    orgFetched.current = { view, personas: s.personas };
    let live = true;
    api.org().then((org) => { if (live) dispatch({ type: 'org', org }); }, () => {});
    return () => { live = false; };
  }, [view, s.personas, s.orgStale]);

  const runsFrom = useRef<View>('chats');
  const openRuns = useCallback((id: string) => {
    setRunsTicket(id);
    if (view !== 'runs') runsFrom.current = view;
    setView('runs');
  }, [view]);

  useEffect(() => {
    if (openChannel !== s.open) dispatch({ type: 'open', channel: openChannel });
  }, [openChannel, s.open]);

  const openChat = useCallback((next: string, focus = '') => {
    setView('chats');
    setChannel(next);
    setFocusId(focus);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        // Only the chats and team views render the channel list; switch to chats from any other.
        if (view !== 'chats' && view !== 'team') setView('chats');
        // The list renders on the next frame after a view switch.
        requestAnimationFrame(() => filterRef.current?.focus());
        return;
      }
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      const t = e.target as HTMLElement | null;
      const typing = t !== null && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      const plain = !typing && !e.ctrlKey && !e.metaKey && !e.altKey;
      const key = e.key.toLowerCase();
      if (plain && key === 'g') {
        gAt.current = Date.now();
        return;
      }
      if (plain && (key === 'b' || key === 'h' || key === 'i' || key === 's') && Date.now() - gAt.current <= 1000) {
        gAt.current = 0;
        e.preventDefault();
        setView(key === 'b' ? 'board' : key === 'h' ? 'health' : key === 'i' ? 'inbox' : 'settings');
        return;
      }
      gAt.current = 0;
      if (plain && key === 't' && view === 'chats' && ticket) {
        e.preventDefault();
        dispatch({ type: 'feed', channel: ticket.id });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, ticket]);

  const decide = useCallback(async (id: string, decision: Decision) => {
    try {
      // The WS `agreement` event updates state; nothing to apply here.
      await api.decide(id, decision);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        dispatch({ type: 'pending', pending: await api.pending() });
      } else {
        setError(`could not save the decision: ${(e as Error).message}`);
      }
    }
  }, []);

  const decideApproval = useCallback(async (id: string, decision: ApprovalDecision) => {
    try {
      // The WS `approval` event updates state; nothing to apply here.
      await api.decideApproval(id, decision);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        dispatch({ type: 'approvals', approvals: await api.approvals() });
      } else {
        setError(`could not save the decision: ${(e as Error).message}`);
      }
    }
  }, []);

  const decideOffer = useCallback(async (call: () => Promise<unknown>, what: string) => {
    try {
      // The WS `offer` and `persona` events update state; nothing to apply here.
      await call();
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // Decided elsewhere or replaced by a newer group: reload so the card drops its buttons.
        setError(e.message);
        void load();
      } else {
        setError(`could not ${what}: ${(e as Error).message}`);
      }
    }
  }, [load]);
  const interview = useCallback((groupId: string) => decideOffer(async () => {
    const r = await api.startInterview(groupId);
    // The event may still be on its way; the view needs the recruitment now.
    dispatch({ type: 'interview', recruitment: r });
    openChat(r.id);
  }, 'open the interview'), [decideOffer, openChat]);
  const rejectCandidate = useCallback((id: string, candidate: string, reason?: string) => decideOffer(() => api.rejectCandidate(id, candidate, reason), 'reject'), [decideOffer]);
  const hireCandidate = useCallback((id: string, candidate: string) => decideOffer(() => api.hireCandidate(id, candidate), 'hire'), [decideOffer]);
  const sendToCandidate = useCallback(async (text: string, candidate: string) => {
    if (!openChannel) return;
    try {
      await api.send(openChannel, text, undefined, candidate);
      setError('');
    } catch (e) {
      setError(`could not send: ${(e as Error).message}`);
      throw e;
    }
  }, [openChannel]);
  const discardOffer = useCallback((groupId: string) => decideOffer(() => api.discardOffer(groupId), 'discard'), [decideOffer]);

  const clone = useCallback(async (name: string, role: string, team: string | undefined) => {
    if (!hr) return;
    const teamName = team === undefined ? undefined : s.org?.teams.find((t) => t.id === team)?.name ?? team;
    const where = teamName === undefined ? '' : ` in team ${teamName}`;
    try {
      await api.send(hr.channel, `Clone ${name} (${role}${where}): same role and duties${teamName === undefined ? '' : ', same team'}, a new name, a different specialty and different traits. Ask me only what you cannot infer.`);
      setError('');
      openChat(hr.channel);
    } catch (e) {
      setError(`could not send: ${(e as Error).message}`);
    }
  }, [hr, openChat, s.org]);

  const decideProposal = useCallback(async (id: string, action: ProposalAction) => {
    try {
      // The WS `feedback` and `persona` events update state; nothing to apply here.
      await api.decideProposal(id, action);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // Decided elsewhere or its session ended: reload so the card drops its buttons.
        setError(e.message);
        void load();
      } else {
        // A 422 (the persona file layout cannot be edited) carries the step that failed; the card stays pending.
        setError(`could not ${action}: ${(e as Error).message}`);
      }
    }
  }, [load]);

  const startFeedback = useCallback(async (persona: string, text: string) => {
    try {
      const created = await api.startFeedback(persona, text);
      setError('');
      dispatch({ type: 'feedback', session: created });
      openChat(created.id);
    } catch (e) {
      // Another tab may have opened the session: reload so the field turns into its link.
      if (e instanceof ApiError && e.status === 409) void load();
      throw e;
    }
  }, [load, openChat]);

  const decideItem = useCallback(async (cardId: string, itemId: string, action: ItemAction) => {
    try {
      // The WS `scouting` event (and `persona` after an add) updates state; nothing to apply here.
      await api.decideItem(cardId, itemId, action);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // Decided elsewhere or its session ended: reload so the row drops its buttons.
        setError(e.message);
        void load();
      } else {
        // A 422 (the persona file layout cannot be edited) carries the step that failed; the row stays pending.
        setError(`could not ${action}: ${(e as Error).message}`);
      }
    }
  }, [load]);

  const decideAie = useCallback(async (cardId: string, itemId: string, action: AieAction) => {
    try {
      // The WS `aie`, `agreement`, `settings` and `persona` events update state; nothing to apply here.
      await api.decideAieItem(cardId, itemId, action);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // Decided elsewhere or its target is gone: reload so the row drops its buttons.
        setError(e.message);
        void load();
      } else {
        // A 422 (the persona file layout cannot be edited) carries the step that failed; the row stays pending.
        setError(`could not ${action}: ${(e as Error).message}`);
      }
    }
  }, [load]);

  const decideGap = useCallback(async (cardId: string, action: GapAction) => {
    try {
      // The WS `gap`, `offer`, `persona` and `org` events update state; nothing to apply here.
      await api.decideGap(cardId, action);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // Decided elsewhere or its target is gone: reload so the card drops its buttons.
        setError(e.message);
        void load();
      } else {
        // A 422 (the persona file layout cannot be edited) carries the step that failed; the card stays pending.
        setError(`could not ${action}: ${(e as Error).message}`);
      }
    }
  }, [load]);

  const promote = useCallback(async (persona: string, agreementId: string, file: string) => {
    setNotice('');
    try {
      // The WS `agreement` event updates state.
      const done = await api.promote(persona, agreementId, file);
      setError('');
      setNotice(`${done.file} changed; commit it.`);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        setError(e.message);
        void load();
      } else {
        setError(`could not promote: ${(e as Error).message}`);
      }
    }
  }, [load]);

  const review = useCallback(async (name: string) => {
    if (!aie) return;
    try {
      await api.send(aie.channel, `Review ${name}'s agreements.`);
      setError('');
      openChat(aie.channel);
    } catch (e) {
      setError(`could not send: ${(e as Error).message}`);
    }
  }, [aie, openChat]);

  const startScouting = useCallback(async (persona: string, text: string, includeSkipped: boolean) => {
    try {
      const created = await api.startScouting([persona], text, includeSkipped);
      setError('');
      dispatch({ type: 'scouting', session: created });
      openChat(created.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) void load();
      throw e;
    }
  }, [load, openChat]);

  const startTraining = useCallback(async (persona: string, text: string) => {
    try {
      const created = await api.startTraining(persona, text);
      setError('');
      dispatch({ type: 'training', session: created });
      openChat(created.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) void load();
      throw e;
    }
  }, [load, openChat]);

  const startBrainstorm = useCallback(async (o: { topic: string; context?: string; question?: { ticket: string; message: string } }) => {
    try {
      const created = await api.startBrainstorm(o);
      setError('');
      dispatch({ type: 'brainstorm', session: created });
      openChat(created.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) void load();
      throw e;
    }
  }, [load, openChat]);

  /** The question's brainstorm: the topic starts as the question, one line, and may be edited first. */
  const brainstormQuestion = useCallback(async (m: Message) => {
    const topic = window.prompt('brainstorm topic', m.text.replace(/\s+/g, ' ').trim().slice(0, 300));
    if (topic === null || topic.trim() === '') return;
    try {
      await startBrainstorm({ topic: topic.trim(), question: { ticket: m.channel, message: m.id } });
    } catch (e) {
      setError(`could not start the brainstorm: ${(e as Error).message}`);
    }
  }, [startBrainstorm]);

  const decideBrainstorm = useCallback(async (cardId: string, action: BrainstormAction, o?: { members?: string[]; option?: number }) => {
    try {
      // The WS `brainstorm` event updates state; nothing to apply here.
      await api.decideBrainstorm(cardId, action, o);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        setError(e.message);
        void load();
      } else {
        setError(`could not ${action}: ${(e as Error).message}`);
      }
    }
  }, [load]);

  const closeBrainstorm = useCallback(async (id: string) => {
    try {
      await api.closeBrainstorm(id);
      setError('');
    } catch (e) {
      setError(`could not close: ${(e as Error).message}`);
      if (e instanceof ApiError && e.status === 409) void load();
    }
  }, [load]);

  const decideTraining = useCallback(async (cardId: string, action: TrainingAction) => {
    try {
      // The WS `training` event (and `persona` after an apply) updates state; nothing to apply here.
      await api.decideTraining(cardId, action);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // Decided elsewhere, its session ended or a limit is now exceeded: say why and reload.
        setError(e.message);
        void load();
      } else {
        setError(`could not ${action}: ${(e as Error).message}`);
      }
    }
  }, [load]);

  const send = useCallback(async (text: string, replyTo?: string) => {
    if (!openChannel) return;
    try {
      await api.send(openChannel, text, replyTo);
      setError('');
    } catch (e) {
      setError(`could not send: ${(e as Error).message}`);
      throw e;
    }
  }, [openChannel]);

  // The cap card and the header's stop / continue go through the cap API; the WS `ticket` and `message` events update state.
  const cap = useCallback(async (action: CapAction) => {
    if (!ticket) return;
    try {
      await api.cap(ticket.id, action);
      setError('');
    } catch (e) {
      // A 409 carries the server's reason, e.g. "GIL-006 is not stopped" or "GIL-006 is already stopped".
      setError(e instanceof ApiError && e.status === 409 ? e.message : `could not ${action}: ${(e as Error).message}`);
    }
  }, [ticket]);

  // The gate and overlap cards answer through their own APIs; the WS `ticket` and `message` events update state.
  const answerCard = useCallback(async (what: string, call: (id: string) => Promise<unknown>) => {
    if (!ticket) return;
    try {
      await call(ticket.id);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // Answered elsewhere or no longer waiting: reload so the card drops its buttons.
        setError(e.message);
        void load();
      } else {
        setError(`could not ${what}: ${(e as Error).message}`);
      }
    }
  }, [ticket, load]);
  const gate = useCallback(() => answerCard('approve', (id) => api.gate(id, 'approve')), [answerCard]);
  const overlap = useCallback((action: OverlapAction) => answerCard(action, (id) => api.overlap(id, action)), [answerCard]);

  const working = ticket || session || scoutingSession || trainingSession || brainstormSession
    ? Object.values(s.status).some((st) => st.status === 'working' && st.channel === (ticket?.id ?? session?.id ?? scoutingSession?.id ?? trainingSession?.id ?? brainstormSession?.id))
    : chat !== undefined && s.status[chat.id]?.status === 'working' && s.status[chat.id]?.channel === chat.channel;

  return (
    <div class="app">
      <Rail view={view} waiting={s.pending.length > 0 || approvals.length > 0 || offers.length > 0 || proposals.length > 0 || cards.length > 0 || trainingWaiting.length > 0 || brainstormWaiting.length > 0 || aieCards.length > 0 || gapCards.length > 0 || s.questions.length > 0} onView={setView} />
      {view !== 'inbox' && view !== 'board' && view !== 'health' && view !== 'runs' && view !== 'settings' && (
        <ChannelList
          heading={view === 'team' ? 'team' : 'people'}
          showSpecialty={view === 'team'}
          personas={s.personas}
          tickets={view === 'chats' ? tickets : []}
          waiting={waiting}
          waitingPersonas={personasWaiting}
          status={s.status}
          unread={s.unread}
          selected={view === 'team' ? (profileId ? `dm-${profileId}` : '') : channel}
          orgRow={view === 'team' ? { on: profileId === '', onSelect: () => setProfileId('') } : undefined}
          onSelect={(p) => (view === 'team' ? setProfileId(p.id) : openChat(p.channel))}
          onSelectTicket={(t) => openChat(t.id)}
          sessions={view === 'chats' ? sessions : []}
          onSelectSession={(x: FeedbackSession) => openChat(x.id)}
          scouting={view === 'chats' ? scoutings : []}
          onSelectScouting={(x: ScoutingSession) => openChat(x.id)}
          training={view === 'chats' ? trainings : []}
          onSelectTraining={(x: TrainingSession) => openChat(x.id)}
          brainstorms={view === 'chats' ? brainstormList : []}
          onSelectBrainstorm={(x: BrainstormSession) => openChat(x.id)}
          onNewBrainstorm={view === 'chats' ? (topic: string, context: string) => startBrainstorm({ topic, ...(context ? { context } : {}) }) : undefined}
          recruitments={view === 'chats' ? recruitments : []}
          onSelectRecruitment={(x: Recruitment) => openChat(x.id)}
          filterRef={filterRef}
        />
      )}
      {view === 'inbox' && (
        <Inbox
          pending={s.pending}
          approvals={approvals}
          offers={offers}
          interviews={s.interviews}
          proposals={proposals}
          feedback={s.feedback}
          cards={cards}
          scouting={s.scouting}
          trainingCards={trainingWaiting}
          training={s.training}
          onDecideTraining={decideTraining}
          brainstormCards={brainstormWaiting}
          brainstorms={s.brainstorms}
          onDecideBrainstorm={decideBrainstorm}
          aieCards={aieCards}
          gapCards={gapCards}
          gaps={s.gaps}
          agreements={s.agreements}
          questions={s.questions}
          tickets={s.tickets}
          personas={s.personas}
          onDecide={decide}
          onDecideApproval={decideApproval}
          onInterview={interview}
          onDiscardOffer={discardOffer}
          onEditOffer={(g: OfferGroup) => openChat(g.channel)}
          onDecideProposal={decideProposal}
          onEditProposal={(p: ChangeProposal) => openChat(p.session)}
          onDecideItem={decideItem}
          onDecideAie={decideAie}
          onDecideGap={decideGap}
          onOpenQuestion={(q: Message) => openChat(q.channel, q.id)}
        />
      )}
      {view === 'board' && <Board state={s} onOpenTicket={(id) => openChat(id)} onOpenRuns={openRuns} />}
      {view === 'health' && <Health state={s} onOpen={openChat} onProfile={(id) => { setProfileId(id); setView('team'); }} />}
      {view === 'runs' && (runsFor
        ? <RunDetails key={runsFor.id} ticketKey={runsFor.key} onBack={() => (runsFrom.current === 'board' ? setView('board') : openChat(runsFor.id))} />
        : <main class="runs-view" aria-label="runs"><button type="button" class="b sm g" onClick={() => setView('board')}>back</button></main>)}
      {view === 'chats' && (chat || ticket || session || scoutingSession || trainingSession || brainstormSession) && (
        <Chat
          key={channel}
          persona={chat}
          ticket={ticket}
          session={session}
          scoutingSession={scoutingSession}
          trainingSession={trainingSession}
          brainstormSession={brainstormSession}
          personas={s.personas}
          tickets={s.tickets}
          messages={s.messages[channel] ?? []}
          mode={feedMode(s, channel)}
          onToggleFeed={() => dispatch({ type: 'feed', channel })}
          working={working}
          activity={s.activity[channel]}
          agreements={s.agreements}
          approvals={s.approvals}
          offers={s.offers}
          interviews={s.interviews}
          proposals={s.proposals}
          feedback={s.feedback}
          cards={s.cards}
          aieCards={s.aieCards}
          gapCards={s.gapCards}
          gaps={s.gaps}
          scouting={s.scouting}
          trainingCards={s.trainingCards}
          training={s.training}
          onDecideTraining={decideTraining}
          brainstormCards={s.brainstormCards}
          brainstorms={s.brainstorms}
          onDecideBrainstorm={decideBrainstorm}
          onCloseBrainstorm={closeBrainstorm}
          onBrainstormQuestion={brainstormQuestion}
          onOpenChannel={(id: string) => openChat(id)}
          loaded={s.loaded}
          openQuestions={openQuestions}
          focusId={focusId}
          onDecide={decide}
          onSend={send}
          onDecideApproval={decideApproval}
          onInterview={interview}
          onDiscardOffer={discardOffer}
          onDecideProposal={decideProposal}
          onDecideItem={decideItem}
          onDecideAie={decideAie}
          onDecideGap={decideGap}
          onCap={cap}
          onGate={gate}
          onOverlap={overlap}
          onOpenTicket={(id) => openChat(id)}
          onOpenPersona={(id) => { const p = s.personas.find((x) => x.id === id); if (p) openChat(p.channel); }}
          runs={runCount}
          onRuns={() => ticket && openRuns(ticket.id)}
        />
      )}
      {view === 'chats' && recruitment && (
        <RecruitmentView
          key={channel}
          recruitment={recruitment}
          messages={s.messages[channel] ?? []}
          hrName={s.personas.find((p) => p.id === recruitment.hr)?.name ?? recruitment.hr}
          working={new Set(Object.entries(s.status).filter(([, st]) => st.status === 'working' && st.channel === channel).map(([id]) => id))}
          activity={s.activity[channel]}
          onSend={sendToCandidate}
          onReject={(candidate, reason) => rejectCandidate(recruitment.id, candidate, reason)}
          onHire={(candidate) => hireCandidate(recruitment.id, candidate)}
        />
      )}
      {view === 'settings' && <Settings settings={s.settings} defaults={s.defaults} />}
      {view === 'team' && !profile && (
        <OrgChart
          org={s.org}
          personas={s.personas}
          hr={hr}
          onOpenPerson={setProfileId}
          onOpenChannel={(c) => openChat(c)}
        />
      )}
      {view === 'team' && profile && (
        <Profile
          persona={profile}
          agreements={profileAgreements(s.agreements, profile.id)}
          stats={personaStats(s, profile.id)}
          record={s.stats[profile.id]}
          onPromote={(agreementId, file) => promote(profile.id, agreementId, file)}
          onReview={aie && aie.id !== profile.id ? () => void review(profile.name) : undefined}
          aieName={aie?.name}
          onMessage={() => openChat(profile.channel)}
          onClone={hr && hr.id !== profile.id ? () => void clone(profile.name, profile.role, profile.team) : undefined}
          onFeedback={hr && hr.id !== profile.id ? (text) => startFeedback(profile.id, text) : undefined}
          session={sessions.find((x) => x.persona === profile.id && (x.status === 'open' || x.status === 'proposed'))}
          onOpenSession={(id) => openChat(id)}
          onScout={(text, includeSkipped) => startScouting(profile.id, text, includeSkipped)}
          scoutingSession={scoutings.find((x) => x.personas.includes(profile.id) && x.status !== 'closed')}
          onTrain={hr && hr.id !== profile.id && profile.role !== 'HR' ? (text) => startTraining(profile.id, text) : undefined}
          trainingSession={trainings.find((x) => x.persona === profile.id && x.status !== 'closed')}
          teams={s.org?.teams ?? []}
          onEdited={(p) => dispatch({ type: 'persona', persona: { ...p, file: '' } })}
        />
      )}
      {stale
        ? <div class="toast" role="alert">server restarted — reload the page</div>
        : error ? <div class="toast" role="alert">{error}</div>
        : notice && (
          <div class="toast ok" role="status">
            <span>{notice}</span>
            <button type="button" aria-label="dismiss" onClick={() => setNotice('')}>×</button>
          </div>
        )}
    </div>
  );
}

render(<App />, document.getElementById('app')!);
