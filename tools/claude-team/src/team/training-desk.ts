import fs from 'node:fs';
import path from 'node:path';
import { AlreadyDecided, NotFound } from '../state/agreements.ts';
import { validateToolRequest } from '../state/approvals.ts';
import { buildMarketplaceCatalog, registeredMarketplaces } from '../hr/marketplaces.ts';
import { buildSkillCatalog } from '../hr/skills.ts';
import {
  appendPersonaDuties, appendPersonaTools, appendPersonaUse, applyPersonaEdit, personaEvent, repoRelative, UnsupportedLayout,
} from '../personas-edit.ts';
import { parsePersona } from '../personas.ts';
import { ScoutError } from '../scout/run.ts';
import { loadTeams, SPECIALTY_MAX } from '../teams.ts';
import { validateRecruit, validateTraining } from '../training/card.ts';
import { dutiesWithAddition, limitError } from '../training/limits.ts';
import type { RouterDeps } from '../router.ts';
import type { Change, FitRecord, Message, Persona, Team, Ticket, TrainingCard, TrainingSession } from '../types.ts';
import { deliverTeamMessage, openQuestionFor } from './delivery.ts';
import { splitMention } from './mention.ts';
import { renderForInput, validateTeamMessage } from './messages.ts';
import { BadRequest, Conflict, type DeskHost, type PostTeamResult } from './ticket-router.ts';

export const TRAINING_TURN_CAP = 30;
const MAX_REQUEST = 1000;
const MAX_LINE = 300;
const MAX_NOTES = 600;
const CARD_TURN_LIMIT = 'Turn limit reached; decide the training card.';

type Failure = { ok: false; status: 400 | 403; error: string };
export type TrainingCardResult = { ok: true; card: TrainingCard } | Failure;
export type TrainingSessionResult = { ok: true; session: TrainingSession } | Failure;
export type StartTrainingResult = { ok: true; session: TrainingSession } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

const ROLES = [
  { role: 'HR', article: 'an HR' },
  { role: 'R&D', article: 'an R&D' },
  { role: 'AI Engineer', article: 'an AI Engineer' },
] as const;

export const isLiveTraining = (s: TrainingSession): boolean => s.status === 'open' || s.status === 'proposed';
const andList = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const teamLabel = (t: Team): string => `${t.name} (${t.id})`;
const singleLine = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && !/[\r\n]/.test(v) && v.trim().length <= max;

/** A caller error from the card validators as a 400; anything else is a real failure and is rethrown. */
function asFailure(e: unknown): Failure {
  if (e instanceof ScoutError || e instanceof BadRequest) return { ok: false, status: 400, error: e.message };
  throw e;
}

/**
 * Persona training (`tr-NNN` channels): HR, R&D, the AI Engineer and the persona's team lead give one existing persona
 * a new function under hard limits, or send it to recruitment.
 */
export class TrainingDesk {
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

  private emit(session: TrainingSession, card?: TrainingCard): void {
    this.d.emit({ type: 'training', session, ...(card ? { card } : {}) });
  }

  private teams(): Team[] {
    return loadTeams(this.d.personasDir).teams;
  }

  /** HR, R&D, the AI Engineer and the lead, each once. */
  private members(s: TrainingSession): string[] {
    return [...new Set([s.hr, ...(s.rnd ? [s.rnd] : []), s.aie, ...(s.lead ? [s.lead] : [])])];
  }

  private inSession(s: TrainingSession, id: string): boolean {
    return this.members(s).includes(id);
  }

  /** The session as a ticket, only so the ticket-channel validator and renderer can be reused. */
  private asTicket(s: TrainingSession): Ticket {
    return {
      id: s.id, key: s.key, title: `Training for ${this.name(s.persona)}`, openedBy: s.hr, at: s.at,
      status: 'open', members: this.members(s), turnsUsed: s.turnsUsed, turnCap: TRAINING_TURN_CAP,
    };
  }

  private existing(id: string): TrainingSession {
    const s = this.d.training.get(id);
    if (!s) throw new NotFound(id);
    return s;
  }

  /**
   * Opens a session for one persona and wakes HR. Throws `NotFound` (unknown persona), `BadRequest` (HR as the subject,
   * a bad request) or `Conflict` (HR, R&D or the AI Engineer not hired, a live training or feedback session).
   */
  start(o: { persona: string; request: string; origin: TrainingSession['origin']; hr?: string }): TrainingSession {
    const subject = typeof o.persona === 'string' ? this.persona(o.persona) : undefined;
    if (!subject) throw new NotFound(String(o.persona));
    if (subject.role === 'HR') throw new BadRequest('HR runs training; it cannot be trained');
    const request = typeof o.request === 'string' ? o.request.trim() : '';
    if (request.length < 1 || request.length > MAX_REQUEST) throw new BadRequest(`request must be 1 to ${MAX_REQUEST} characters`);
    const busy = this.d.training.all().find((s) => s.persona === subject.id && isLiveTraining(s));
    if (busy) throw new Conflict(`${subject.name} already has training session ${busy.key}`);
    const fb = this.d.feedback.list().find((s) => s.persona === subject.id && (s.status === 'open' || s.status === 'proposed'));
    if (fb) throw new Conflict(`${subject.name} has feedback session ${fb.key} open`);
    // The trained persona is never a member: R&D and the AI Engineer come from the others of their role.
    const pick = (role: string) => this.d.personas.find((p) => p.role === role && p.id !== subject.id);
    const [hr, rnd, aie] = ROLES.map((r) => (r.role === 'HR' && o.hr ? this.persona(o.hr) : pick(r.role)));
    const onlyOne = (role: string) => !pick(role) && subject.role === role;
    const missing = ROLES.filter((r, i) => ![hr, rnd, aie][i] && !(r.role === 'R&D' && onlyOne('R&D'))).map((r) => r.article);
    if (missing.length === 1 && missing[0] === 'an AI Engineer' && onlyOne('AI Engineer')) {
      throw new Conflict(`${subject.name} is the only AI Engineer; hire another to review its training`);
    }
    if (missing.length > 0) throw new Conflict(`hire ${andList(missing)} persona first`);
    // The lead of the persona's team judges fit; with none (or the persona leading itself) the developer does.
    const leadId = this.teams().find((t) => t.id === subject.team)?.lead;
    const lead = leadId !== undefined && leadId !== subject.id && this.persona(leadId) ? leadId : undefined;

    const session = this.d.training.open({
      persona: subject.id, request, origin: o.origin, hr: hr!.id, aie: aie!.id, ...(rnd ? { rnd: rnd.id } : {}), ...(lead ? { lead } : {}),
    });
    this.emit(session);
    this.host.post(o.origin === 'developer'
      ? { channel: session.id, author: 'you', kind: 'text', text: request, to: hr!.id }
      : { channel: session.id, author: hr!.id, kind: 'text', text: `Training for ${subject.name}: ${request}` });
    this.host.enqueue(hr!, session.id, `[${session.key} · training] ${subject.name}: ${request}`);
    return session;
  }

  /** HR's start_training, from its own direct channel. */
  startFromHr(author: string, channel: string, input: { persona?: unknown; request?: unknown }): StartTrainingResult {
    const hr = this.persona(author);
    if (!hr || hr.role !== 'HR') return { ok: false, status: 403, error: 'only HR can start training' };
    if (channel !== `dm-${author}`) return { ok: false, status: 403, error: 'start training from your own channel' };
    const subject = typeof input.persona === 'string' ? input.persona : '';
    try {
      return { ok: true, session: this.start({ persona: subject, request: typeof input.request === 'string' ? input.request : '', origin: 'hr', hr: author }) };
    } catch (e) {
      if (e instanceof BadRequest) return { ok: false, status: 400, error: e.message };
      if (e instanceof NotFound) return { ok: false, status: 404, error: `unknown persona ${subject}` };
      if (e instanceof Conflict) return { ok: false, status: 409, error: e.message };
      throw e;
    }
  }

  /** Developer message: to the asker when it answers an open question, else to a leading `@<id>` member, else to HR. */
  developerMessage(session: TrainingSession, text: string, replyTo?: string): Message {
    if (!isLiveTraining(session)) throw new Conflict(`${session.key} is ${session.status}`);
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
    const message = this.host.post({ channel: session.id, author: 'you', kind: 'text', text: body, to, ...(replyTo ? { replyTo } : {}) });
    this.host.enqueue(target, session.id, renderForInput(message, { personas: this.d.personas, ticket: this.asTicket(session), question }));
    return message;
  }

  /** A persona's post_message into a training channel; only HR addresses the developer. */
  postTeam(author: string, channel: string, input: unknown): PostTeamResult {
    const session = this.d.training.get(channel);
    if (!session) return { ok: false, status: 400, error: `unknown channel ${channel}` };
    const persona = this.persona(author);
    if (!persona || !this.inSession(session, author)) return { ok: false, status: 403, error: `not a member of ${session.key}` };
    if (!isLiveTraining(session)) return { ok: false, status: 403, error: `${session.key} is ${session.status}` };
    const rawTo = typeof input === 'object' && input !== null ? (input as { to?: unknown }).to : undefined;
    if (rawTo === 'you' && author !== session.hr) return { ok: false, status: 403, error: `ask ${this.name(session.hr)}; HR talks to the developer` };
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

  /** The live session `channel` when `author` is its HR persona. */
  private ownHr(author: string, channel: string): TrainingSession | undefined {
    const s = this.d.training.get(channel);
    return s && s.hr === author && this.persona(author)?.role === 'HR' && isLiveTraining(s) ? s : undefined;
  }

  /** The lead's record_fit: the new function judged against the subject's specialty. */
  recordFit(author: string, channel: string, input: unknown): TrainingSessionResult {
    const session = this.d.training.get(channel);
    if (!session || !isLiveTraining(session) || session.lead !== author) {
      return { ok: false, status: 403, error: 'only the persona\'s team lead can record fit, in its open training session' };
    }
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const verdict = o.verdict;
    if (verdict !== 'fits' && verdict !== 'sharpen' && verdict !== 'outside') return { ok: false, status: 400, error: 'verdict must be fits, sharpen or outside' };
    if (!singleLine(o.reason, MAX_LINE)) return { ok: false, status: 400, error: `reason must be a single line of 1 to ${MAX_LINE} characters` };
    let specialty: string | undefined;
    if (verdict === 'sharpen') {
      if (!singleLine(o.specialty, SPECIALTY_MAX)) return { ok: false, status: 400, error: `sharpen needs a specialty: a single line of 1 to ${SPECIALTY_MAX} characters` };
      specialty = o.specialty.trim();
    } else if (o.specialty !== undefined) {
      return { ok: false, status: 400, error: `give a specialty only with sharpen` };
    }
    const fit: FitRecord = { verdict, reason: o.reason.trim(), by: author, at: new Date().toISOString(), ...(specialty ? { specialty } : {}) };
    const s = this.d.training.setFit(session.id, fit);
    this.emit(s);
    this.host.post({ channel, author: 'system', kind: 'status', text: `${this.name(author)} judged fit: ${verdict} — ${fit.reason}` });
    return { ok: true, session: s };
  }

  /** The AI Engineer's review_tool: a verdict on one exact tool string. */
  reviewTool(author: string, channel: string, input: unknown): TrainingSessionResult {
    const session = this.d.training.get(channel);
    if (!session || !isLiveTraining(session) || session.aie !== author || this.persona(author)?.role !== 'AI Engineer') {
      return { ok: false, status: 403, error: 'only the AI Engineer can review a tool, in its open training session' };
    }
    const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const refused = validateToolRequest(o.tool, { hiring: true });
    if (refused) return { ok: false, status: 400, error: refused };
    if (o.verdict !== 'ok' && o.verdict !== 'reject') return { ok: false, status: 400, error: 'verdict must be ok or reject' };
    if (typeof o.notes !== 'string' || o.notes.trim() === '' || o.notes.length > MAX_NOTES) return { ok: false, status: 400, error: `notes must be 1 to ${MAX_NOTES} characters` };
    const tool = o.tool as string;
    const s = this.d.training.addToolReview(session.id, { tool, verdict: o.verdict, notes: o.notes.trim(), by: author, at: new Date().toISOString() });
    this.emit(s);
    this.host.post({ channel, author: 'system', kind: 'status', text: `${this.name(author)} reviewed tool ${tool}: ${o.verdict}.` });
    return { ok: true, session: s };
  }

  private posted(session: TrainingSession, author: string, card: Omit<TrainingCard, 'id' | 'session' | 'persona' | 'status' | 'at'>, text: string): TrainingCardResult {
    const before = this.d.training.pendingCards().filter((c) => c.session === session.id).map((c) => c.id);
    const stored = this.d.training.propose({ ...card, session: session.id, persona: session.persona });
    // The session and cards first, so the card message never arrives before what it shows; the superseded card loses its buttons.
    const now = this.existing(session.id);
    for (const id of before) {
      const old = this.d.training.card(id);
      if (old) this.emit(now, old);
    }
    this.emit(now, stored);
    this.host.post({ channel: session.id, author, kind: 'training', text, trainingCardId: stored.id });
    return { ok: true, card: stored };
  }

  /** HR's propose_training: one training card, checked for fit, tool reviews and the hard limits. */
  proposeTraining(author: string, channel: string, input: unknown): TrainingCardResult {
    const session = this.ownHr(author, channel);
    if (!session) return { ok: false, status: 403, error: 'only HR can propose training, in its own open training session' };
    const subject = this.persona(session.persona);
    if (!subject) return { ok: false, status: 400, error: `unknown persona ${session.persona}` };
    let card;
    try {
      card = validateTraining(input, {
        persona: subject, session, teams: this.teams(),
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
    return this.posted(session, author, card, `Training card for ${subject.name}`);
  }

  /** HR's recommend_recruit: training is the wrong answer; recruit for this role instead. */
  recommendRecruit(author: string, channel: string, input: unknown): TrainingCardResult {
    const session = this.ownHr(author, channel);
    if (!session) return { ok: false, status: 403, error: 'only HR can recommend recruitment, in its own open training session' };
    let card;
    try {
      card = validateRecruit(input, this.teams());
    } catch (e) {
      return asFailure(e);
    }
    return this.posted(session, author, card, `Recruit instead of training ${this.name(session.persona)}`);
  }

  /** HR ends an open session without a card. */
  close(author: string, channel: string, reason: unknown): TrainingSessionResult {
    const session = this.ownHr(author, channel);
    if (!session) return { ok: false, status: 403, error: 'only HR can close its own open training session' };
    if (session.status !== 'open') return { ok: false, status: 403, error: `${session.key} is ${session.status}; the developer decides its card` };
    if (!singleLine(reason, MAX_LINE)) return { ok: false, status: 400, error: `reason must be a single line of 1 to ${MAX_LINE} characters` };
    const closed = this.d.training.setStatus(session.id, 'closed');
    this.emit(closed);
    this.host.post({ channel, author: 'system', kind: 'status', text: `No change: ${reason.trim()}` });
    return { ok: true, session: closed };
  }

  /**
   * The developer's choice on a pending card: apply or drop a training card, recruit or dismiss a recruit card.
   * Throws `NotFound`, `Conflict` (decided, wrong kind, a limit now exceeded) or the failing apply step's error.
   */
  decide(cardId: string, action: 'apply' | 'drop' | 'recruit' | 'dismiss'): TrainingCard {
    const card = this.d.training.card(cardId);
    if (!card) throw new NotFound(cardId);
    if (card.status !== 'pending') throw new Conflict(`the card is already ${card.status}`);
    const session = this.existing(card.session);
    if (!isLiveTraining(session)) throw new Conflict(`${session.key} is ${session.status}`);
    const wanted = action === 'apply' || action === 'drop' ? 'training' : 'recruit';
    if (card.kind !== wanted) throw new Conflict(`a ${card.kind} card cannot be ${action === 'apply' ? 'applied' : `${action}ed`}`);
    if (action === 'apply') return this.apply(card, session);
    if (action === 'recruit') return this.recruit(card, session);
    return this.end(card, session, action === 'drop' ? 'dropped' : 'dismissed', action === 'drop' ? 'Training card dropped.' : 'Recruit card dismissed.');
  }

  private settle(card: TrainingCard, status: 'applied' | 'dropped' | 'recruited' | 'dismissed'): { done: TrainingCard; session: TrainingSession } {
    let done: TrainingCard;
    try {
      done = this.d.training.decide(card.id, status);
    } catch (e) {
      if (e instanceof AlreadyDecided) throw new Conflict('the card is already decided');
      throw e;
    }
    const session = this.d.training.setStatus(card.session, 'closed');
    this.emit(session, done);
    return { done, session };
  }

  private end(card: TrainingCard, session: TrainingSession, status: 'dropped' | 'dismissed', line: string): TrainingCard {
    const { done } = this.settle(card, status);
    this.host.post({ channel: session.id, author: 'system', kind: 'status', text: line });
    return done;
  }

  /**
   * Writes the card to the persona's file: specialty, the Duties addition, each uses entry, the tools. The limits are
   * checked again against the file as it is now; a refusal writes nothing. A step that throws stops the rest, leaves
   * the card pending and names itself; what earlier steps wrote stays written (and logged). Steps already done are
   * skipped on a retry.
   */
  private apply(card: TrainingCard, session: TrainingSession): TrainingCard {
    const d = this.d;
    const persona = this.persona(card.persona);
    if (!persona) throw new NotFound(card.persona);
    const file = path.join(d.personasDir, persona.file);
    const shown = repoRelative(d.repoRoot, file);
    const now = parsePersona(fs.readFileSync(file, 'utf8'), persona.file);
    const lf = (v: string) => v.replace(/\r\n/g, '\n');
    const addition = card.duties ?? '';
    const hasAddition = addition !== '' && lf(now.duties).includes(addition);
    const uses = (card.skills ?? []).map((s) => s.uses);
    const tools = (card.tools ?? []).map((t) => t.tool);
    const over = limitError(now, { duties: hasAddition ? now.duties : dutiesWithAddition(now.duties, addition), uses, tools });
    if (over) throw new Conflict(over);
    // Reviews and the fit verdict may have changed since the card was posted: the card is applied only as still cleared.
    for (const tool of tools) {
      const refused = validateToolRequest(tool, { hiring: true, holder: { name: now.name, tools: now.tools.filter((t) => !tools.includes(t)) } });
      if (refused) throw new Conflict(refused);
      if (!session.toolReviews.some((r) => r.tool === tool && r.verdict === 'ok')) {
        throw new Conflict(`${tool} has no ok review from the AI Engineer now; ask Hania for a new card`);
      }
    }
    if (session.lead) {
      const was = card.fit;
      const is = session.fit;
      if (!is || is.verdict === 'outside' || !was || is.verdict !== was.verdict || is.specialty !== was.specialty) {
        throw new Conflict("the team lead's fit changed since the card; ask Hania for a new card");
      }
    }

    const by = `training ${session.key}`;
    const changes: Change[] = [];
    const emitPersona = (): void => d.emit({ type: 'persona', persona: personaEvent(persona) });
    const written = (c: Change[]): void => {
      if (c.length > 0) d.changes.append(c);
      changes.push(...c);
    };
    const step = <T>(name: string, run: () => T): T => {
      try {
        return run();
      } catch (e) {
        let message = `apply failed at ${name}: ${e instanceof Error ? e.message : String(e)}`;
        if (changes.length > 0) {
          message += ` (already written: ${[...new Set(changes.map((c) => c.field))].join(', ')}; commit ${shown})`;
          emitPersona();
        }
        throw e instanceof UnsupportedLayout ? new UnsupportedLayout(message) : new Error(message);
      }
    };
    if (card.specialty !== undefined) written(step('specialty', () => applyPersonaEdit(file, persona, { specialty: card.specialty }, by)));
    if (addition !== '' && !hasAddition) written(step('duties', () => appendPersonaDuties(file, persona, addition, by)));
    for (const entry of uses) {
      step(`uses (${entry})`, () => {
        const { changed } = appendPersonaUse(file, entry);
        if (!changed) return;
        persona.uses = [...persona.uses, entry];
        written([{ persona: persona.id, field: 'uses', from: '', to: entry, by, at: new Date().toISOString() }]);
      });
    }
    if (tools.length > 0) written(step('tools', () => appendPersonaTools(file, persona, tools, by)));

    const { done } = this.settle(card, 'applied');
    if (changes.length > 0) emitPersona();
    const fields = [...new Set(changes.map((c) => c.field))];
    this.host.post({
      channel: session.id, author: 'system', kind: 'status',
      text: fields.length === 0 ? 'Applied: nothing changed (the persona already matches).' : `Applied: ${fields.join(', ')}. ${shown} changed; commit it.`,
    });
    return done;
  }

  /** Marks the recruit card recruited and gives HR the brief in its own channel. The offer is not linked to the card. */
  private recruit(card: TrainingCard, session: TrainingSession): TrainingCard {
    const hr = this.persona(session.hr)?.role === 'HR' ? this.persona(session.hr)! : this.d.personas.find((p) => p.role === 'HR');
    if (!hr) throw new Conflict('hire an HR persona first');
    const known = this.teams().find((t) => t.id === card.team);
    const input = [
      `[${session.key} · recruit] The developer wants to recruit instead of training ${this.name(card.persona)}.`,
      `Role: ${card.role}`,
      `Team: ${known ? teamLabel(known) : card.team}`,
      ...(card.specialty !== undefined ? [`Specialty: ${card.specialty}`] : []),
      `Why: ${card.reason}`,
      'Post candidates with make_candidates.',
    ].join('\n');
    // The card first: when the store cannot write it, HR is not asked.
    const { done } = this.settle(card, 'recruited');
    this.host.post({ channel: session.id, author: 'system', kind: 'status', text: `Recruiting instead: ${hr.name} posts candidates in dm-${hr.id}.` });
    this.host.enqueue(hr, `dm-${hr.id}`, input);
    return done;
  }

  /** Called at the start of every session turn; false when the turn must not run. */
  admit(persona: Persona, id: string): boolean {
    const s = this.existing(id);
    if (!isLiveTraining(s)) {
      this.host.post({ channel: id, author: 'system', kind: 'system', text: `Dropped a turn for ${persona.name}: ${s.key} is closed.` });
      return false;
    }
    if (s.turnsUsed < TRAINING_TURN_CAP) return true;
    if (this.d.training.pendingCards().some((c) => c.session === id)) {
      if (!this.d.log.list(id).some((m) => m.kind === 'system' && m.text === CARD_TURN_LIMIT)) {
        this.host.post({ channel: id, author: 'system', kind: 'system', text: CARD_TURN_LIMIT });
      }
      return false;
    }
    const closed = this.d.training.setStatus(id, 'closed');
    this.emit(closed);
    this.host.post({ channel: id, author: 'system', kind: 'system', text: 'Training session closed: turn limit reached.' });
    return false;
  }

  countTurn(id: string): void {
    this.emit(this.d.training.countTurn(id));
  }

  /** Whether `personaId` may read `channel` as a member of the training session it is. */
  canRead(personaId: string, channel: string): boolean {
    const s = this.d.training.get(channel);
    return s !== undefined && this.inSession(s, personaId);
  }

  sessions(): TrainingSession[] {
    return this.d.training.all();
  }

  session(id: string): TrainingSession | undefined {
    return this.d.training.get(id);
  }

  cards(): TrainingCard[] {
    return this.d.training.allCards();
  }

  pendingCards(): TrainingCard[] {
    return this.d.training.pendingCards();
  }
}
