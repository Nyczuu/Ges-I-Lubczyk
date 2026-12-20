import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPersonas } from '../src/personas.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { SessionMap } from '../src/state/sessions.ts';
import { AgreementStore } from '../src/state/agreements.ts';
import { AieCardStore } from '../src/state/aie-cards.ts';
import { ApprovalStore } from '../src/state/approvals.ts';
import { FeedbackStore } from '../src/state/feedback.ts';
import { ChangeLog } from '../src/state/changes.ts';
import { GapCardStore } from '../src/state/gap-cards.ts';
import { GapStore } from '../src/state/gaps.ts';
import { InterviewStore } from '../src/state/interviews.ts';
import { OfferStore } from '../src/state/offers.ts';
import { ScoutingStore } from '../src/state/scouting.ts';
import { TrainingStore } from '../src/state/training.ts';
import { BrainstormStore } from '../src/state/brainstorm.ts';
import { PreferencesStore } from '../src/state/preferences.ts';
import { SettingsStore } from '../src/state/settings.ts';
import { SnapshotStore } from '../src/state/snapshots.ts';
import { StatsStore } from '../src/state/stats.ts';
import { statePaths } from '../src/state/paths.ts';
import { TicketStore } from '../src/state/tickets.ts';
import { Router } from '../src/router.ts';
import type { RunOptions, RunResult } from '../src/claude/runner.ts';
import type { GapCard, Persona, TeamEvent, Ticket } from '../src/types.ts';

const REAL = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TEAMS = 'teams:\n  - id: core\n    name: Core\n    lead: piotr\n  - id: analytics\n    name: Analytics\n';

/** Every real persona in team `core`, so the only gaps are the empty Analytics team and the two unowned skills. */
const inCore = (): Persona[] => REAL.map((p) => ({ ...structuredClone(p), team: 'core' }));

function setup(o: { turnsPerDay?: number; personas?: Persona[] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gap-desk-'));
  const p = statePaths(root);
  fs.mkdirSync(p.runDir, { recursive: true });
  const personasDir = path.join(root, 'personas');
  fs.mkdirSync(personasDir, { recursive: true });
  fs.writeFileSync(path.join(personasDir, 'teams.yml'), TEAMS);
  for (const [name, description] of [['alpha', 'Alpha checks'], ['beta', 'Beta checks']]) {
    fs.mkdirSync(path.join(root, '.claude', 'skills', name!), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'skills', name!, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nBody.\n`);
  }
  const personas = o.personas ?? inCore();
  const log = new ChannelLog(p.channelsDir);
  const tickets = new TicketStore(p.ticketsFile);
  const gaps = new GapStore(path.join(root, 'gaps.json'));
  const gapCards = new GapCardStore(path.join(root, 'gap-cards.json'));
  const events: TeamEvent[] = [];
  const calls: RunOptions[] = [];
  // While set, every turn waits on it: `hold()` sets it and returns its release.
  let gate: Promise<void> | undefined;
  const hold = () => {
    let release!: () => void;
    gate = new Promise((r) => { release = r; });
    return () => { gate = undefined; release(); };
  };
  const router = new Router({
    personas, log, sessions: new SessionMap(p.sessionsFile), agreements: new AgreementStore(p.memoryDir), approvals: new ApprovalStore(p.approvalsFile),
    tickets, offers: new OfferStore(p.offersFile), feedback: new FeedbackStore(p.feedbackFile), changes: new ChangeLog(p.memoryDir),
    training: new TrainingStore({ sessions: path.join(root, 'tr', 'sessions.json'), cards: path.join(root, 'tr', 'cards.json') }), brainstorm: new BrainstormStore({ sessions: path.join(root, 'bs', 'sessions.json'), cards: path.join(root, 'bs', 'cards.json') }), preferences: new PreferencesStore(path.join(root, 'preferences.json')),
    scouting: new ScoutingStore({
      sessions: path.join(root, 'sc', 'sessions.json'), cards: path.join(root, 'sc', 'cards.json'), skips: path.join(root, 'sc', 'skips.json'),
      fetches: path.join(root, 'sc', 'fetches.json'), reviews: path.join(root, 'sc', 'reviews.json'),
    }),
    snapshots: new SnapshotStore(path.join(root, 'sc', 'snapshots.json')),
    runner: () => Promise.reject(new Error('not used')), scoutCache: path.join(root, 'cache'),
    git: { create: () => { throw new Error('not used'); }, openDraftPr: () => Promise.reject(new Error('not used')), knownKeys: () => [] },
    pluginsDir: path.join(root, 'plugins'), personasDir, specsDir: path.join(root, 'specs'), ticketPrefix: 'GIL',
    settings: new SettingsStore(path.join(root, 'settings.json'), { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: o.turnsPerDay ?? 3 }),
    stats: new StatsStore(path.join(root, 'stats.json')), aieCards: new AieCardStore(path.join(root, 'aie-cards.json')),
    gaps, gapCards, gapDelayMs: 0,
    runDir: p.runDir, notesFile: p.notesFile, repoRoot: root, interviews: new InterviewStore(path.join(root, 'interviews.json')),
    mcpConfig: (persona, channel) => path.join(p.runDir, `${persona}-${channel}.mcp.json`),
    run: async (opts: RunOptions): Promise<RunResult> => { calls.push(opts); await gate; return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }; },
    bin: 'claude', contextWindow: 200000, turnTimeoutMs: 60000,
    emit: (e) => events.push(e),
  });
  /** The gap-review turns run so far, with the channel each ran in. */
  const reviews = () => calls.filter((c) => c.input.startsWith('[gap review]')).map((c) => ({
    input: c.input, config: c.args[c.args.indexOf('--mcp-config') + 1]!,
  }));
  /** Lets the debounce timer fire and every queued turn finish. */
  const settle = async () => { await sleep(20); await router.idle(); };
  const idle = () => router.noteEvent({ type: 'status', persona: 'hania', channel: 'dm-hania', status: 'idle' });
  const idOf = (key: string) => gaps.current().find((g) => g.key === key)!.id;
  const addTeam = (id: string) => fs.appendFileSync(path.join(personasDir, 'teams.yml'), `  - id: ${id}\n    name: ${id.toUpperCase()}\n`);
  return { router, log, tickets, gaps, gapCards, events, calls, reviews, settle, idle, idOf, addTeam, hold, root, personas, personasDir };
}

test('a new gap wakes HR once, batched', async () => {
  const s = setup();
  const release = s.hold();
  s.router.scheduleGapReview();
  await sleep(20);
  const r = s.reviews();
  assert.equal(r.length, 1);
  assert.ok(r[0]!.config.endsWith('hania-dm-hania.mcp.json'), r[0]!.config);
  const input = r[0]!.input;
  assert.match(input, /^\[gap review\]/);
  assert.match(input, /G-001 \(empty-team, team analytics\): Analytics has no members/);
  assert.match(input, /G-002 \(skills-unowned\): 2 repo skills or agents are named by no persona/);
  assert.match(input, /alpha: Alpha checks/);
  assert.match(input, /beta: Beta checks/);
  // The roster, in the same line format as every prompt's Team section.
  assert.match(input, /- bartek: Bartek, Developer, Core/);
  // HR's tools take team ids: each team is named with its id.
  assert.match(input, /^Teams: Core \(core\), Analytics \(analytics\)$/m);
  assert.ok(input.endsWith('Answer each gap with propose_gap or close_gap. Propose a specialist only when the data shows a repeated need; never propose cap, limit or compaction changes.'));
  assert.ok(s.events.some((e) => e.type === 'org'));

  // While that turn runs, another pass offers nothing.
  s.router.scheduleGapReview();
  await sleep(20);
  assert.equal(s.reviews().length, 1);
  release();
  await s.settle();
});

test('the review input carries escalated questions and overloaded tickets', async () => {
  const personas = inCore();
  personas.find((p) => p.id === 'bartek')!.traits.maxActiveTickets = 1;
  const s = setup({ personas });
  s.tickets.open({ key: 'GIL-001', title: 'One', openedBy: 'piotr', turnCap: 60 });
  const t = s.tickets.addMember('gil-001', 'bartek');
  for (let i = 1; i <= 3; i++) s.log.append({ channel: t.id, author: 'bartek', kind: 'team', type: 'question', to: 'you', text: `Question ${i}\nsecond line`, escalatedFrom: 'bartek' });
  s.router.scheduleGapReview();
  await s.settle();
  const input = s.reviews()[0]!.input;
  assert.match(input, /\(escalations, team core\): 3 questions from Core escalated/);
  assert.match(input, /Question 3 second line/);
  assert.match(input, /\(overload\): Bartek is in 1 active tickets/);
  assert.match(input, new RegExp(t.key));
});

test('events schedule a review', async () => {
  const persona = REAL[0]!;
  const events: TeamEvent[] = [
    { type: 'persona', persona },
    { type: 'ticket', ticket: { id: 'gil-001', key: 'GIL-001', title: 't', openedBy: 'piotr', at: '', status: 'open', members: ['piotr'], turnsUsed: 0, turnCap: 60 } },
    { type: 'message', message: { id: 'm', channel: 'gil-001', author: 'bartek', kind: 'team', text: 'q', at: new Date().toISOString(), escalatedFrom: 'bartek' } },
  ];
  for (const e of events) {
    const s = setup();
    s.router.noteEvent(e);
    await s.settle();
    assert.equal(s.reviews().length, 1, e.type);
  }
  const quiet: TeamEvent[] = [
    { type: 'status', persona: 'bartek', channel: 'dm-bartek', status: 'idle' },
    { type: 'message', message: { id: 'm', channel: 'dm-bartek', author: 'bartek', kind: 'text', text: 'hi', at: new Date().toISOString() } },
    { type: 'org' },
  ];
  for (const e of quiet) {
    const s = setup();
    s.router.noteEvent(e);
    await s.settle();
    assert.equal(s.reviews().length, 0, e.type);
  }
});

test('a ticket event schedules a pass only when the ticket is new or its status or members changed', async (t) => {
  const s = setup();
  const passes = t.mock.method(s.gaps, 'reconcile');
  const ticket = { id: 'gil-001', key: 'GIL-001', title: 't', openedBy: 'piotr', at: '', status: 'open' as Ticket['status'], members: ['piotr'], turnsUsed: 0, turnCap: 60 };
  const note = async (o: Partial<typeof ticket>) => { s.router.noteEvent({ type: 'ticket', ticket: { ...ticket, ...o } }); await s.settle(); };
  await note({});
  assert.equal(passes.mock.callCount(), 1);
  await note({ turnsUsed: 1 });
  assert.equal(passes.mock.callCount(), 1);
  await note({ status: 'held' });
  assert.equal(passes.mock.callCount(), 2);
  await note({ status: 'held', members: ['piotr', 'bartek'] });
  assert.equal(passes.mock.callCount(), 3);
});

test('daily cap', async () => {
  const one = setup({ turnsPerDay: 1 });
  one.router.scheduleGapReview();
  await one.settle();
  assert.equal(one.reviews().length, 1);
  one.idle();
  one.addTeam('ops');
  one.router.scheduleGapReview();
  await one.settle();
  assert.equal(one.reviews().length, 1);
  assert.equal(one.gaps.current().find((g) => g.key === 'empty-team:ops')?.status, 'open');

  const none = setup({ turnsPerDay: 0 });
  none.router.scheduleGapReview();
  await none.settle();
  assert.equal(none.reviews().length, 0);
  assert.deepEqual(none.router.org().gaps.map((g) => g.key), ['empty-team:analytics', 'skills-unowned']);
  await none.settle();
  assert.equal(none.reviews().length, 0);
});

test('one review in flight', async () => {
  const s = setup();
  const release = s.hold();
  s.router.scheduleGapReview();
  await sleep(20);
  assert.equal(s.reviews().length, 1);
  // HR's gap turn has not ended: a new gap waits.
  s.addTeam('ops');
  s.router.scheduleGapReview();
  await sleep(20);
  assert.equal(s.reviews().length, 1);
  release();
  await s.settle();

  s.idle();
  await s.settle();
  assert.equal(s.reviews().length, 2);
  const second = s.reviews()[1]!.input;
  for (const id of ['G-001', 'G-002', 'G-003']) assert.ok(second.includes(id), id);

  // Unanswered gaps are offered at most twice: G-001 and G-002 are done, G-003 gets its second offer.
  s.idle();
  await s.settle();
  assert.equal(s.reviews().length, 3);
  const third = s.reviews()[2]!.input;
  assert.ok(third.includes('G-003'));
  assert.ok(!third.includes('G-001') && !third.includes('G-002'));
  s.idle();
  await s.settle();
  assert.equal(s.reviews().length, 3);
});

test('a review turn that ended without its idle event reaching the desk does not block the next pass', async () => {
  const s = setup();
  s.router.scheduleGapReview();
  await s.settle();
  assert.equal(s.reviews().length, 1);
  // Nothing is queued for HR any more, but no idle event came (as when a turn returns before it starts).
  s.addTeam('ops');
  s.router.scheduleGapReview();
  await s.settle();
  assert.equal(s.reviews().length, 2);
  assert.ok(s.reviews()[1]!.input.includes('G-003'));
});

test('an idle event while another HR turn is still queued keeps the review in flight', async () => {
  const s = setup();
  s.router.scheduleGapReview();
  await s.settle();
  // The developer talks to Hania; that turn's own idle must not end the gap review early.
  s.addTeam('ops');
  s.router.send('dm-hania', 'hello');
  s.router.send('dm-hania', 'again');
  // Simulates the first of the two queued turns finishing while the second is still queued.
  s.router.noteEvent({ type: 'status', persona: 'hania', channel: 'dm-hania', status: 'idle' });
  await s.settle();
  assert.equal(s.reviews().length, 1);
  s.idle();
  await s.settle();
  assert.equal(s.reviews().length, 2);
});

test('no HR, no turn', async () => {
  const s = setup({ personas: inCore().filter((p) => p.role !== 'HR') });
  s.router.scheduleGapReview();
  await s.settle();
  assert.equal(s.calls.length, 0);
  assert.ok(s.router.org().gaps.length > 0);
});

test('org lists teams with members, the persona with no team, the gaps and a teams.yml warning once', async (t) => {
  const personas = inCore();
  delete personas.find((p) => p.id === 'ada')!.team;
  personas.find((p) => p.id === 'ola')!.team = 'nope';
  const s = setup({ personas, turnsPerDay: 0 });
  const view = s.router.org();
  assert.deepEqual(view.teams.map((x) => x.id), ['core', 'analytics']);
  assert.equal(view.teams[0]!.lead, 'piotr');
  assert.ok(view.teams[0]!.members.includes('bartek'));
  assert.deepEqual(view.teams[1]!.members, []);
  assert.deepEqual(view.noTeam.sort(), ['ada', 'ola']);
  assert.ok(view.gaps.some((g) => g.key === 'no-team:ada'));
  assert.equal(view.warning, undefined);

  const errors = t.mock.method(console, 'error', () => {});
  fs.writeFileSync(path.join(s.personasDir, 'teams.yml'), 'teams: [unclosed');
  const bad = s.router.org();
  assert.match(bad.warning!, /teams\.yml is not valid YAML/);
  assert.deepEqual(bad.teams, []);
  s.router.org();
  assert.equal(errors.mock.callCount(), 1);
  assert.match(String(errors.mock.calls[0]!.arguments[0]), /^claude-team: teams\.yml is not valid YAML/);
});

const HIRE = { gap: 'G-001', proposal: 'hire', role: 'Analyst', team: 'analytics', specialty: 'Product analytics', uses: [{ entry: 'alpha', reason: 'Checks the funnels' }], why: 'Analytics has 0 members' };

test('propose_gap validates', () => {
  const personas = inCore();
  delete personas.find((p) => p.id === 'ada')!.team;
  const s = setup({ personas, turnsPerDay: 0 });
  s.router.org();
  const empty = s.idOf('empty-team:analytics');
  const skills = s.idOf('skills-unowned');
  const noTeam = s.idOf('no-team:ada');
  const hire = { ...HIRE, gap: empty };
  const bad = (input: unknown, persona = 'hania', channel = 'dm-hania') => {
    const r = s.router.proposeGap(persona, channel, input);
    assert.equal(r.ok, false, JSON.stringify(input));
    return r as { ok: false; status: number; error: string };
  };

  // Only the HR persona, from its own direct channel.
  assert.equal(bad(hire, 'bartek', 'dm-bartek').status, 403);
  assert.equal(bad(hire, 'hania', 'dm-bartek').status, 403);
  assert.equal(bad(hire, 'hania', 'gil-001').status, 403);

  const status400 = (input: unknown, error?: RegExp) => {
    const r = bad(input);
    assert.equal(r.status, 400, JSON.stringify(input));
    if (error) assert.match(r.error, error);
  };
  status400({ ...hire, gap: 'G-999' }, /unknown gap/);
  status400({ ...hire, gap: noTeam, why: 'Ada is in 0 teams' }, /does not wake/);
  status400({ ...hire, proposal: 'fire' }, /proposal/);
  status400({ ...hire, team: 'nope' }, /team/);
  status400({ ...hire, team: undefined }, /team/);
  status400({ ...hire, proposal: 'retrain', persona: 'nobody', role: 'Developer', team: undefined }, /persona/);
  status400({ ...hire, proposal: 'retrain', persona: 'bartek', role: 'QA', team: undefined }, /role/);
  status400({ ...hire, proposal: 'retrain', persona: 'bartek', role: 'Developer', team: 'analytics' }, /team/);
  status400({ ...hire, gap: skills, why: 'Two skills have no owner' }, /measure/);
  status400({ ...hire, gap: skills, why: '12 skills have no owner' }, /measure/);
  status400({ ...hire, why: 'x'.repeat(301) });
  status400({ ...hire, why: 'Analytics has 0 members\nsecond line' });
  status400({ ...hire, why: '' });
  status400({ ...hire, specialty: 'x'.repeat(121) });
  status400({ ...hire, specialty: 'a\nb' });
  status400({ ...hire, role: '' });
  status400({ ...hire, uses: Array.from({ length: 13 }, (_, i) => ({ entry: `e${i}`, reason: 'r' })) });
  status400({ ...hire, uses: [{ entry: 'x'.repeat(201), reason: 'r' }] });
  status400({ ...hire, uses: [{ entry: 'alpha', reason: 'r' }, { entry: 'alpha', reason: 's' }] }, /duplicate/);
  status400({ ...hire, uses: [{ entry: 'alpha', reason: 'a\nb' }] });
  status400({ ...hire, uses: [{ entry: 'alpha', reason: 'r', extra: 1 }] });
  status400({ ...hire, uses: 'alpha' });
  status400({ ...hire, uses: [] }, /uses/);
  status400({ gap: empty, proposal: 'retrain', persona: 'bartek', role: 'Developer', uses: [], why: '0 analysts today' }, /specialty or at least one uses entry/);
  status400({ ...hire, extra: 1 }, /unknown field/);
  status400('not an object');

  // A dismissed gap is no longer open to a card.
  assert.ok(s.router.closeGap('hania', 'dm-hania', { gap: skills, reason: 'Covered by the globs' }).ok);
  status400({ ...hire, gap: skills, why: '2 skills have no owner' }, /dismissed/);

  // Valid shapes.
  assert.ok(s.router.proposeGap('hania', 'dm-hania', hire).ok);
  assert.ok(s.router.proposeGap('hania', 'dm-hania', { ...hire, uses: Array.from({ length: 12 }, (_, i) => ({ entry: `e${i}`, reason: 'r' })) }).ok);
  assert.ok(s.router.proposeGap('hania', 'dm-hania', { gap: empty, proposal: 'retrain', persona: 'bartek', role: 'Developer', specialty: 'Analytics too', uses: [], why: '0 analysts today' }).ok);
  assert.ok(s.router.proposeGap('hania', 'dm-hania', { gap: empty, proposal: 'retrain', persona: 'bartek', role: 'Developer', uses: [{ entry: 'beta', reason: 'r' }], why: '0 analysts today' }).ok);
  const retrain = s.router.proposeGap('hania', 'dm-hania', { gap: empty, proposal: 'retrain', persona: 'bartek', role: 'Developer', specialty: 'Analytics too', uses: [{ entry: 'beta', reason: 'r' }], why: '0 analysts today' });
  assert.ok(retrain.ok, JSON.stringify(retrain));
  assert.equal((retrain as { card: GapCard }).card.team, 'core');
});

test('propose_gap posts', () => {
  const s = setup({ turnsPerDay: 0 });
  s.router.org();
  const r = s.router.proposeGap('hania', 'dm-hania', HIRE);
  assert.ok(r.ok, JSON.stringify(r));
  const card = (r as { card: GapCard }).card;
  assert.equal(card.key, 'GC-001');
  assert.deepEqual(
    { gap: card.gap, by: card.by, channel: card.channel, proposal: card.proposal, role: card.role, team: card.team, specialty: card.specialty, uses: card.uses, why: card.why, status: card.status },
    { gap: 'G-001', by: 'hania', channel: 'dm-hania', proposal: 'hire', role: 'Analyst', team: 'analytics', specialty: 'Product analytics', uses: HIRE.uses, why: HIRE.why, status: 'pending' },
  );
  assert.deepEqual(s.gapCards.get(card.id), card);
  const msg = s.log.list('dm-hania').at(-1)!;
  assert.deepEqual({ kind: msg.kind, author: msg.author, gapCardId: msg.gapCardId, text: msg.text }, { kind: 'gap', author: 'hania', gapCardId: card.id, text: 'Gap G-001: hire Analyst for Analytics' });
  const cardEvent = s.events.findIndex((e) => e.type === 'gap' && e.card.id === card.id);
  const msgEvent = s.events.findIndex((e) => e.type === 'message' && e.message.id === msg.id);
  assert.ok(cardEvent >= 0 && cardEvent < msgEvent, 'the card is emitted before its message');
  assert.equal(s.gaps.get('G-001')!.status, 'proposed');
  assert.equal(s.gaps.get('G-001')!.cardId, card.id);

  // A second card for the same gap supersedes the first.
  const again = s.router.proposeGap('hania', 'dm-hania', { ...HIRE, specialty: 'Marketing analytics' });
  assert.ok(again.ok);
  const second = (again as { card: GapCard }).card;
  assert.equal(second.key, 'GC-002');
  assert.equal(s.gapCards.get(card.id)!.status, 'superseded');
  assert.ok(s.events.some((e) => e.type === 'gap' && e.card.id === card.id && e.card.status === 'superseded'));
  assert.equal(s.gaps.get('G-001')!.cardId, second.id);
  assert.deepEqual(s.router.gapCards().map((c) => c.id), [card.id, second.id]);
});

test('close_gap dismisses', () => {
  const s = setup({ turnsPerDay: 0 });
  s.router.org();
  const proposed = s.router.proposeGap('hania', 'dm-hania', HIRE) as { ok: true; card: GapCard };
  assert.equal(s.router.closeGap('bartek', 'dm-bartek', { gap: 'G-001', reason: 'r' }).ok, false);
  const bad = (input: unknown) => {
    const r = s.router.closeGap('hania', 'dm-hania', input) as { ok: false; status: number };
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.equal(r.status, 400, JSON.stringify(input));
  };
  bad({ gap: 'G-001', reason: '' });
  bad({ gap: 'G-001', reason: 'x'.repeat(301) });
  bad({ gap: 'G-001', reason: 'a\nb' });
  bad({ gap: 'G-999', reason: 'r' });
  bad({ gap: 'G-001', reason: 'r', extra: 1 });

  assert.deepEqual(s.router.closeGap('hania', 'dm-hania', { gap: 'G-001', reason: 'Analytics is planned for later' }), { ok: true });
  const g = s.gaps.get('G-001')!;
  assert.equal(g.status, 'dismissed');
  assert.equal(g.reason, 'Analytics is planned for later');
  const msg = s.log.list('dm-hania').at(-1)!;
  assert.deepEqual({ author: msg.author, kind: msg.kind, text: msg.text }, { author: 'system', kind: 'status', text: 'No gap G-001: Analytics is planned for later' });
  // Its pending card closes with it.
  assert.equal(s.gapCards.get(proposed.card.id)!.status, 'dismissed');
  bad({ gap: 'G-001', reason: 'again' });
});

test('the daily cap and the offer limit fail closed when gaps.json cannot be written', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = setup();
  s.router.scheduleGapReview();
  await s.settle();
  assert.equal(s.reviews().length, 1);
  // From now on every write of the gap store fails (the store logs it and its update reports false).
  t.mock.method(s.gaps as unknown as { update: () => boolean }, 'update', () => false);
  s.idle();
  await s.settle();
  assert.equal(s.reviews().length, 1);
  s.idle();
  await s.settle();
  assert.equal(s.reviews().length, 1);
});

test('turns spent today are also counted in memory, so a stale counter in gaps.json does not reopen the cap', async (t) => {
  const s = setup({ turnsPerDay: 1 });
  s.router.scheduleGapReview();
  await s.settle();
  assert.equal(s.reviews().length, 1);
  t.mock.method(s.gaps, 'turnsOn', () => 0);
  s.idle();
  await s.settle();
  assert.equal(s.reviews().length, 1);
});

test('no review while HR has a turn in flight in any channel; its last idle sends the waiting gaps', async () => {
  for (const channel of ['dm-hania', 'gil-001']) {
    const s = setup();
    const release = s.hold();
    if (channel === 'dm-hania') s.router.send('dm-hania', 'hello');
    else {
      s.tickets.open({ key: 'GIL-001', title: 'One', openedBy: 'hania', turnCap: 60 });
      s.router.noteApproval({ id: 'a1', persona: 'hania', channel, tool: 'WebFetch', why: 'w', at: '', status: 'approved' });
    }
    s.router.scheduleGapReview();
    await sleep(20);
    assert.equal(s.calls.length, 1, channel);
    assert.equal(s.reviews().length, 0, channel);
    release();
    await s.settle();
    assert.equal(s.reviews().length, 0, channel);
    s.router.noteEvent({ type: 'status', persona: 'hania', channel, status: 'idle' });
    await s.settle();
    assert.equal(s.reviews().length, 1, channel);
  }
});

test('a card that cannot be stored is not reported, posted or marked proposed', (t) => {
  t.mock.method(console, 'error', () => {});
  const s = setup({ turnsPerDay: 0 });
  s.router.org();
  // A directory where gap-cards.json should be: the store cannot read it, so it must not write either.
  fs.mkdirSync(path.join(s.root, 'gap-cards.json'));
  assert.throws(() => s.router.proposeGap('hania', 'dm-hania', HIRE), /gap-cards\.json/);
  assert.equal(s.gaps.get('G-001')!.status, 'open');
  assert.ok(!s.log.list('dm-hania').some((m) => m.kind === 'gap'));
  assert.ok(!s.events.some((e) => e.type === 'gap'));
});

// ---- gap card actions ----

const RETRAIN = { gap: 'G-001', proposal: 'retrain', role: 'Developer', persona: 'bartek', specialty: 'Product analytics', uses: [{ entry: 'alpha', reason: 'Checks the funnels' }, { entry: 'beta', reason: 'Checks the cohorts' }], why: 'Analytics has 0 members' };

/** Opens the gaps and proposes `input` as a card. */
function propose(s: ReturnType<typeof setup>, input: unknown = HIRE): GapCard {
  s.router.org();
  const r = s.router.proposeGap('hania', 'dm-hania', input);
  assert.ok(r.ok, JSON.stringify(r));
  return (r as { card: GapCard }).card;
}

/** Copies a real persona file into the temp personas dir; `flowUses` rewrites its uses list into flow style. */
function personaFile(s: ReturnType<typeof setup>, id: string, flowUses = false): string {
  const file = path.join(s.personasDir, `${id}.md`);
  let text = fs.readFileSync(fileURLToPath(new URL(`../personas/${id}.md`, import.meta.url)), 'utf8');
  if (flowUses) text = text.replace(/^uses:\r?\n(  - .*\r?\n)+/m, 'uses: [plan-and-implement]\n');
  fs.writeFileSync(file, text);
  return file;
}

test('recruit asks HR for candidates', async () => {
  const s = setup({ turnsPerDay: 0 });
  const card = propose(s);
  const done = s.router.decideGapCard(card.id, 'recruit');
  assert.equal(done.status, 'recruited');
  assert.equal(s.gapCards.get(card.id)!.status, 'recruited');
  assert.ok(s.events.some((e) => e.type === 'gap' && e.card.id === card.id && e.card.status === 'recruited'));
  await s.settle();
  const call = s.calls.find((c) => c.input.startsWith('[gap G-001 · recruit]'));
  assert.ok(call, 'HR got a recruit turn');
  assert.ok(call.args[call.args.indexOf('--mcp-config') + 1]!.includes('dm-hania'));
  for (const part of ['Analyst', 'Team: Analytics (analytics)', 'Product analytics', 'alpha', 'Checks the funnels']) assert.ok(call.input.includes(part), part);
  assert.ok(call.input.endsWith('Post candidates with make_candidates.'));
  assert.throws(() => s.router.decideGapCard(card.id, 'recruit'), { name: 'Conflict' });
});

test('recruit names every uses entry with its reason and no specialty when there is none', async () => {
  const s = setup({ turnsPerDay: 0 });
  const { specialty: _s, ...noSpecialty } = HIRE;
  const card = propose(s, { ...noSpecialty, uses: [{ entry: 'alpha', reason: 'First reason' }, { entry: 'beta', reason: 'Second reason' }] });
  s.router.decideGapCard(card.id, 'recruit');
  await s.settle();
  const input = s.calls.find((c) => c.input.startsWith('[gap G-001 · recruit]'))!.input;
  for (const part of ['alpha', 'First reason', 'beta', 'Second reason']) assert.ok(input.includes(part), part);
  assert.ok(!/specialty/i.test(input));
});

test('recruit is only for a pending hire card, and needs an HR persona', () => {
  const s = setup({ turnsPerDay: 0 });
  const retrain = propose(s, RETRAIN);
  assert.throws(() => s.router.decideGapCard(retrain.id, 'recruit'), { name: 'Conflict' });
  assert.equal(s.gapCards.get(retrain.id)!.status, 'pending');
  assert.throws(() => s.router.decideGapCard('nope', 'recruit'), { name: 'NotFound' });

  const none = setup({ turnsPerDay: 0, personas: inCore().filter((p) => p.role !== 'HR') });
  none.gapCards.add({ gap: 'G-001', by: 'hania', channel: 'dm-hania', proposal: 'hire', role: 'Analyst', team: 'analytics', uses: [{ entry: 'alpha', reason: 'r' }], why: 'Analytics has 0 members' });
  const card = none.gapCards.list()[0]!;
  assert.throws(() => none.router.decideGapCard(card.id, 'recruit'), /HR/);
  assert.equal(none.gapCards.get(card.id)!.status, 'pending');
  assert.equal(none.calls.length, 0);
});

test('the next offer HR posts in its channel is linked to the recruited card', () => {
  const s = setup({ turnsPerDay: 0 });
  const traits = { plan: 'none', selfReview: 'checklist', tests: 'edge-cases', asksWhen: 'blocked', turnsPerTask: 30, maxActiveTickets: 5 };
  const draft = (id: string, use: string) => ({
    id, name: id, role: 'Analyst', model: 'sonnet', effort: 'medium', team: 'analytics', tools: ['Read'], uses: [use], traits,
    compactFocus: { keep: ['funnels'], drop: ['raw tool output'] }, character: 'Reads numbers.', duties: 'Reports. Handoff contract: to PM, the verdict.',
  });
  const group = (a: string, b: string) => ({ candidates: [[a, 'alpha'], [b, 'beta']].map(([id, use]) => ({ draft: draft(id!, use!), pitch: 'differs', reasons: { [use!]: 'needed' } })) });

  // An offer with no recruited card leaves cards alone.
  const card = propose(s);
  const first = s.router.makeCandidates('hania', 'dm-hania', group('ana-one', 'ana-two'));
  assert.ok(first.ok, JSON.stringify(first));
  assert.equal(s.gapCards.get(card.id)!.offerGroup, undefined);

  s.router.decideGapCard(card.id, 'recruit');
  const second = s.router.makeCandidates('hania', 'dm-hania', group('ana-three', 'ana-four'));
  assert.ok(second.ok);
  const linked = s.gapCards.get(card.id)!;
  assert.equal(linked.offerGroup, (second as { group: { id: string } }).group.id);
  assert.ok(s.events.some((e) => e.type === 'gap' && e.card.id === card.id && e.card.offerGroup === linked.offerGroup));
  // Linked once: a later offer does not move it.
  const third = s.router.makeCandidates('hania', 'dm-hania', group('ana-five', 'ana-six'));
  assert.ok(third.ok);
  assert.equal(s.gapCards.get(card.id)!.offerGroup, linked.offerGroup);
});

test('apply writes the specialty and the new uses entries', () => {
  const s = setup({ turnsPerDay: 0 });
  const file = personaFile(s, 'bartek');
  const card = propose(s, { ...RETRAIN, uses: [{ entry: 'alpha', reason: 'r' }, { entry: 'plan-and-implement', reason: 'already there' }] });
  const done = s.router.decideGapCard(card.id, 'apply');
  assert.equal(done.status, 'applied');
  assert.equal(s.gapCards.get(card.id)!.status, 'applied');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^specialty: Product analytics\r?$/m);
  assert.match(text, /^ {2}- alpha\r?$/m);
  assert.equal(text.match(/plan-and-implement/g)!.length, 1, 'an entry already there is skipped');
  const bartek = s.personas.find((p) => p.id === 'bartek')!;
  assert.equal(bartek.specialty, 'Product analytics');
  assert.ok(bartek.uses.includes('alpha'));
  const rows = new ChangeLog(statePaths(s.root).memoryDir).list('bartek');
  assert.deepEqual(rows.map((r) => [r.field, r.to, r.by]).sort(), [['specialty', 'Product analytics', 'gap G-001'], ['uses', 'alpha', 'gap G-001']]);
  const msg = s.log.list('dm-hania').at(-1)!;
  assert.equal(msg.kind, 'status');
  assert.match(msg.text, /bartek\.md changed; commit it\.$/);
  assert.ok(s.events.some((e) => e.type === 'persona' && e.persona.id === 'bartek'));
  assert.ok(s.events.some((e) => e.type === 'gap' && e.card.id === card.id && e.card.status === 'applied'));
  assert.throws(() => s.router.decideGapCard(card.id, 'apply'), { name: 'Conflict' });
});

test('apply that finds the persona already matching changes nothing and still closes the card', () => {
  const s = setup({ turnsPerDay: 0 });
  const file = personaFile(s, 'bartek');
  const before = fs.readFileSync(file, 'utf8');
  const card = propose(s, { ...RETRAIN, specialty: undefined, uses: [{ entry: 'plan-and-implement', reason: 'r' }] });
  assert.equal(s.router.decideGapCard(card.id, 'apply').status, 'applied');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.match(s.log.list('dm-hania').at(-1)!.text, /nothing changed/);
});

test('an apply that fails midway keeps what was written, leaves the card pending and names the step', () => {
  const s = setup({ turnsPerDay: 0 });
  const file = personaFile(s, 'bartek', true);
  const card = propose(s, RETRAIN);
  assert.throws(() => s.router.decideGapCard(card.id, 'apply'), /apply failed at uses.*alpha/);
  assert.equal(s.gapCards.get(card.id)!.status, 'pending');
  assert.match(fs.readFileSync(file, 'utf8'), /^specialty: Product analytics\r?$/m);
  const rows = new ChangeLog(statePaths(s.root).memoryDir).list('bartek');
  assert.deepEqual(rows.map((r) => r.field), ['specialty']);
  assert.ok(s.events.some((e) => e.type === 'persona' && e.persona.id === 'bartek'), 'the written specialty reaches the UI');
});

test('dismiss closes the card and dismisses the gap at its current measure', () => {
  const s = setup({ turnsPerDay: 0 });
  const card = propose(s);
  const done = s.router.decideGapCard(card.id, 'dismiss');
  assert.equal(done.status, 'dismissed');
  const gap = s.gaps.get('G-001')!;
  assert.equal(gap.status, 'dismissed');
  assert.equal(gap.dismissedMeasure, gap.measure);
  assert.ok(s.events.some((e) => e.type === 'gap' && e.card.id === card.id && e.card.status === 'dismissed'));
  assert.ok(s.events.some((e) => e.type === 'org'));
});

test('a decided or superseded card refuses further actions', () => {
  const s = setup({ turnsPerDay: 0 });
  const first = propose(s);
  const second = (s.router.proposeGap('hania', 'dm-hania', { ...HIRE, specialty: 'Marketing analytics' }) as { card: GapCard }).card;
  for (const action of ['recruit', 'apply', 'dismiss'] as const) {
    assert.throws(() => s.router.decideGapCard(first.id, action), { name: 'Conflict' }, `superseded ${action}`);
  }
  s.router.decideGapCard(second.id, 'dismiss');
  for (const action of ['recruit', 'apply', 'dismiss'] as const) {
    assert.throws(() => s.router.decideGapCard(second.id, action), { name: 'Conflict' }, `dismissed ${action}`);
  }
  assert.throws(() => s.router.decideGapCard('nope', 'dismiss'), { name: 'NotFound' });
});

test('apply is only for a pending retrain card', () => {
  const s = setup({ turnsPerDay: 0 });
  const card = propose(s);
  assert.throws(() => s.router.decideGapCard(card.id, 'apply'), { name: 'Conflict' });
  assert.equal(s.gapCards.get(card.id)!.status, 'pending');
});

test('a close_gap the gap store cannot record throws before closing the card or posting', (t) => {
  t.mock.method(console, 'error', () => {});
  const s = setup({ turnsPerDay: 0 });
  const card = propose(s);
  const posted = s.log.list('dm-hania').length;
  t.mock.method(s.gaps, 'dismiss', () => false);
  assert.throws(() => s.router.closeGap('hania', 'dm-hania', { gap: 'G-001', reason: 'Later' }), /G-001/);
  assert.equal(s.gapCards.get(card.id)!.status, 'pending');
  assert.equal(s.log.list('dm-hania').length, posted);
  assert.equal(s.gaps.get('G-001')!.status, 'proposed');
});

test('a recruited or applied card settles its gap, and a worse measure later reopens the gap', () => {
  const s = setup({ turnsPerDay: 0 });
  s.router.org();
  const skills = s.idOf('skills-unowned');
  const hire = propose(s, { ...HIRE, gap: skills, why: '2 skills have no owner' });
  s.router.decideGapCard(hire.id, 'recruit');
  assert.equal(s.gaps.get(skills)!.status, 'proposed');
  assert.equal(s.gaps.get(skills)!.settledMeasure, 2);
  s.router.org();
  assert.equal(s.gaps.get(skills)!.status, 'proposed');
  // A third unowned skill: the gap is worse than when the card was decided, so it is open to a review again.
  fs.mkdirSync(path.join(s.root, '.claude', 'skills', 'gamma'), { recursive: true });
  fs.writeFileSync(path.join(s.root, '.claude', 'skills', 'gamma', 'SKILL.md'), '---\nname: gamma\ndescription: Gamma checks\n---\nBody.\n');
  s.router.org();
  const g = s.gaps.get(skills)!;
  assert.deepEqual([g.status, g.offers, g.cardId, g.settledMeasure], ['open', 0, undefined, undefined]);

  personaFile(s, 'bartek');
  const retrain = propose(s, { ...RETRAIN, gap: skills, uses: [{ entry: 'alpha', reason: 'r' }], why: '3 skills have no owner' });
  assert.equal(s.gaps.get(skills)!.settledMeasure, undefined);
  s.router.decideGapCard(retrain.id, 'apply');
  assert.equal(s.gaps.get(skills)!.settledMeasure, 3);
});

test('a dismiss the gap store cannot record leaves the card pending and can be retried', (t) => {
  t.mock.method(console, 'error', () => {});
  const s = setup({ turnsPerDay: 0 });
  const card = propose(s);
  const real = path.join(s.root, 'gaps.json');
  const saved = fs.readFileSync(real, 'utf8');
  fs.rmSync(real);
  fs.mkdirSync(real); // the store can neither read nor write it
  assert.throws(() => s.router.decideGapCard(card.id, 'dismiss'), /G-001/);
  assert.equal(s.gapCards.get(card.id)!.status, 'pending');
  fs.rmdirSync(real);
  fs.writeFileSync(real, saved);
  assert.equal(s.router.decideGapCard(card.id, 'dismiss').status, 'dismissed');
  assert.equal(s.gaps.get('G-001')!.status, 'dismissed');
});

test('an apply whose card cannot be stored names the card step and still reports the written file', (t) => {
  t.mock.method(console, 'error', () => {});
  const s = setup({ turnsPerDay: 0 });
  personaFile(s, 'bartek');
  const card = propose(s, RETRAIN);
  const failing = t.mock.method(s.gapCards, 'update', () => { throw new Error('disk full'); });
  s.events.length = 0;
  assert.throws(() => s.router.decideGapCard(card.id, 'apply'), /apply failed at card.*already written: specialty, uses.*bartek\.md/);
  assert.ok(s.events.some((e) => e.type === 'persona' && e.persona.id === 'bartek'));
  failing.mock.restore();
  assert.equal(s.gapCards.get(card.id)!.status, 'pending');
  // The retry finds the file already written and closes the card.
  assert.equal(s.router.decideGapCard(card.id, 'apply').status, 'applied');
});
