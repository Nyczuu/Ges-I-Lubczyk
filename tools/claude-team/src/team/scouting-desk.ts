import fs from 'node:fs';
import path from 'node:path';
import { AlreadyDecided, NotFound } from '../state/agreements.ts';
import { buildMarketplaceCatalog, isSafeRepo, registeredMarketplaces, searchMarketplaces } from '../hr/marketplaces.ts';
import { buildSkillCatalog } from '../hr/skills.ts';
import { appendPersonaUse, personaEvent, repoRelative } from '../personas-edit.ts';
import { parsePersona } from '../personas.ts';
import { validateCard } from '../scout/card.ts';
import { scout, searchMarketplaceRepos } from '../scout/github.ts';
import { ScoutError } from '../scout/run.ts';
import { fetchSource } from '../scout/source.ts';
import type { RouterDeps } from '../router.ts';
import type { MarketplacePlugin, Message, Persona, RepoHit, ScoutingSession, SourceFetch, SuggestionCard, Ticket } from '../types.ts';
import { deliverTeamMessage, openQuestionFor } from './delivery.ts';
import { splitMention } from './mention.ts';
import { renderForInput, validateTeamMessage } from './messages.ts';
import { BadRequest, Conflict, type DeskHost, type PostTeamResult } from './ticket-router.ts';

export const SCOUTING_TURN_CAP = 30;
export const MAX_REQUEST = 1000;
const MAX_PERSONAS = 6;
const MAX_REASON = 300;
const MAX_NOTES = 600;
const MAX_QUERY = 200;
const CARD_TURN_LIMIT = 'Turn limit reached; decide the suggestion cards.';
const SCOUTING_DONE = 'Scouting done.';

type Failure = { ok: false; status: 400 | 403; error: string };
export type CardResult = { ok: true; card: SuggestionCard } | Failure;
export type ScoutingCloseResult = { ok: true; session: ScoutingSession } | Failure;
export type StartScoutingResult = { ok: true; session: ScoutingSession } | { ok: false; status: 400 | 403 | 404 | 409; error: string };
export type GithubResult = { ok: true; hits: RepoHit[] } | Failure;
export type RepoListResult = { ok: true; repos: string[] } | Failure;
export type MarketplaceResult = { ok: true; plugins: MarketplacePlugin[] } | Failure;
export type FetchResult = {
  ok: true; path: string; sha: string; marketplace: SourceFetch['marketplace'] | null; external: string[]; links: string[]; risky: string[];
} | Failure;
export type ReviewResult = { ok: true } | Failure;

/** Who the three scouting members are, by role. */
const ROLES = [
  { role: 'HR', article: 'an HR' },
  { role: 'R&D', article: 'an R&D' },
  { role: 'AI Engineer', article: 'an AI Engineer' },
] as const;

const isLive = (s: ScoutingSession): boolean => s.status === 'open' || s.status === 'proposed';

/** A caller error from the scouting tools as a 400; anything else is a real failure and is rethrown. */
function asFailure(e: unknown): Failure {
  if (e instanceof ScoutError || e instanceof BadRequest) return { ok: false, status: 400, error: e.message };
  throw e;
}

const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Skill-scouting rules (`sc-NNN` channels): HR, R&D and the AI Engineer, their tools, the turn cap and the suggestion cards. */
export class ScoutingDesk {
  private host: DeskHost;

  constructor(host: DeskHost) {
    this.host = host;
  }

  private get d(): RouterDeps {
    return this.host.deps;
  }

  private persona(id: string): Persona | undefined {
    return this.d.personas.find((p) => p.id === id);
  }

  private name(id: string): string {
    return this.persona(id)?.name ?? id;
  }

  private emit(session: ScoutingSession, card?: SuggestionCard): void {
    this.d.emit({ type: 'scouting', session, ...(card ? { card } : {}) });
  }

  /** The session as a ticket, only so the ticket-channel validator and renderer can be reused: members are HR, R&D and the AI Engineer. */
  private asTicket(s: ScoutingSession): Ticket {
    return {
      id: s.id, key: s.key, title: `Skill scouting for ${s.personas.map((p) => this.name(p)).join(', ')}`, openedBy: s.hr, at: s.at,
      status: 'open', members: [s.hr, s.rnd, s.aie], turnsUsed: s.turnsUsed, turnCap: SCOUTING_TURN_CAP,
    };
  }

  private inSession(s: ScoutingSession, id: string): boolean {
    return id === s.hr || id === s.rnd || id === s.aie;
  }

  private existing(id: string): ScoutingSession {
    const s = this.d.scouting.get(id);
    if (!s) throw new NotFound(id);
    return s;
  }

  /**
   * Opens a session for 1-6 personas and wakes HR. Throws `BadRequest`, `NotFound` (unknown persona) or `Conflict`
   * (HR, R&D or the AI Engineer not hired, or a persona already in a live session). `hr` picks the HR persona when HR
   * itself starts it.
   */
  start(o: { personas: string[]; request: string; origin: ScoutingSession['origin']; includeSkipped?: boolean; hr?: string }): ScoutingSession {
    if (!Array.isArray(o.personas) || o.personas.length < 1 || o.personas.length > MAX_PERSONAS || o.personas.some((p) => typeof p !== 'string')) {
      throw new BadRequest(`personas must be 1 to ${MAX_PERSONAS} persona ids`);
    }
    const ids = [...new Set(o.personas)];
    for (const id of ids) if (!this.persona(id)) throw new NotFound(id);
    const request = typeof o.request === 'string' ? o.request.trim() : '';
    if (request.length < 1 || request.length > MAX_REQUEST) throw new BadRequest(`request must be 1 to ${MAX_REQUEST} characters`);
    const live = this.d.scouting.all().filter(isLive);
    for (const id of ids) {
      const busy = live.find((s) => s.personas.includes(id));
      if (busy) throw new Conflict(`${this.name(id)} already has scouting session ${busy.key}`);
    }
    const [hr, rnd, aie] = ROLES.map((r) => (r.role === 'HR' && o.hr ? this.persona(o.hr) : this.d.personas.find((p) => p.role === r.role)));
    const missing = ROLES.filter((_, i) => ![hr, rnd, aie][i]).map((r) => r.article);
    if (missing.length > 0) throw new Conflict(`hire ${andList(missing)} persona first`);

    const session = this.d.scouting.open({
      personas: ids, hr: hr!.id, rnd: rnd!.id, aie: aie!.id, request, origin: o.origin, includeSkipped: o.includeSkipped === true,
    });
    this.emit(session);
    const names = ids.map((id) => this.name(id)).join(', ');
    // The developer's request is theirs; when HR starts it, the line is HR's own note.
    this.host.post(o.origin === 'developer'
      ? { channel: session.id, author: 'you', kind: 'text', text: request, to: hr!.id }
      : { channel: session.id, author: hr!.id, kind: 'text', text: `Scouting for ${names}: ${request}` });
    this.host.enqueue(hr!, session.id, `[${session.key} · scouting] Skills for ${names}: ${request}`);
    return session;
  }

  /** HR's start_scouting: from its own direct channel, or from a live feedback session it runs about `persona`. */
  startFromPersona(author: string, channel: string, input: { persona?: unknown; gap?: unknown }): StartScoutingResult {
    const hr = this.persona(author);
    if (!hr || hr.role !== 'HR') return { ok: false, status: 403, error: 'only HR can start skill scouting' };
    const subject = typeof input.persona === 'string' ? input.persona : '';
    let origin: ScoutingSession['origin'];
    if (channel === `dm-${author}`) {
      origin = 'hr';
    } else {
      const fb = this.d.feedback.get(channel);
      const live = fb !== undefined && (fb.status === 'open' || fb.status === 'proposed');
      if (!live || fb.hr !== author || fb.persona !== subject) {
        return { ok: false, status: 403, error: 'start scouting from your own channel, or from a feedback session about that persona' };
      }
      origin = 'feedback';
    }
    try {
      return { ok: true, session: this.start({ personas: [subject], request: typeof input.gap === 'string' ? input.gap : '', origin, hr: author }) };
    } catch (e) {
      if (e instanceof BadRequest) return { ok: false, status: 400, error: e.message };
      if (e instanceof NotFound) return { ok: false, status: 404, error: `unknown persona ${subject}` };
      if (e instanceof Conflict) return { ok: false, status: 409, error: e.message };
      throw e;
    }
  }

  /** Developer message: to the asker when it answers an open question, else to a leading `@<id>` member, else to HR. */
  developerMessage(session: ScoutingSession, text: string, replyTo?: string): Message {
    if (!isLive(session)) throw new Conflict(`${session.key} is ${session.status}`);
    const log = this.d.log.list(session.id);
    const question = openQuestionFor(log, replyTo, (id) => this.inSession(session, id));

    let to = session.hr;
    let body = text;
    if (question) {
      to = question.author;
    } else {
      const m = splitMention(text, (id) => this.inSession(session, id));
      if (m) {
        to = m.id;
        body = m.body;
      }
    }
    const target = this.persona(to);
    if (!target) throw new Error(`unknown persona: ${to}`);
    const message = this.host.post({
      channel: session.id, author: 'you', kind: 'text', text: body, to, ...(replyTo ? { replyTo } : {}),
    });
    this.host.enqueue(target, session.id, renderForInput(message, { personas: this.d.personas, ticket: this.asTicket(session), question }));
    return message;
  }

  /** A persona's post_message into a scouting channel. */
  postTeam(author: string, channel: string, input: unknown): PostTeamResult {
    const session = this.d.scouting.get(channel);
    if (!session) return { ok: false, status: 400, error: `unknown channel ${channel}` };
    const persona = this.persona(author);
    if (!persona || !this.inSession(session, author)) return { ok: false, status: 403, error: `not a member of ${session.key}` };
    if (!isLive(session)) return { ok: false, status: 403, error: `${session.key} is ${session.status}` };

    // HR owns the conversation with the developer; R&D and the AI Engineer go through HR. An escalation after two
    // rounds with HR is the validator's rewrite, not the author's choice, so only the `to` the author wrote is checked.
    const rawTo = typeof input === 'object' && input !== null ? (input as { to?: unknown }).to : undefined;
    if (rawTo === 'you' && author !== session.hr) {
      return { ok: false, status: 403, error: `ask ${this.name(session.hr)}; HR talks to the developer` };
    }
    const log = this.d.log.list(channel);
    const members = this.d.personas.filter((p) => this.inSession(session, p.id));
    const v = validateTeamMessage(input, { author: persona, ticket: this.asTicket(session), personas: members, channelLog: log });
    if (!v.ok) return { ok: false, status: 400, error: v.error };

    const { message } = deliverTeamMessage(this.host, {
      ticket: this.asTicket(session), author: persona, log, message: v.message,
      mirror: (_t, asker, text) => this.host.post({
        channel: `dm-${session.hr}`, author: 'system', kind: 'status', text: `${asker} asks you in ${session.key}: ${text.slice(0, 120)}`,
      }),
    });
    return { ok: true, message, escalated: message.escalatedFrom !== undefined };
  }

  /** The live session `channel` when `author` holds `role` in it; undefined otherwise. */
  private member(author: string, channel: string, role: 'hr' | 'rnd' | 'aie'): ScoutingSession | undefined {
    const s = this.d.scouting.get(channel);
    const want = { hr: 'HR', rnd: 'R&D', aie: 'AI Engineer' }[role];
    return s && s[role] === author && this.persona(author)?.role === want && isLive(s) ? s : undefined;
  }

  /**
   * Whether `author` holds `role` (R&D or AI Engineer) in the live scouting or training session `channel`: their tools
   * serve both kinds of session.
   */
  private researcher(author: string, channel: string, role: 'rnd' | 'aie'): boolean {
    if (this.member(author, channel, role)) return true;
    const t = this.d.training.get(channel);
    const want = { rnd: 'R&D', aie: 'AI Engineer' }[role];
    return t !== undefined && t[role] === author && this.persona(author)?.role === want && (t.status === 'open' || t.status === 'proposed');
  }

  /** HR's propose_skills: one card for one of the session's personas, every item validated for trust. */
  proposeCard(author: string, channel: string, input: unknown): CardResult {
    const session = this.member(author, channel, 'hr');
    if (!session) return { ok: false, status: 403, error: 'only HR can propose skills, in its own open scouting session' };
    const o = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
    for (const k of Object.keys(o)) if (k !== 'persona' && k !== 'items') return { ok: false, status: 400, error: `unknown field ${k}` };
    const subject = typeof o.persona === 'string' && session.personas.includes(o.persona) ? this.persona(o.persona) : undefined;
    if (!subject) return { ok: false, status: 400, error: `persona must be one of ${session.personas.join(', ')}` };
    let items;
    try {
      items = validateCard(o.items, {
        persona: subject, session,
        installed: buildSkillCatalog({ repoRoot: this.d.repoRoot, pluginsDir: this.d.pluginsDir }),
        catalog: buildMarketplaceCatalog(this.d.pluginsDir),
        registered: registeredMarketplaces(this.d.pluginsDir),
        skipped: this.d.scouting.skipped(subject.id),
        latestFetch: (repo) => this.d.scouting.latestFetch(repo),
        latestReview: (repo) => this.d.scouting.latestReview(repo),
      });
    } catch (e) {
      return asFailure(e);
    }
    const card = this.d.scouting.propose({ session: session.id, persona: subject.id, items });
    // The session and card first, so the card message never arrives before what it shows.
    this.emit(this.existing(session.id), card);
    this.host.post({ channel, author, kind: 'scouting', text: `Skill suggestions for ${subject.name}`, cardId: card.id });
    return { ok: true, card };
  }

  /** HR ends an open session without suggestions. */
  closeSession(author: string, channel: string, reason: unknown): ScoutingCloseResult {
    const session = this.member(author, channel, 'hr');
    if (!session) return { ok: false, status: 403, error: 'only HR can close its own open scouting session' };
    if (session.status !== 'open') return { ok: false, status: 403, error: `${session.key} is ${session.status}; the developer decides its suggestion cards` };
    if (typeof reason !== 'string' || reason.trim() === '' || /[\r\n]/.test(reason) || reason.length > MAX_REASON) {
      return { ok: false, status: 400, error: `reason must be a single line of 1 to ${MAX_REASON} characters` };
    }
    const closed = this.d.scouting.setStatus(session.id, 'closed');
    this.emit(closed);
    this.host.post({ channel, author: 'system', kind: 'status', text: `No suggestions: ${reason.trim()}` });
    return { ok: true, session: closed };
  }

  /** R&D's search_github: repositories by topic or query, with star growth from the snapshots. */
  async searchGithub(author: string, channel: string, q: { topic?: unknown; query?: unknown }): Promise<GithubResult> {
    if (!this.researcher(author, channel, 'rnd')) return { ok: false, status: 403, error: 'only R&D can search GitHub, in its open scouting or training session' };
    const topic = typeof q.topic === 'string' ? q.topic : undefined;
    const query = typeof q.query === 'string' ? q.query : undefined;
    try {
      return { ok: true, hits: await scout(this.d.runner, this.d.snapshots, { ...(topic !== undefined ? { topic } : {}), ...(query !== undefined ? { query } : {}) }) };
    } catch (e) {
      return asFailure(e);
    }
  }

  /** R&D's search_marketplace_repos: repositories that carry a plugin marketplace. */
  async searchMarketplaceRepos(author: string, channel: string, query: unknown): Promise<RepoListResult> {
    if (!this.researcher(author, channel, 'rnd')) return { ok: false, status: 403, error: 'only R&D can search GitHub, in its open scouting or training session' };
    try {
      return { ok: true, repos: await searchMarketplaceRepos(this.d.runner, typeof query === 'string' && query !== '' ? query : undefined) };
    } catch (e) {
      return asFailure(e);
    }
  }

  /** R&D's search_marketplaces: the plugins of every locally known marketplace. */
  searchMarketplaces(author: string, channel: string, query: unknown): MarketplaceResult {
    if (!this.researcher(author, channel, 'rnd')) return { ok: false, status: 403, error: 'only R&D can search the marketplaces, in its open scouting or training session' };
    const q = query === undefined ? '' : query;
    if (typeof q !== 'string' || q.length > MAX_QUERY) return { ok: false, status: 400, error: `query must be at most ${MAX_QUERY} characters` };
    return { ok: true, plugins: searchMarketplaces(buildMarketplaceCatalog(this.d.pluginsDir), q) };
  }

  /** The AI Engineer's fetch_source: a shallow clone into the cache, scanned, noted as the repo's latest fetch. */
  async fetchSource(author: string, channel: string, repo: unknown): Promise<FetchResult> {
    if (!this.researcher(author, channel, 'aie')) return { ok: false, status: 403, error: 'only the AI Engineer can fetch a source, in its open scouting or training session' };
    let f: SourceFetch;
    try {
      f = await fetchSource({
        run: this.d.runner, cacheDir: this.d.scoutCache, repo: typeof repo === 'string' ? repo : '', by: author,
        ...(this.d.scoutMaxKb !== undefined ? { maxKb: this.d.scoutMaxKb } : {}),
      });
    } catch (e) {
      return asFailure(e);
    }
    this.d.scouting.noteFetch(f);
    this.host.post({ channel, author: 'system', kind: 'status', text: `${this.name(author)} fetched ${f.repo}@${f.sha.slice(0, 7)} for review.` });
    return { ok: true, path: f.path, sha: f.sha, marketplace: f.marketplace ?? null, external: f.external ?? [], links: f.links ?? [], risky: f.risky };
  }

  /** The AI Engineer's record_review: a verdict on exactly the latest fetched sha. */
  recordReview(author: string, channel: string, input: unknown): ReviewResult {
    if (!this.researcher(author, channel, 'aie')) return { ok: false, status: 403, error: 'only the AI Engineer can record a review, in its open scouting or training session' };
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    if (typeof o.repo !== 'string' || !isSafeRepo(o.repo)) return { ok: false, status: 400, error: 'repo must be owner/name' };
    if (o.verdict !== 'ok' && o.verdict !== 'reject') return { ok: false, status: 400, error: 'verdict must be ok or reject' };
    if (typeof o.notes !== 'string' || o.notes.trim() === '' || o.notes.length > MAX_NOTES) {
      return { ok: false, status: 400, error: `notes must be 1 to ${MAX_NOTES} characters` };
    }
    const fetched = this.d.scouting.latestFetch(o.repo);
    if (!fetched || typeof o.sha !== 'string' || o.sha !== fetched.sha) return { ok: false, status: 400, error: 'fetch the source first' };
    this.d.scouting.noteReview({ repo: o.repo, sha: fetched.sha, verdict: o.verdict, notes: o.notes.trim(), by: author, at: new Date().toISOString() });
    this.host.post({
      channel, author: 'system', kind: 'status',
      text: `${this.name(author)} reviewed ${o.repo}@${fetched.sha.slice(0, 7)}: ${o.verdict}.`,
    });
    return { ok: true };
  }

  /**
   * The developer adds or skips one item. Add appends the `uses` entry to the persona file (once; an entry already
   * there is not written again) and logs it; skip remembers it so later cards leave it out. Throws `NotFound`,
   * `Conflict` (already decided the other way, or a superseded card) or `UnsupportedLayout`.
   */
  decideItem(cardId: string, itemId: string, action: 'add' | 'skip'): SuggestionCard {
    const d = this.d;
    const card = d.scouting.card(cardId);
    if (!card) throw new NotFound(cardId);
    const item = card.items.find((i) => i.id === itemId);
    if (!item) throw new NotFound(itemId);
    const session = this.existing(card.session);
    const status = action === 'add' ? 'added' : 'skipped';
    // A repeated click returns the card as it is, without writing again.
    if (item.status === status) return card;
    if (card.status !== 'pending' || item.status !== 'pending') throw new Conflict(`the suggestion is already ${card.status === 'superseded' ? 'superseded' : item.status}`);
    const persona = this.persona(card.persona);
    if (!persona) throw new Error(`unknown persona: ${card.persona}`);

    if (action === 'add') {
      const file = path.join(d.personasDir, persona.file);
      const { changed } = appendPersonaUse(file, item.uses);
      if (changed) {
        d.changes.append([{ persona: persona.id, field: 'uses', from: '', to: item.uses, by: `scouting ${session.key}`, at: new Date().toISOString() }]);
      }
      // The file is the truth: an entry already there (added by hand, say) still reaches the in-memory persona.
      const uses = parsePersona(fs.readFileSync(file, 'utf8'), persona.file).uses;
      if (uses.length !== persona.uses.length || uses.some((u, i) => u !== persona.uses[i])) {
        persona.uses = uses;
        d.emit({ type: 'persona', persona: personaEvent(persona) });
      }
      this.host.post({
        channel: session.id, author: 'system', kind: 'status',
        text: changed
          ? `Added ${item.uses} to ${persona.name}. ${repoRelative(d.repoRoot, file)} changed; commit it.`
          : `${item.uses} is already in ${persona.name}'s uses.`,
      });
    } else {
      d.scouting.skip(persona.id, item.uses);
    }
    let decided: SuggestionCard;
    try {
      decided = d.scouting.decideItem(cardId, itemId, status);
    } catch (e) {
      if (e instanceof AlreadyDecided) throw new Conflict('the suggestion is already decided');
      throw e;
    }
    this.emit(this.existing(session.id), decided);
    this.closeIfDone(session.id);
    return decided;
  }

  /**
   * Closes a live session once every persona in it has a card that is not superseded and none of those cards has a
   * pending item. A superseded card's items can no longer be decided, so they do not hold the session open.
   */
  private closeIfDone(id: string): void {
    const s = this.existing(id);
    if (!isLive(s)) return;
    const cards = this.d.scouting.allCards().filter((c) => c.session === id && c.status !== 'superseded');
    const done = s.personas.every((p) => cards.some((c) => c.persona === p)) && cards.every((c) => c.items.every((i) => i.status !== 'pending'));
    if (!done) return;
    this.emit(this.d.scouting.setStatus(id, 'closed'));
    this.host.post({ channel: id, author: 'system', kind: 'system', text: SCOUTING_DONE });
  }

  /** Called at the start of every session turn; false when the turn must not run. */
  admit(persona: Persona, id: string): boolean {
    const s = this.existing(id);
    if (!isLive(s)) {
      this.host.post({ channel: id, author: 'system', kind: 'system', text: `Dropped a turn for ${persona.name}: ${s.key} is closed.` });
      return false;
    }
    if (s.turnsUsed < SCOUTING_TURN_CAP) return true;
    if (this.d.scouting.pendingCards().some((c) => c.session === id)) {
      // The developer's pending cards are not ours to drop: skip the turn and say so once.
      if (!this.d.log.list(id).some((m) => m.kind === 'system' && m.text === CARD_TURN_LIMIT)) {
        this.host.post({ channel: id, author: 'system', kind: 'system', text: CARD_TURN_LIMIT });
      }
      return false;
    }
    const closed = this.d.scouting.setStatus(id, 'closed');
    this.emit(closed);
    this.host.post({ channel: id, author: 'system', kind: 'system', text: 'Scouting session closed: turn limit reached.' });
    return false;
  }

  countTurn(id: string): void {
    this.emit(this.d.scouting.countTurn(id));
  }

  /** Whether `personaId` may read `channel` as a member of the scouting session it is. */
  canRead(personaId: string, channel: string): boolean {
    const s = this.d.scouting.get(channel);
    return s !== undefined && this.inSession(s, personaId);
  }

  sessions(): ScoutingSession[] {
    return this.d.scouting.all();
  }

  pendingCards(): SuggestionCard[] {
    return this.d.scouting.pendingCards();
  }

  cards(): SuggestionCard[] {
    return this.d.scouting.allCards();
  }

  session(id: string): ScoutingSession | undefined {
    return this.d.scouting.get(id);
  }
}
