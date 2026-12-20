import fs from 'node:fs';
import path from 'node:path';
import { buildArgs } from './claude/args.ts';
import type { runTurn } from './claude/runner.ts';
import { buildInterviewPrompt, buildSystemPrompt, compactInstruction } from './prompt.ts';
import type { TicketGit } from './git/ticket-git.ts';
import { NotFound, type AgreementStore } from './state/agreements.ts';
import type { AieCardStore } from './state/aie-cards.ts';
import type { ApprovalStore } from './state/approvals.ts';
import type { ChannelLog } from './state/channels.ts';
import type { FeedbackStore } from './state/feedback.ts';
import type { GapCardStore } from './state/gap-cards.ts';
import type { GapStore } from './state/gaps.ts';
import type { InterviewStore } from './state/interviews.ts';
import { NoteStore } from './state/notes.ts';
import type { OfferStore } from './state/offers.ts';
import type { ScoutingStore } from './state/scouting.ts';
import type { TrainingStore } from './state/training.ts';
import type { BrainstormStore } from './state/brainstorm.ts';
import type { Preferences, PreferencesStore } from './state/preferences.ts';
import type { SnapshotStore } from './state/snapshots.ts';
import type { Runner } from './scout/run.ts';
import type { SessionMap } from './state/sessions.ts';
import type { SettingsStore } from './state/settings.ts';
import type { StatsStore } from './state/stats.ts';
import type { TicketStore } from './state/tickets.ts';
import { loadTeams } from './teams.ts';
import { buildHealth } from './team/health.ts';
import type { HealthView, HealthWindow } from './types.ts';
import { buildSkillCatalog, searchSkills } from './hr/skills.ts';
import { draftToPersona, renderPersonaFile, validateCandidates } from './hr/offer.ts';
import { buildMarketplaceCatalog } from './hr/marketplaces.ts';
import { isWebTool, parsePersona } from './personas.ts';
import { personaEvent, repoRelative } from './personas-edit.ts';
import type { ChangeLog } from './state/changes.ts';
import { AieDesk, type AieAgreementsResult, type AieCardResult, type AieStatsResult, type PromoteResult } from './team/aie-desk.ts';
import { buildDigest } from './team/digest.ts';
import { FeedbackDesk, type CloseResult, type ProposeResult } from './team/feedback-desk.ts';
import { InterviewDesk } from './team/interview-desk.ts';
import { GapDesk, type GapCardResult, type GapCloseResult, type OrgView } from './team/gap-desk.ts';
import { buildDirectory, buildProfile, type Directory, type Profile } from './team/directory.ts';
import {
  ScoutingDesk, type CardResult, type FetchResult, type GithubResult, type MarketplaceResult, type RepoListResult, type ReviewResult,
  type ScoutingCloseResult, type StartScoutingResult,
} from './team/scouting-desk.ts';
import { TrainingDesk, type StartTrainingResult, type TrainingCardResult, type TrainingSessionResult } from './team/training-desk.ts';
import { BrainstormDesk, type BrainstormCardResult, type BrainstormSessionResult } from './team/brainstorm-desk.ts';
import { BadRequest, Conflict, Forbidden, TicketDesk, type DeclareFilesResult, type OpenPrResult, type PostTeamResult } from './team/ticket-router.ts';
import type {
  AieCard, Agreement, Approval, BrainstormCard, BrainstormSession, ChangeProposal, FeedbackSession, GapCard, GapRecord, Message, OfferGroup, Persona, Recruitment, ScoutingSession, SkillEntry, SuggestionCard, TeamEvent, Ticket, TrainingCard, TrainingSession,
} from './types.ts';

export { Conflict, Forbidden, type PostTeamResult } from './team/ticket-router.ts';
export type { OrgView } from './team/gap-desk.ts';

export interface RouterDeps {
  personas: Persona[];
  log: ChannelLog;
  sessions: SessionMap;
  agreements: AgreementStore;
  approvals: ApprovalStore;
  tickets: TicketStore;
  offers: OfferStore;
  feedback: FeedbackStore;
  /** Per-persona change log, the same instance the profile edit route appends to. */
  changes: ChangeLog;
  /** Skill-scouting sessions, cards, skips, fetches and reviews. */
  scouting: ScoutingStore;
  /** Persona-training sessions and their training or recruit cards. */
  training: TrainingStore;
  /** Brainstorm sessions and their proposal, line-up and outcome cards. */
  brainstorm: BrainstormStore;
  /** The developer's own choices (the language personas write to them in). */
  preferences: PreferencesStore;
  /** GitHub star snapshots, for growth. */
  snapshots: SnapshotStore;
  /** Runs `gh` and `git` for the scouting tools; personas never do. */
  runner: Runner;
  /** Where fetched sources are cloned; outside the repo. */
  scoutCache: string;
  /** `--scout-max-kb`: the largest repository `fetch_source` clones, by GitHub's size. Default 20000. */
  scoutMaxKb?: number;
  /** Where installed plugins live (`~/.claude/plugins`); read for the skill catalog. */
  pluginsDir: string;
  /** Folder of the persona files; a hire writes `<personasDir>/<id>.md` there. */
  personasDir: string;
  /** `<repo>/Docs/Specs`, read for ticket key allocation. */
  specsDir: string;
  ticketPrefix: string;
  /** Live team settings (`compactAt`, `ticketTurnCap`, `sweepHours`, `gapTurnsPerDay`), read at each use; the flags are its defaults. */
  settings: SettingsStore;
  /** Per-persona counters the AI Engineer reads. */
  stats: StatsStore;
  /** The AI Engineer's memory-cleanup and tuning cards. */
  aieCards: AieCardStore;
  /** Detected gaps with their lifecycle and the per-day review-turn counter. */
  gaps: GapStore;
  /** HR's gap cards. */
  gapCards: GapCardStore;
  interviews: InterviewStore;
  /** Debounce before a scheduled gap detection pass. Default 5000. */
  gapDelayMs?: number;
  runDir: string;
  notesFile: string;
  repoRoot: string;
  git: TicketGit;
  mcpConfig: (persona: string, channel: string) => string;
  run: typeof runTurn;
  bin: string;
  contextWindow: number;
  turnTimeoutMs: number;
  emit: (e: TeamEvent) => void;
}

export class Router {
  private deps: RouterDeps;
  private chains = new Map<string, Promise<void>>();
  /** `persona::channel` keys with an automatic per-turn-limit continuation queued and not yet run. */
  private autoQueued = new Set<string>();
  /** Turns queued or running per channel. */
  private inFlight = new Map<string, number>();
  /** Turns queued or running per persona, in any channel. */
  private personaInFlight = new Map<string, number>();
  private notes: NoteStore;
  private desk: TicketDesk;
  private feedbackDesk: FeedbackDesk;
  private scoutingDesk: ScoutingDesk;
  private trainingDesk: TrainingDesk;
  private brainstormDesk: BrainstormDesk;
  private aieDesk: AieDesk;
  private gapDesk: GapDesk;
  private interviewDesk: InterviewDesk;

  constructor(deps: RouterDeps) {
    this.deps = deps;
    this.notes = new NoteStore(deps.notesFile);
    const host = {
      deps,
      post: (m: Omit<Message, 'id' | 'at'>) => this.post(m),
      enqueue: (persona: Persona, channel: string, input: string) => this.enqueue(persona, channel, input),
      noteAgreement: (a: Agreement) => this.noteAgreement(a),
    };
    this.desk = new TicketDesk(host);
    this.feedbackDesk = new FeedbackDesk(host);
    this.scoutingDesk = new ScoutingDesk(host);
    this.trainingDesk = new TrainingDesk(host);
    // An accepted answer goes through the ticket's own path, so it closes the question like a typed answer.
    this.brainstormDesk = new BrainstormDesk(host, {
      answer: (id, text, replyTo) => {
        const ticket = this.deps.tickets.get(id);
        if (!ticket) throw new Error(`unknown channel: ${id}`);
        return this.desk.developerMessage(ticket, text, replyTo);
      },
    });
    this.aieDesk = new AieDesk(host);
    this.interviewDesk = new InterviewDesk(host, {
      busy: (draft) => (this.personaInFlight.get(draft) ?? 0) > 0,
      note: (key, line) => this.notes.add(key, line),
      hire: (group, draft) => this.hireCandidate(group, draft),
    });
    this.gapDesk = new GapDesk(host, { delayMs: deps.gapDelayMs ?? 5000, busy: (persona) => this.personaInFlight.get(persona) ?? 0 });
  }

  /** Records the developer's message and enqueues a turn. Throws on an unknown channel. */
  send(channel: string, text: string, replyTo?: string, candidate?: string): Message {
    if (channel.startsWith('iv-')) {
      const r = this.interviewDesk.session(channel);
      if (!r) throw new Error(`unknown channel: ${channel}`);
      if (typeof candidate !== 'string' || candidate === '') throw new BadRequest('candidate must be a draft id');
      return this.interviewDesk.developerMessage(r, text, candidate);
    }
    if (channel.startsWith('fb-')) {
      const session = this.feedbackDesk.session(channel);
      if (!session) throw new Error(`unknown channel: ${channel}`);
      return this.feedbackDesk.developerMessage(session, text, replyTo);
    }
    if (channel.startsWith('sc-')) {
      const session = this.scoutingDesk.session(channel);
      if (!session) throw new Error(`unknown channel: ${channel}`);
      return this.scoutingDesk.developerMessage(session, text, replyTo);
    }
    if (channel.startsWith('tr-')) {
      const session = this.trainingDesk.session(channel);
      if (!session) throw new Error(`unknown channel: ${channel}`);
      return this.trainingDesk.developerMessage(session, text, replyTo);
    }
    if (channel.startsWith('bs-')) {
      const session = this.brainstormDesk.session(channel);
      if (!session) throw new Error(`unknown channel: ${channel}`);
      return this.brainstormDesk.developerMessage(session, text, replyTo);
    }
    if (!channel.startsWith('dm-')) {
      const ticket = this.deps.tickets.get(channel);
      if (!ticket) throw new Error(`unknown channel: ${channel}`);
      const message = this.desk.developerMessage(ticket, text, replyTo);
      // A question answered by hand needs no brainstorm any more.
      if (replyTo) this.brainstormDesk.questionAnswered(ticket.id, replyTo);
      return message;
    }
    const persona = this.resolve(channel);
    const message = this.post({ channel, author: 'you', kind: 'text', text });
    this.enqueue(persona, channel, text);
    return message;
  }

  /** A persona's post_message, from `/internal/messages`. */
  postTeam(author: string, channel: string, input: unknown): PostTeamResult {
    if (channel.startsWith('fb-')) return this.feedbackDesk.postFeedback(author, channel, input);
    if (channel.startsWith('sc-')) return this.scoutingDesk.postTeam(author, channel, input);
    if (channel.startsWith('tr-')) return this.trainingDesk.postTeam(author, channel, input);
    if (channel.startsWith('bs-')) return this.brainstormDesk.postTeam(author, channel, input);
    return this.desk.postTeam(author, channel, input);
  }

  /** The developer's feedback about a persona: opens a session with HR. Throws `NotFound`, or `Conflict` (no HR, HR itself, one already open). */
  startFeedback(persona: string, text: string): FeedbackSession {
    return this.feedbackDesk.start(persona, text);
  }

  feedbackSessions(): FeedbackSession[] {
    return this.feedbackDesk.sessions();
  }

  /** Change cards waiting on the developer. */
  pendingProposals(): ChangeProposal[] {
    return this.feedbackDesk.pendingProposals();
  }

  feedbackSession(id: string): FeedbackSession | undefined {
    return this.feedbackDesk.session(id);
  }

  /** HR's propose_change, from `/internal/proposals`. */
  proposeChange(persona: string, channel: string, input: unknown): ProposeResult {
    return this.feedbackDesk.propose(persona, channel, input);
  }

  /** Applies the pending change card to the persona file; throws `NotFound`, `Conflict` (not pending) or a step-named error. */
  applyProposal(id: string): ChangeProposal {
    return this.feedbackDesk.apply(id);
  }

  /** Drops the pending change card; the session ends without a change. */
  dropProposal(id: string): ChangeProposal {
    return this.feedbackDesk.drop(id);
  }

  /** HR's close_feedback, from `/internal/feedback-close`. */
  closeFeedback(persona: string, channel: string, reason: unknown): CloseResult {
    return this.feedbackDesk.close(persona, channel, reason);
  }

  /** Whether `persona` may read `channel` (its own direct channel, a ticket it is on, a session it is in, or what HR may see). */
  canRead(persona: string, channel: string): boolean {
    if (channel === `dm-${persona}`) return true;
    if (this.deps.tickets.get(channel)?.members.includes(persona)) return true;
    return this.feedbackDesk.canRead(persona, channel) || this.scoutingDesk.canRead(persona, channel) || this.trainingDesk.canRead(persona, channel)
      || this.brainstormDesk.canRead(persona, channel);
  }

  /** The developer's training for one persona. Throws `BadRequest`, `NotFound` or `Conflict`. */
  startTraining(o: { persona: string; request: string }): TrainingSession {
    return this.trainingDesk.start({ ...o, origin: 'developer' });
  }

  /** HR's start_training, from its own channel. */
  startTrainingFrom(persona: string, channel: string, input: { persona?: unknown; request?: unknown }): StartTrainingResult {
    return this.trainingDesk.startFromHr(persona, channel, input);
  }

  trainingSessions(): TrainingSession[] {
    return this.trainingDesk.sessions();
  }

  trainingSession(id: string): TrainingSession | undefined {
    return this.trainingDesk.session(id);
  }

  /** Every training and recruit card, decided and superseded ones included. */
  trainingCards(): TrainingCard[] {
    return this.trainingDesk.cards();
  }

  pendingTrainingCards(): TrainingCard[] {
    return this.trainingDesk.pendingCards();
  }

  /** The developer's choice on a training or recruit card; throws `NotFound`, `Conflict`, `UnsupportedLayout` or a step-named error. */
  decideTraining(cardId: string, action: 'apply' | 'drop' | 'recruit' | 'dismiss'): TrainingCard {
    return this.trainingDesk.decide(cardId, action);
  }

  /** HR's propose_training. */
  proposeTraining(persona: string, channel: string, input: unknown): TrainingCardResult {
    return this.trainingDesk.proposeTraining(persona, channel, input);
  }

  /** HR's recommend_recruit. */
  recommendRecruit(persona: string, channel: string, input: unknown): TrainingCardResult {
    return this.trainingDesk.recommendRecruit(persona, channel, input);
  }

  /** HR's close_training. */
  closeTraining(persona: string, channel: string, reason: unknown): TrainingSessionResult {
    return this.trainingDesk.close(persona, channel, reason);
  }

  /** The team lead's record_fit. */
  recordFit(persona: string, channel: string, input: unknown): TrainingSessionResult {
    return this.trainingDesk.recordFit(persona, channel, input);
  }

  /** The AI Engineer's review_tool. */
  reviewTool(persona: string, channel: string, input: unknown): TrainingSessionResult {
    return this.trainingDesk.reviewTool(persona, channel, input);
  }

  preferences(): Preferences {
    return this.deps.preferences.get();
  }

  /** Sets the developer's preferences; throws `BadRequest` for a bad value. */
  setPreferences(p: { language?: unknown }): Preferences {
    try {
      return this.deps.preferences.set(p);
    } catch (e) {
      throw new BadRequest(e instanceof Error ? e.message : String(e));
    }
  }

  /** The developer's brainstorm: a topic, or an open question in a ticket. Throws `BadRequest`, `NotFound` or `Conflict`. */
  startBrainstorm(o: { topic: string; context?: string; question?: { ticket: string; message: string } }): BrainstormSession {
    return this.brainstormDesk.start(o);
  }

  /** A persona's propose_brainstorm. */
  proposeBrainstorm(persona: string, channel: string, input: unknown): BrainstormCardResult {
    return this.brainstormDesk.propose(persona, channel, input);
  }

  /** The lead's set_lineup. */
  setLineup(persona: string, channel: string, input: unknown): BrainstormCardResult {
    return this.brainstormDesk.setLineup(persona, channel, input);
  }

  /** A member's submit_ideas. */
  submitIdeas(persona: string, channel: string, input: unknown): BrainstormSessionResult {
    return this.brainstormDesk.submitIdeas(persona, channel, input);
  }

  /** The lead's propose_outcome. */
  proposeOutcome(persona: string, channel: string, input: unknown): BrainstormCardResult {
    return this.brainstormDesk.proposeOutcome(persona, channel, input);
  }

  /** The lead's close_brainstorm. */
  closeBrainstorm(persona: string, channel: string, reason: unknown): BrainstormSessionResult {
    return this.brainstormDesk.close(persona, channel, reason);
  }

  /** The developer closes a live brainstorm. Throws `NotFound` or `Conflict`. */
  closeBrainstormByDeveloper(id: string): BrainstormSession {
    return this.brainstormDesk.closeByDeveloper(id);
  }

  brainstormSessions(): BrainstormSession[] {
    return this.brainstormDesk.sessions();
  }

  brainstormSession(id: string): BrainstormSession | undefined {
    return this.brainstormDesk.session(id);
  }

  /** Every brainstorm card, decided and superseded ones included. */
  brainstormCards(): BrainstormCard[] {
    return this.brainstormDesk.cards();
  }

  pendingBrainstormCards(): BrainstormCard[] {
    return this.brainstormDesk.pendingCards();
  }

  /** The developer's choice on a brainstorm card; throws `NotFound`, `BadRequest` or `Conflict`. */
  decideBrainstorm(cardId: string, action: 'start' | 'decline' | 'confirm' | 'accept' | 'drop', o?: { members?: string[]; option?: number }): BrainstormCard {
    return this.brainstormDesk.decide(cardId, action, o);
  }

  /** The developer's skill scouting for 1-6 personas. Throws `BadRequest`, `NotFound` or `Conflict` (HR, R&D or AI Engineer missing). */
  startScouting(o: { personas: string[]; request: string; origin: ScoutingSession['origin']; includeSkipped?: boolean }): ScoutingSession {
    return this.scoutingDesk.start(o);
  }

  /** HR's start_scouting, from its own channel or a feedback session about the persona. */
  startScoutingFrom(persona: string, channel: string, input: { persona?: unknown; gap?: unknown }): StartScoutingResult {
    return this.scoutingDesk.startFromPersona(persona, channel, input);
  }

  scoutingSessions(): ScoutingSession[] {
    return this.scoutingDesk.sessions();
  }

  scoutingSession(id: string): ScoutingSession | undefined {
    return this.scoutingDesk.session(id);
  }

  /** Suggestion cards waiting on the developer. */
  pendingCards(): SuggestionCard[] {
    return this.scoutingDesk.pendingCards();
  }

  /** Every suggestion card, decided and superseded ones included. */
  scoutingCards(): SuggestionCard[] {
    return this.scoutingDesk.cards();
  }

  /** The developer adds or skips one suggestion; throws `NotFound`, `Conflict` or `UnsupportedLayout`. */
  decideItem(cardId: string, itemId: string, action: 'add' | 'skip'): SuggestionCard {
    return this.scoutingDesk.decideItem(cardId, itemId, action);
  }

  /** HR's propose_skills. */
  proposeSkills(persona: string, channel: string, input: unknown): CardResult {
    return this.scoutingDesk.proposeCard(persona, channel, input);
  }

  /** HR's close_scouting. */
  closeScouting(persona: string, channel: string, reason: unknown): ScoutingCloseResult {
    return this.scoutingDesk.closeSession(persona, channel, reason);
  }

  /** R&D's search_github. */
  searchGithub(persona: string, channel: string, q: { topic?: unknown; query?: unknown }): Promise<GithubResult> {
    return this.scoutingDesk.searchGithub(persona, channel, q);
  }

  /** R&D's search_marketplace_repos. */
  searchMarketplaceRepos(persona: string, channel: string, query: unknown): Promise<RepoListResult> {
    return this.scoutingDesk.searchMarketplaceRepos(persona, channel, query);
  }

  /** R&D's search_marketplaces. */
  searchMarketplaces(persona: string, channel: string, query: unknown): MarketplaceResult {
    return this.scoutingDesk.searchMarketplaces(persona, channel, query);
  }

  /** The AI Engineer's fetch_source. */
  fetchSource(persona: string, channel: string, repo: unknown): Promise<FetchResult> {
    return this.scoutingDesk.fetchSource(persona, channel, repo);
  }

  /** The AI Engineer's record_review. */
  recordReview(persona: string, channel: string, input: unknown): ReviewResult {
    return this.scoutingDesk.recordReview(persona, channel, input);
  }

  /** The AI Engineer's read_stats. */
  aieStats(persona: string, channel: string): AieStatsResult {
    return this.aieDesk.readStats(persona, channel);
  }

  /** The AI Engineer's list_agreements. */
  aieAgreements(persona: string, channel: string, subject: unknown): AieAgreementsResult {
    return this.aieDesk.listAgreements(persona, channel, subject);
  }

  /** The AI Engineer's propose_memory. */
  proposeMemory(persona: string, channel: string, input: unknown): AieCardResult {
    return this.aieDesk.proposeMemory(persona, channel, input);
  }

  /** The AI Engineer's propose_tuning. */
  proposeTuning(persona: string, channel: string, input: unknown): AieCardResult {
    return this.aieDesk.proposeTuning(persona, channel, input);
  }

  /** Every AI Engineer card, decided and superseded ones included. */
  aieCards(): AieCard[] {
    return this.aieDesk.cards();
  }

  /** AI Engineer cards waiting on the developer. */
  pendingAieCards(): AieCard[] {
    return this.aieDesk.pendingCards();
  }

  /** The developer applies or skips one AI Engineer item; throws `NotFound`, `Conflict`, `BadRequest` or `UnsupportedLayout`. */
  decideAieItem(cardId: string, itemId: string, action: 'apply' | 'skip'): AieCard {
    return this.aieDesk.decideItem(cardId, itemId, action);
  }

  /** The profile's promote of one accepted agreement; throws `NotFound`, `Conflict` or `BadRequest`. */
  promoteAgreement(agreementId: string, persona: string, file: string): PromoteResult {
    return this.aieDesk.promoteOne(agreementId, persona, file);
  }

  /** The knowledge-base files a rule may be promoted into. */
  knowledgeFiles(): string[] {
    return this.aieDesk.knowledgeFiles();
  }

  /** Runs a gap detection pass after the debounce delay (startup, and every event that may change a gap). */
  scheduleGapReview(): void {
    this.gapDesk.schedule();
  }

  /** Every team event, from the emitter: schedules gap detection and notices the end of HR's gap review. */
  noteEvent(e: TeamEvent): void {
    this.gapDesk.noteEvent(e);
  }

  /** HR's propose_gap. */
  proposeGap(persona: string, channel: string, input: unknown): GapCardResult {
    return this.gapDesk.propose(persona, channel, input);
  }

  /** HR's close_gap. */
  closeGap(persona: string, channel: string, input: unknown): GapCloseResult {
    return this.gapDesk.close(persona, channel, input);
  }

  /** HR's read_directory: the whole team. Only a persona holding the HR role, from any of its channels. */
  directory(persona: string): { ok: true; directory: Directory } | { ok: false; status: 403; error: string } {
    if (this.deps.personas.find((p) => p.id === persona)?.role !== 'HR') return { ok: false, status: 403, error: 'only HR can read the directory' };
    const d = this.deps;
    return { ok: true, directory: buildDirectory({ personas: d.personas, teams: loadTeams(d.personasDir).teams, catalog: buildSkillCatalog({ repoRoot: d.repoRoot, pluginsDir: d.pluginsDir }) }) };
  }

  /** HR's read_profile: everything about one persona. */
  profile(persona: string, subject: unknown): { ok: true; profile: Profile } | { ok: false; status: 400 | 403; error: string } {
    if (this.deps.personas.find((p) => p.id === persona)?.role !== 'HR') return { ok: false, status: 403, error: 'only HR can read a profile' };
    const d = this.deps;
    const id = typeof subject === 'string' ? subject : '';
    const profile = d.personas.some((p) => p.id === id) ? buildProfile(id, {
      personas: d.personas, teams: loadTeams(d.personasDir).teams, catalog: buildSkillCatalog({ repoRoot: d.repoRoot, pluginsDir: d.pluginsDir }),
      agreements: d.agreements.accepted(id), tickets: d.tickets.list(), stats: d.stats.get(id),
    }) : undefined;
    return profile ? { ok: true, profile } : { ok: false, status: 400, error: `unknown persona ${id}` };
  }

  /** The org chart and the current gaps, after a detection pass. */
  org(): OrgView {
    return this.gapDesk.org();
  }

  /** The team health view for a window: per-persona stats, medians and flags, grouped by team. */
  health(window: HealthWindow): HealthView {
    const d = this.deps;
    return buildHealth({
      window, now: Date.now(), personas: d.personas, teams: loadTeams(d.personasDir).teams,
      records: d.stats.all(), daily: d.stats.daily(), reasks: (p) => d.stats.reasks(p),
      agreements: (p) => d.agreements.accepted(p), changes: (p) => d.changes.list(p), gaps: d.gaps.current(),
      settings: d.settings.get(), defaults: d.settings.defaults(),
    });
  }

  /** Every gap card, oldest first. */
  gapCards(): GapCard[] {
    return this.gapDesk.cards();
  }

  /** The gaps known now (resolved ones left out), the records of one status, or `all` of them, resolved ones included. */
  gaps(status?: GapRecord['status'] | 'all'): GapRecord[] {
    if (status === undefined) return this.deps.gaps.current();
    return status === 'all' ? this.deps.gaps.all() : this.deps.gaps.all().filter((g) => g.status === status);
  }

  /** The developer's choice on a gap card; throws `NotFound`, `Conflict` or `UnsupportedLayout`. */
  decideGapCard(cardId: string, action: 'recruit' | 'apply' | 'dismiss'): GapCard {
    return this.gapDesk.decide(cardId, action);
  }

  /** PM only; throws `Forbidden` otherwise. */
  openTicket(author: string, title: string): Ticket {
    return this.desk.open(author, title);
  }

  /** PM only; throws `Forbidden` otherwise and `NotFound` for an unknown ticket. */
  retitleTicket(author: string, id: string, title: string): Ticket {
    return this.desk.retitle(author, id, title);
  }

  /** Reopens a stopped ticket (answering its cap card, if open). Throws `Conflict` unless the ticket is stopped. */
  continueTicket(id: string): Ticket {
    return this.desk.continueTicket(id);
  }

  /** Stops an open ticket or answers its cap card. Throws `Conflict` when it is already stopped with no cap card open. */
  stopTicket(id: string): Ticket {
    return this.desk.stopTicket(id);
  }

  /** Approves the spec gate. Throws `Conflict` unless the ticket is ready for the gate with its gate card open. */
  approveGate(id: string): Ticket {
    return this.desk.approveGate(id);
  }

  /** HR's make_candidates, from `/internal/offers`: validates the group, stores it and posts one offer card. */
  makeCandidates(persona: string, channel: string, input: unknown):
    { ok: true; group: OfferGroup } | { ok: false; status: 400 | 403; error: string } {
    const d = this.deps;
    const p = d.personas.find((x) => x.id === persona);
    if (!p || p.role !== 'HR' || channel !== `dm-${persona}`) {
      return { ok: false, status: 403, error: 'only HR can post candidates, in its own channel' };
    }
    const v = this.validateGroup(input, channel);
    if (!v.ok) return { ok: false, status: 400, error: v.errors.join('; ') };
    const request = [...d.log.list(channel)].reverse().find((m) => m.author === 'you')?.text.slice(0, 300) ?? '';
    const before = new Set(d.offers.pending().filter((g) => g.by === persona && g.channel === channel).map((g) => g.id));
    const raw = (input as { brief?: unknown } | null)?.brief;
    const brief = typeof raw === 'string' ? raw.trim() : undefined;
    const group = d.offers.create({ by: persona, channel, request, ...(brief ? { brief } : {}), candidates: v.candidates });
    // Groups first, so the card never arrives before the group it shows.
    d.emit({ type: 'offer', group });
    for (const id of before) {
      const old = d.offers.get(id);
      if (old) d.emit({ type: 'offer', group: old });
    }
    this.post({ channel, author: persona, kind: 'offer', text: `${v.candidates.length} candidates for ${v.candidates[0]!.draft.role}`, offerGroup: group.id });
    this.gapDesk.noteOffer(channel, group.id);
    this.interviewDesk.noteGroup(group, [...before]);
    return { ok: true, group };
  }

  /** `validateCandidates` against the loaded personas and the drafts other HR channels have on the table. */
  private validateGroup(input: unknown, channel: string): ReturnType<typeof validateCandidates> {
    const d = this.deps;
    const existingIds = [
      ...d.personas.map((x) => x.id),
      // Drafts another HR channel has on the table are taken too; this channel's pending group is about to be superseded.
      ...d.offers.pending().filter((g) => g.channel !== channel).flatMap((g) => g.candidates.map((c) => c.draft.id)),
    ];
    return validateCandidates(input, { existingIds, repoRoot: d.repoRoot, catalog: buildSkillCatalog({ repoRoot: d.repoRoot, pluginsDir: d.pluginsDir }), marketplace: buildMarketplaceCatalog(d.pluginsDir), teams: loadTeams(d.personasDir).teams });
  }

  /**
   * Hires one candidate of a pending group: closes the group, writes `<personasDir>/<id>.md` (never overwriting) and
   * loads the persona into the live list. If the write or parse fails the group is reopened, so nothing stays
   * half-hired. The file is left uncommitted. Throws `Conflict` unless the group is pending, the candidate is in it,
   * the group still validates and the file does not exist yet.
   */
  hireCandidate(groupId: string, draftId: string): Persona {
    const d = this.deps;
    const group = d.offers.get(groupId);
    if (!group) throw new NotFound(groupId);
    const chosen = group.status === 'pending' ? group.candidates.find((c) => c.draft.id === draftId) : undefined;
    if (!chosen) throw new Conflict('the group is not pending or does not offer that candidate');
    const v = this.validateGroup({ candidates: group.candidates.map((c) => ({ draft: c.draft, pitch: c.pitch, reasons: c.reasons })) }, group.channel);
    if (!v.ok) throw new Conflict(`offer is no longer valid: ${v.errors.join('; ')}`);

    const file = `${draftId}.md`;
    const full = path.join(d.personasDir, file);
    const shown = repoRelative(d.repoRoot, full);
    // Decided before the file exists, so a second hire of the same group cannot race this one.
    const decided = d.offers.decide(groupId, 'hired', draftId);
    let persona: Persona;
    try {
      fs.mkdirSync(d.personasDir, { recursive: true });
      try {
        fs.writeFileSync(full, renderPersonaFile(chosen.draft), { flag: 'wx' });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Conflict(`${shown} already exists`);
        throw e;
      }
      try {
        persona = parsePersona(fs.readFileSync(full, 'utf8'), file);
      } catch (e) {
        fs.rmSync(full, { force: true });
        throw new Error(`the rendered persona file did not parse: ${errText(e)}`);
      }
    } catch (e) {
      d.offers.reopen(groupId);
      throw e;
    }
    d.personas.push(persona);
    d.emit({ type: 'offer', group: decided });
    d.emit({ type: 'persona', persona: personaEvent(persona) });
    const others = group.candidates.filter((c) => c !== chosen).map((c) => c.draft.name).join(', ');
    this.post({
      channel: group.channel, author: 'system', kind: 'status',
      text: `Hired ${persona.name} (${persona.role}). ${shown} is written; commit it to keep ${persona.name}. Not hired: ${others}.`,
    });
    // The status line is for the developer; HR learns of the hire with its next turn, as it learns of a rejection.
    if (group.channel.startsWith('dm-')) {
      this.notes.add(`${group.channel.slice(3)}::${group.channel}`,
        `[team note] The developer hired ${persona.name} (id ${persona.id}, ${persona.role}); ${persona.name} is on the team now.${others ? ` Not hired: ${others}.` : ''}`);
    }
    return persona;
  }

  interviewSession(id: string): Recruitment | undefined {
    return this.interviewDesk.session(id);
  }

  interviews(): Recruitment[] {
    return this.interviewDesk.list();
  }

  /** Opens the recruitment interview for a pending offer group, or returns the one that already interviews it. */
  startInterview(groupId: string): Recruitment {
    return this.interviewDesk.start(groupId);
  }

  /** Rejects one candidate of a recruitment; throws `NotFound`, `Conflict` or `BadRequest` (reason). */
  rejectCandidate(id: string, draft: string, reason?: unknown): Recruitment {
    return this.interviewDesk.reject(id, draft, reason);
  }

  /** Hires one candidate from its interview; throws `NotFound` or `Conflict`, and on a failed hire changes nothing. */
  hireFromInterview(id: string, draft: string): Persona {
    return this.interviewDesk.hire(id, draft);
  }

  /** Groups still waiting for the developer. */
  pendingOffers(): OfferGroup[] {
    return this.deps.offers.pending();
  }

  /** Closes a pending group without hiring. Throws `Conflict` unless the group is pending. */
  discardGroup(groupId: string): OfferGroup {
    const d = this.deps;
    const group = d.offers.get(groupId);
    if (!group) throw new NotFound(groupId);
    if (group.status !== 'pending') throw new Conflict(`the group is already ${group.status}`);
    const decided = d.offers.decide(groupId, 'discarded');
    d.emit({ type: 'offer', group: decided });
    this.post({ channel: group.channel, author: 'system', kind: 'status', text: `Candidates for ${group.candidates[0]!.draft.role} discarded.` });
    this.interviewDesk.noteDiscard(groupId);
    return decided;
  }

  /** HR's list_skills, from `/internal/skills`: the catalog entries matching `query`. */
  skills(query: string): SkillEntry[] {
    return searchSkills(buildSkillCatalog({ repoRoot: this.deps.repoRoot, pluginsDir: this.deps.pluginsDir }), query);
  }

  /** A Developer's declare_files, from `/internal/files`. */
  declareFiles(author: string, channel: string, files: unknown): DeclareFilesResult {
    return this.desk.declareFiles(author, channel, files);
  }

  /** The PM's open_draft_pr, from `/internal/pr`. */
  openDraftPr(author: string, channel: string, body: unknown): Promise<OpenPrResult> {
    return this.desk.openDraftPr(author, channel, body);
  }

  /** Answers an open overlap card. Throws `Conflict` when none is open. */
  resolveOverlap(id: string, action: 'parallel' | 'hold'): Ticket {
    return this.desk.resolveOverlap(id, action);
  }

  /** Releases every ticket held by `ticketId`; also called when its draft PR is opened. */
  releaseHeldBy(ticketId: string): void {
    this.desk.releaseHeldBy(ticketId);
  }

  /** Queues a one-line note about a decided agreement, prefixed to that persona's next direct-channel turn (persisted in the state dir). */
  noteAgreement(a: Agreement): void {
    const line = a.status === 'accepted'
      ? `[team note] The developer accepted this agreement; it is now in force: ${a.rule} (because ${a.why}).`
      : `[team note] The developer rejected the proposed agreement: ${a.rule}.`;
    const key = `${a.persona}::dm-${a.persona}`;
    this.notes.add(key, line);
  }

  /**
   * A non-PM persona took a task from the developer in its direct channel: tell the PM (status line plus a note for
   * its next direct turn). Returns false when no PM is loaded. Throws `Forbidden` for the PM itself.
   */
  noteDirectTask(personaId: string, summary: string): boolean {
    const persona = this.deps.personas.find((p) => p.id === personaId);
    if (!persona) throw new Error(`unknown persona: ${personaId}`);
    if (persona.role === 'PM') throw new Forbidden('the PM does not note direct tasks to itself');
    const pm = this.deps.personas.find((p) => p.role === 'PM');
    if (!pm) return false;
    this.post({
      channel: `dm-${pm.id}`, author: 'system', kind: 'status',
      text: `${persona.name} took a direct task from you: ${summary}`,
    });
    this.notes.add(`${pm.id}::dm-${pm.id}`, `[team note] ${persona.name} took a direct task from the developer: ${summary}.`);
    return true;
  }

  /**
   * HR's forward_message: at the developer's request (in HR's own direct channel), posts `text` into another persona's
   * direct chat, signed by HR, and wakes that persona there. HR only, from `dm-<hr>`; the recipient must be another
   * loaded persona; text 1-4000 characters.
   */
  forwardMessage(author: string, channel: string, input: unknown): { ok: true; persona: string } | { ok: false; status: 400 | 403; error: string } {
    const hr = this.deps.personas.find((p) => p.id === author);
    if (!hr || hr.role !== 'HR' || channel !== `dm-${hr.id}`) return { ok: false, status: 403, error: 'only HR can forward, from its own channel' };
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const to = this.deps.personas.find((p) => p.id === o.persona);
    if (!to || to.id === hr.id) return { ok: false, status: 400, error: `persona must be another team member's id, got ${String(o.persona)}` };
    const text = typeof o.text === 'string' ? o.text.trim() : '';
    if (text.length < 1 || text.length > 4000) return { ok: false, status: 400, error: 'text must be 1-4000 characters' };
    this.post({ channel: `dm-${to.id}`, author: hr.id, kind: 'text', text: `Forwarded by ${hr.name} at the developer's request: ${text}` });
    this.post({ channel, author: 'system', kind: 'status', text: `Forwarded to ${to.name}.` });
    this.enqueue(to, `dm-${to.id}`, `[forwarded by ${hr.name} at the developer's request] ${text}`);
    return { ok: true, persona: to.id };
  }

  /** Tells the persona the developer's decision on its tool request, as a turn in the channel it asked from. */
  noteApproval(a: Approval): void {
    const persona = this.deps.personas.find((p) => p.id === a.persona);
    if (!persona) return;
    let prefix = '[team note]';
    if (!a.channel.startsWith('dm-')) {
      const ticket = this.deps.tickets.get(a.channel);
      if (!ticket) return;
      prefix = `[${ticket.key} · team note]`;
    }
    const text = a.status === 'approved'
      ? `${prefix} The developer approved ${a.tool} for this channel. Retry what needed it.`
      : `${prefix} The developer denied ${a.tool}. Continue without it or ask why.`;
    this.enqueue(persona, a.channel, text);
  }

  /** Resolves when every queue is empty. */
  async idle(): Promise<void> {
    for (;;) {
      const pending = [...this.chains.values()];
      await Promise.all(pending);
      if ([...this.chains.values()].every((c, i) => c === pending[i]) && this.chains.size === pending.length) return;
    }
  }

  /**
   * One chain per (persona, channel): turns of one key run in order, different keys in parallel.
   * `auto` marks the automatic continuation after a per-turn limit; it never continues itself.
   */
  private enqueue(persona: Persona, channel: string, input: string, auto = false): void {
    const key = `${persona.id}::${channel}`;
    const prev = this.chains.get(key) ?? Promise.resolve();
    this.inFlight.set(channel, (this.inFlight.get(channel) ?? 0) + 1);
    this.personaInFlight.set(persona.id, (this.personaInFlight.get(persona.id) ?? 0) + 1);
    const next = prev.then(() => {
      if (auto) this.autoQueued.delete(key);
      return this.turn(persona, channel, input, auto);
    }).catch((e) => {
      try {
        this.post({
          channel, author: 'system', kind: 'system', text: `${persona.name} could not finish: ${errText(e)}`,
          ...(channel.startsWith('iv-') ? { candidate: persona.id } : {}),
        });
        this.deps.emit({ type: 'status', persona: persona.id, channel, status: 'idle' });
      } catch { /* never let logging break the chain */ }
    }).finally(() => {
      // Here, not in turn(): a turn that fails while it is prepared, before its run, must still end an ideas turn.
      if (channel.startsWith('bs-')) {
        try { this.brainstormDesk.turnEnded(persona.id, channel); } catch { /* never let it break the chain */ }
      }
      this.inFlight.set(channel, (this.inFlight.get(channel) ?? 1) - 1);
      this.personaInFlight.set(persona.id, (this.personaInFlight.get(persona.id) ?? 1) - 1);
    });
    this.chains.set(key, next);
  }

  private resolve(channel: string): Persona {
    const id = channel.startsWith('dm-') ? channel.slice(3) : '';
    const persona = this.deps.personas.find((p) => p.id === id);
    if (!persona) throw new Error(`unknown channel: ${channel}`);
    return persona;
  }

  private post(m: Omit<Message, 'id' | 'at'>): Message {
    const message = this.deps.log.append(m);
    this.deps.emit({ type: 'message', message });
    return message;
  }

  private async turn(persona: Persona, channel: string, input: string, auto: boolean): Promise<void> {
    const d = this.deps;
    const ticket = channel.startsWith('dm-') ? undefined : d.tickets.get(channel);
    const session = channel.startsWith('fb-') ? this.feedbackDesk.session(channel) : undefined;
    const scouting = channel.startsWith('sc-') ? this.scoutingDesk.session(channel) : undefined;
    const training = channel.startsWith('tr-') ? this.trainingDesk.session(channel) : undefined;
    const brainstorm = channel.startsWith('bs-') ? this.brainstormDesk.session(channel) : undefined;
    // A recruitment candidate: not a persona yet, so no team tools, stats, agreements or digest.
    const iv = channel.startsWith('iv-') ? this.interviewDesk.session(channel) : undefined;
    if (iv && !this.interviewDesk.admit(iv.id, persona.id)) return;
    if (ticket && !this.desk.admit(persona, ticket.id)) return;
    if (session && !this.feedbackDesk.admit(persona, session.id)) return;
    if (scouting && !this.scoutingDesk.admit(persona, scouting.id)) return;
    if (training && !this.trainingDesk.admit(persona, training.id)) return;
    if (brainstorm && !this.brainstormDesk.admit(persona, brainstorm.id)) return;
    // Ticket and session channels keep a transcript: activity lines, and the final reply as activity.
    const team = ticket !== undefined || session !== undefined || scouting !== undefined || training !== undefined || brainstorm !== undefined;
    const cwd = ticket?.worktree ?? d.repoRoot;
    if (ticket?.worktree && !fs.existsSync(cwd)) {
      this.post({
        channel, author: 'system', kind: 'system',
        text: `${persona.name} could not start: the worktree ${cwd} is missing.`,
      });
      return;
    }
    d.emit({ type: 'status', persona: persona.id, channel, status: 'working' });
    const logStart = ticket ? d.log.list(channel).length : 0;
    const promptFile = path.join(d.runDir, `${persona.id}-${channel}.prompt.md`);
    fs.mkdirSync(d.runDir, { recursive: true });
    const nameOf = (id: string) => d.personas.find((p) => p.id === id)?.name ?? id;
    const dm = channel.startsWith('dm-');
    const digest = iv ? '' : buildDigest(persona.id, channel, d.tickets.list(), (c) => d.log.list(c), nameOf, dm);
    // A DM turn runs in the main checkout; it may read its own tickets' worktrees, where their specs and code live.
    const addDirs = dm
      ? d.tickets.list().flatMap((t) => (t.members.includes(persona.id) && t.worktree && fs.existsSync(t.worktree) ? [t.worktree] : []))
      : [];
    fs.writeFileSync(promptFile, iv
      ? buildInterviewPrompt(persona, { key: iv.key, role: iv.role, team: d.personas, teams: loadTeams(d.personasDir).teams, ...this.interviewDesk.briefing(iv, persona.id), language: d.preferences.get().language })
      : buildSystemPrompt(persona, d.agreements.accepted(persona.id), { ticket, feedback: session, scouting, training, brainstorm, channel, language: d.preferences.get().language, digest, team: d.personas, teams: loadTeams(d.personasDir).teams }));
    let mcpConfigFile: string;
    if (iv) {
      mcpConfigFile = path.join(d.runDir, `${persona.id}-${channel}.mcp.json`);
      fs.writeFileSync(mcpConfigFile, JSON.stringify({ mcpServers: {} }), { mode: 0o600 });
    } else {
      mcpConfigFile = d.mcpConfig(persona.id, channel);
    }

    const author = (kind: Message['kind'], text: string, who = persona.id) =>
      this.post({ channel, author: who, kind, text, ...(iv ? { candidate: persona.id } : {}) });

    const exec = (text: string) => {
      // Counted when the run starts, in the same tick as admit(), so parallel turns cannot overshoot the cap.
      if (ticket) this.desk.countTurn(ticket.id);
      if (session) this.feedbackDesk.countTurn(session.id);
      if (scouting) this.scoutingDesk.countTurn(scouting.id);
      if (training) this.trainingDesk.countTurn(training.id);
      if (brainstorm) this.brainstormDesk.countTurn(brainstorm.id);
      const s = d.sessions.get(persona.id, channel);
      return d.run({
        bin: d.bin,
        args: buildArgs({
          persona, sessionId: s.sessionId, started: s.started, promptFile,
          mcpConfigFile,
          // R-F1: a persona that reads the web gets no other tool, not even one approved before the rule.
          extraTools: iv || persona.tools.some(isWebTool) ? [] : d.approvals.granted(persona.id, channel),
          addDirs,
          ...(iv ? { team: false } : {}),
        }),
        cwd,
        input: text,
        maxTurns: persona.traits.turnsPerTask,
        timeoutMs: d.turnTimeoutMs,
        onEvent: (e) => {
          if (e.kind === 'init') d.sessions.markStarted(persona.id, channel);
          if (e.kind === 'activity') {
            d.emit({ type: 'activity', persona: persona.id, channel, text: e.text });
            if (team) author('activity', e.text);
          }
        },
      });
    };

    const key = `${persona.id}::${channel}`;
    const taken = this.notes.take(key);
    const requeue = () => this.notes.restore(key, taken);

    try {
      if (!iv) d.stats.turn(persona.id, ticket?.key);
      // Counted here, not in exec(): a compaction is not one of the candidate's turns.
      if (iv) this.interviewDesk.countTurn(iv.id, persona.id);
      const r = await exec(taken.length > 0 ? `${taken.join('\n')}\n\n${input}` : input);
      if (!iv && r.costUsd !== undefined) d.stats.cost(persona.id, r.costUsd, true);
      if (!iv && !r.ok && r.text.startsWith(PER_TURN_LIMIT)) d.stats.turnsPerTaskStop(persona.id);
      // Denied calls are otherwise silent: the persona only sees an error and the developer nothing.
      for (const den of r.denials ?? []) {
        const line = `${persona.name} was denied ${den.tool}: ${den.input.slice(0, 120)}`;
        if (team) author('activity', line);
        else author('system', line, 'system');
      }
      if (!r.ok && !r.sessionCreated) requeue();
      if (ticket && !r.ok && r.text.startsWith(PER_TURN_LIMIT) && !auto && !this.autoQueued.has(key)) {
        // One automatic continuation, counted against the ticket cap like any turn; a second limit hit in a row stops here.
        this.autoQueued.add(key);
        this.enqueue(persona, channel, `[${ticket.key} · team note] You hit your per-turn limit; continue where you left off.`, true);
      }
      if (r.ok) {
        d.sessions.markStarted(persona.id, channel);
        // In a ticket the final reply is transcript only: everything that matters went through post_message.
        if (team) author('activity', `${persona.name} finished: ${r.text.slice(0, 300)}`);
        else author('text', r.text);
      } else {
        if (r.sessionCreated) d.sessions.markStarted(persona.id, channel);
        author('system', `${persona.name} could not finish: ${r.text || 'no output'}`, 'system');
      }

      const ratio = r.contextTokens / d.contextWindow;
      if (ratio >= d.settings.get().compactAt) {
        try {
          const c = await exec(compactInstruction(persona));
          if (!iv && c.costUsd !== undefined) d.stats.cost(persona.id, c.costUsd, false);
          if (c.ok) {
            if (!iv) d.stats.compaction(persona.id, channel);
            author('status', `Compacted ${persona.name}'s context at ${Math.round(ratio * 100)}%.`, 'system');
          }
          else author('system', `${persona.name} could not compact: ${c.text || 'no output'}`, 'system');
        } catch (e) {
          author('system', `${persona.name} could not compact: ${errText(e)}`, 'system');
        }
      }
    } catch (e) {
      requeue();
      author('system', `${persona.name} could not finish: ${errText(e)}`, 'system');
    } finally {
      if (ticket) this.signalIdle(persona, ticket, logStart);
      d.emit({ type: 'status', persona: persona.id, channel, status: 'idle' });
    }
  }

  /**
   * After a ticket turn that stored no team message, with no other turn of the ticket queued or running (this one
   * still counts itself), nothing will move the ticket on: tell the developer instead of going quiet.
   */
  private signalIdle(persona: Persona, ticket: Ticket, logStart: number): void {
    const d = this.deps;
    if ((this.inFlight.get(ticket.id) ?? 0) > 1) return;
    if (d.tickets.get(ticket.id)?.status !== 'open') return;
    if (d.log.list(ticket.id).slice(logStart).some((m) => m.author === persona.id && m.kind === 'team')) return;
    this.post({
      channel: ticket.id, author: 'system', kind: 'system',
      text: `${persona.name} finished without passing anything on; ${ticket.key} is idle. @mention someone to resume.`,
    });
  }
}

/** How the runner's result text starts when a turn stops at the persona's `turnsPerTask`. */
const PER_TURN_LIMIT = 'Stopped: turn cap of';

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
