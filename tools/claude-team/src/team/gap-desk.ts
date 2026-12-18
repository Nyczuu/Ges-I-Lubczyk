import { buildSkillCatalog } from '../hr/skills.ts';
import { detectGaps } from '../org/gaps.ts';
import { rosterLine } from '../prompt.ts';
import type { RouterDeps } from '../router.ts';
import { localDay } from '../state/gaps.ts';
import { loadTeams, SPECIALTY_MAX } from '../teams.ts';
import type { DetectedGap, GapCard, GapRecord, Persona, Team, TeamEvent } from '../types.ts';
import { BadRequest, type DeskHost } from './ticket-router.ts';

const ROLE = 'HR';
const ROLE_MAX = 30;          // as a hiring draft's role
const WHY_MAX = 300;
const REASON_MAX = 300;
const USES_MAX = 12;          // as a hiring draft's uses
const USE_MAX = 200;          // each uses entry and its reason
const QUESTION_MAX = 300;
const CLOSING = 'Answer each gap with propose_gap or close_gap. Propose a specialist only when the data shows a repeated need; never propose cap, limit or compaction changes.';

type Failure = { ok: false; status: 400 | 403; error: string };
export type GapCardResult = { ok: true; card: GapCard } | Failure;
export type GapCloseResult = { ok: true } | Failure;
export interface OrgView { teams: (Team & { members: string[] })[]; noTeam: string[]; gaps: GapRecord[]; warning?: string }

const FORBIDDEN: Failure = { ok: false, status: 403, error: 'only HR can answer gaps, in its own channel' };

/** A caller error from validation as a 400; anything else is a real failure and is rethrown. */
function asFailure(e: unknown): Failure {
  if (e instanceof BadRequest) return { ok: false, status: 400, error: e.message };
  throw e;
}

const fields = (input: unknown, allowed: string[], prefix = ''): Record<string, unknown> => {
  const o = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new BadRequest(`unknown field ${prefix}${k}`);
  return o;
};

/** A non-empty single line of at most `max` characters, or a `BadRequest` naming `name`. */
function line(v: unknown, max: number, name: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw new BadRequest(`${name} must be a non-empty string`);
  if (v.length > max) throw new BadRequest(`${name} must be at most ${max} characters`);
  if (/[\r\n]/.test(v)) throw new BadRequest(`${name} must be a single line`);
  return v;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The gap review: detection passes over the roster, `teams.yml`, tickets, escalations and the skill catalog, one
 * batched HR turn per pass for gaps that are new (within the daily cap, one review at a time), and HR's
 * `propose_gap` / `close_gap`.
 */
export class GapDesk {
  private host: DeskHost;
  private delayMs: number;
  /** Turns a persona has queued or running in any channel, the running one included. */
  private busy: (persona: string) => number;
  private timer: NodeJS.Timeout | undefined;
  /** The HR persona id while its gap-review turn is queued or running. */
  private reviewing: string | undefined;
  /**
   * Review turns this process enqueued today. The cap counts the higher of this and the store's counter, so a counter
   * that could not be persisted, or reads stale later, never reopens the cap.
   */
  private spent: { day: string; count: number } | undefined;
  /** `teams.yml` warnings already logged, so each distinct one is logged once. */
  private warned = new Set<string>();
  /** Each ticket's status and members as last seen in a `ticket` event. */
  private tickets = new Map<string, string>();

  constructor(host: DeskHost, o: { delayMs: number; busy: (persona: string) => number }) {
    this.host = host;
    this.delayMs = o.delayMs;
    this.busy = o.busy;
  }

  private get d(): RouterDeps {
    return this.host.deps;
  }

  private persona(id: string): Persona | undefined {
    return this.d.personas.find((p) => p.id === id);
  }

  private hr(): Persona | undefined {
    return this.d.personas.find((p) => p.role === ROLE);
  }

  /** The caller when it holds the HR role and calls from its own direct channel. */
  private member(author: string, channel: string): Persona | undefined {
    const p = this.persona(author);
    return p && p.role === ROLE && channel === `dm-${p.id}` ? p : undefined;
  }

  /** `teams.yml` as it is now; each distinct warning is logged once. */
  private teams(): { teams: Team[]; warning?: string } {
    const r = loadTeams(this.d.personasDir);
    if (r.warning && !this.warned.has(r.warning)) {
      this.warned.add(r.warning);
      console.error(`claude-team: ${r.warning}`);
    }
    return r;
  }

  /** Runs a pass after the debounce delay; a later call restarts the delay. The timer never keeps the process alive. */
  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try {
        this.pass();
      } catch (e) {
        console.error(`claude-team: gap review failed: ${errText(e)}`);
      }
    }, this.delayMs);
    this.timer.unref();
  }

  /**
   * What may change a gap schedules a pass: a hire or profile edit (`persona`), a ticket opened or changed, an
   * escalation. HR's last turn ending (its idle event with no other HR turn queued, in any channel) ends the review
   * in flight, if any, and schedules a pass so gaps that waited go out.
   */
  noteEvent(e: TeamEvent): void {
    if (e.type === 'persona') return this.schedule();
    if (e.type === 'ticket') {
      // A ticket event also follows every counted turn; only an opened ticket or a new status or member set matters.
      const shape = `${e.ticket.status}|${e.ticket.members.join(',')}`;
      if (this.tickets.get(e.ticket.id) === shape) return;
      this.tickets.set(e.ticket.id, shape);
      return this.schedule();
    }
    if (e.type === 'message' && e.message.escalatedFrom) return this.schedule();
    // The idle event comes before its own turn is counted off, so "nothing else queued" is at most 1.
    if (e.type === 'status' && e.status === 'idle' && (e.persona === this.reviewing || e.persona === this.hr()?.id) && this.busy(e.persona) <= 1) {
      if (e.persona === this.reviewing) this.reviewing = undefined;
      this.schedule();
    }
  }

  /** The chart: teams with their members, personas with no known team, the current gaps. Runs a pass first. */
  org(): OrgView {
    const { teams, warning } = this.pass();
    const ids = new Set(teams.map((t) => t.id));
    const personas = this.d.personas;
    return {
      teams: teams.map((t) => ({ ...t, members: personas.filter((p) => p.team === t.id).map((p) => p.id) })),
      noTeam: personas.filter((p) => !p.team || !ids.has(p.team)).map((p) => p.id),
      gaps: this.d.gaps.current(),
      ...(warning ? { warning } : {}),
    };
  }

  /** One detection pass: reconcile, emit `org` when the gaps changed, then offer HR a review turn if one is due. */
  private pass(now = Date.now()): { teams: Team[]; warning?: string } {
    const d = this.d;
    const loaded = this.teams();
    const detected = detectGaps({
      personas: d.personas, teams: loaded.teams, tickets: d.tickets.list(), log: (c) => d.log.list(c),
      catalog: buildSkillCatalog({ repoRoot: d.repoRoot, pluginsDir: d.pluginsDir }), now,
    });
    const before = JSON.stringify(d.gaps.current());
    d.gaps.reconcile(detected, now);
    if (JSON.stringify(d.gaps.current()) !== before) d.emit({ type: 'org' });
    this.offer(detected, loaded.teams, now);
    return loaded;
  }

  /**
   * One batched turn for HR in its own channel, unless there is no HR, a review is in flight, HR has any turn queued
   * or running, nothing is to offer, or the day's cap is spent. Fails closed: when the offers or the turn cannot be
   * recorded in the store, no turn runs.
   */
  private offer(detected: DetectedGap[], teams: Team[], now: number): void {
    const d = this.d;
    const hr = this.hr();
    if (!hr || this.reviewing || this.busy(hr.id) > 0) return;
    const gaps = d.gaps.toOffer();
    if (gaps.length === 0) return;
    const day = localDay(now);
    const spent = Math.max(d.gaps.turnsOn(day), this.spent?.day === day ? this.spent.count : 0);
    if (spent >= d.settings.get().gapTurnsPerDay) return;
    if (!d.gaps.markOffered(gaps.map((g) => g.id)) || !d.gaps.noteTurn(day)) return;
    this.spent = { day, count: spent + 1 };
    this.reviewing = hr.id;
    this.host.enqueue(hr, `dm-${hr.id}`, this.input(hr, gaps, detected, teams));
  }

  /** `[gap review]`: each gap with its data, the roster, and what to do. */
  private input(hr: Persona, gaps: GapRecord[], detected: DetectedGap[], teams: Team[]): string {
    const lines = ['[gap review] Answer each of these gaps:'];
    for (const g of gaps) {
      lines.push(`- ${g.id} (${g.kind}): ${g.detail}`);
      const data = detected.find((x) => x.key === g.key)?.data;
      for (const q of data?.questions ?? []) lines.push(`  - escalated question: ${q.replace(/\s+/g, ' ').trim().slice(0, QUESTION_MAX)}`);
      for (const s of data?.skills ?? []) lines.push(`  - ${s.name}: ${s.description}`);
      if (data?.tickets?.length) lines.push(`  - tickets: ${data.tickets.join(', ')}`);
    }
    lines.push('', 'Team:', ...this.d.personas.map((p) => rosterLine(p, teams, hr.id)), '', CLOSING);
    return lines.join('\n');
  }

  /** A gap HR may answer: known, waking, and open or proposed. */
  private answerable(id: unknown): GapRecord {
    const g = typeof id === 'string' ? this.d.gaps.get(id) : undefined;
    if (!g) throw new BadRequest(`unknown gap ${String(id)}`);
    if (!g.wakes) throw new BadRequest(`${g.id} is shown on the chart only and does not wake a review`);
    if (g.status !== 'open' && g.status !== 'proposed') throw new BadRequest(`${g.id} is ${g.status}`);
    return g;
  }

  /** `min` is 1 for a hire (as hiring) and 0 for a retrain. */
  private uses(v: unknown, min: number): GapCard['uses'] {
    if (!Array.isArray(v) || v.length < min || v.length > USES_MAX) throw new BadRequest(`uses must be a list of ${min}-${USES_MAX} { entry, reason }`);
    const out = v.map((u, i) => {
      const o = fields(u, ['entry', 'reason'], `uses[${i}].`);
      return { entry: line(o.entry, USE_MAX, `uses[${i}].entry`), reason: line(o.reason, USE_MAX, `uses[${i}].reason`) };
    });
    if (new Set(out.map((u) => u.entry)).size !== out.length) throw new BadRequest('uses has duplicate entries');
    return out;
  }

  /** propose_gap: one card answering one gap; a pending card for the same gap is superseded. */
  propose(author: string, channel: string, input: unknown): GapCardResult {
    const hr = this.member(author, channel);
    if (!hr) return FORBIDDEN;
    try {
      const o = fields(input, ['gap', 'proposal', 'role', 'team', 'specialty', 'persona', 'uses', 'why']);
      const gap = this.answerable(o.gap);
      if (o.proposal !== 'hire' && o.proposal !== 'retrain') throw new BadRequest('proposal must be hire or retrain');
      const role = line(o.role, ROLE_MAX, 'role');
      const teams = this.teams().teams;
      let team: string;
      let subject: Persona | undefined;
      if (o.proposal === 'hire') {
        if (o.persona !== undefined) throw new BadRequest('a hire names no persona; retrain changes an existing one');
        if (typeof o.team !== 'string' || !teams.some((t) => t.id === o.team)) {
          throw new BadRequest(`team must be one of ${teams.length > 0 ? teams.map((t) => t.id).join(', ') : '(no teams defined in teams.yml)'}`);
        }
        team = o.team;
      } else {
        subject = typeof o.persona === 'string' ? this.persona(o.persona) : undefined;
        if (!subject) throw new BadRequest(`unknown persona ${String(o.persona)}`);
        if (subject.role !== role) throw new BadRequest(`${subject.name} is ${subject.role}, not ${role}; a retrain keeps the role`);
        team = subject.team ?? '';
        if (o.team !== undefined && o.team !== team) throw new BadRequest(`a retrain keeps ${subject.name}'s team (${team || 'none'})`);
      }
      const specialty = o.specialty === undefined ? undefined : line(o.specialty, SPECIALTY_MAX, 'specialty');
      const uses = this.uses(o.uses, o.proposal === 'hire' ? 1 : 0);
      if (subject && specialty === undefined && uses.length === 0) throw new BadRequest('a retrain needs a specialty or at least one uses entry');
      const why = line(o.why, WHY_MAX, 'why');
      if (!new RegExp(`(^|\\D)${gap.measure}(\\D|$)`).test(why)) throw new BadRequest(`why must contain the gap's measure ${gap.measure}`);

      const d = this.d;
      const superseded = d.gapCards.list().filter((c) => c.gap === gap.id && c.status === 'pending')
        .map((c) => d.gapCards.update(c.id, { status: 'superseded' }));
      const card = d.gapCards.add({
        gap: gap.id, by: hr.id, channel, proposal: o.proposal, role, team,
        ...(specialty !== undefined ? { specialty } : {}), ...(subject ? { persona: subject.id } : {}), uses, why,
      });
      d.gaps.propose(gap.id, card.id);
      for (const old of superseded) d.emit({ type: 'gap', card: old });
      // The card first, so the message never arrives before what it shows.
      d.emit({ type: 'gap', card });
      const what = subject
        ? `retrain ${subject.name} (${role})`
        : `hire ${role} for ${teams.find((t) => t.id === team)?.name ?? team}`;
      this.host.post({ channel, author: hr.id, kind: 'gap', text: `Gap ${gap.id}: ${what}`, gapCardId: card.id });
      d.emit({ type: 'org' });
      return { ok: true, card };
    } catch (e) {
      return asFailure(e);
    }
  }

  /** close_gap: not a real gap. The gap is dismissed with the reason, its pending card closes, a status line says why. */
  close(author: string, channel: string, input: unknown): GapCloseResult {
    if (!this.member(author, channel)) return FORBIDDEN;
    try {
      const o = fields(input, ['gap', 'reason']);
      const gap = this.answerable(o.gap);
      const reason = line(o.reason, REASON_MAX, 'reason');
      const d = this.d;
      d.gaps.dismiss(gap.id, reason);
      for (const c of d.gapCards.list().filter((x) => x.gap === gap.id && x.status === 'pending')) {
        d.emit({ type: 'gap', card: d.gapCards.update(c.id, { status: 'dismissed' }) });
      }
      this.host.post({ channel, author: 'system', kind: 'status', text: `No gap ${gap.id}: ${reason}` });
      d.emit({ type: 'org' });
      return { ok: true };
    } catch (e) {
      return asFailure(e);
    }
  }

  /** Every gap card, oldest first. */
  cards(): GapCard[] {
    return this.d.gapCards.list();
  }
}
