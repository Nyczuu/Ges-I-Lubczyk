import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPersonas } from '../src/personas.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { PreferencesStore } from '../src/state/preferences.ts';
import { SessionMap } from '../src/state/sessions.ts';
import { AgreementStore } from '../src/state/agreements.ts';
import { ApprovalStore } from '../src/state/approvals.ts';
import { FeedbackStore } from '../src/state/feedback.ts';
import { ChangeLog } from '../src/state/changes.ts';
import { OfferStore } from '../src/state/offers.ts';
import { statePaths } from '../src/state/paths.ts';
import { TicketStore } from '../src/state/tickets.ts';
import { ScoutingStore } from '../src/state/scouting.ts';
import { TrainingStore } from '../src/state/training.ts';
import { BrainstormStore } from '../src/state/brainstorm.ts';
import { SnapshotStore } from '../src/state/snapshots.ts';
import { SettingsStore } from '../src/state/settings.ts';
import { StatsStore } from '../src/state/stats.ts';
import { AieCardStore } from '../src/state/aie-cards.ts';
import { GapCardStore } from '../src/state/gap-cards.ts';
import { GapStore } from '../src/state/gaps.ts';
import { InterviewStore } from '../src/state/interviews.ts';
import { NoteStore } from '../src/state/notes.ts';
import { BadRequest } from '../src/team/ticket-router.ts';
import { Conflict, Forbidden, Router } from '../src/router.ts';
import { GitError, type TicketGit } from '../src/git/ticket-git.ts';
import { renderForInput } from '../src/team/messages.ts';
import type { RunOptions, RunResult } from '../src/claude/runner.ts';
import type { Message, TeamEvent } from '../src/types.ts';

const personas = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Scouting deps for a Router under `root`; the runner is never reached in these tests. */
const scoutingDeps = (root: string) => ({
  training: new TrainingStore({ sessions: path.join(root, 'tr', 'sessions.json'), cards: path.join(root, 'tr', 'cards.json') }), brainstorm: new BrainstormStore({ sessions: path.join(root, 'bs', 'sessions.json'), cards: path.join(root, 'bs', 'cards.json') }), preferences: new PreferencesStore(path.join(root, 'preferences.json')),
  scouting: new ScoutingStore({
    sessions: path.join(root, 'scouting', 'sessions.json'), cards: path.join(root, 'scouting', 'cards.json'), skips: path.join(root, 'scouting', 'skips.json'),
    fetches: path.join(root, 'scouting', 'fetches.json'), reviews: path.join(root, 'scouting', 'reviews.json'),
  }),
  snapshots: new SnapshotStore(path.join(root, 'scouting', 'snapshots.json')),
  runner: () => Promise.reject(new Error('not used')),
  scoutCache: path.join(root, 'scout-cache'),
});

/** Live team settings (the flags as defaults) and persona stats under `root`. */
const teamDeps = (root: string, o: { compactAt?: number; turnCap?: number } = {}) => ({
  settings: new SettingsStore(path.join(root, 'settings.json'), { compactAt: o.compactAt ?? 0.7, ticketTurnCap: o.turnCap ?? 60, sweepHours: 0, gapTurnsPerDay: 3 }),
  stats: new StatsStore(path.join(root, 'stats.json')),
  aieCards: new AieCardStore(path.join(root, 'aie-cards.json')),
  gaps: new GapStore(path.join(root, 'gaps.json')), gapCards: new GapCardStore(path.join(root, 'gap-cards.json')),
});

type Fake = (o: RunOptions, n: number) => Promise<Partial<RunResult>> | Partial<RunResult>;

function setup(fake: Fake, opts: { compactAt?: number; turnCap?: number; git?: TicketGit; personas?: typeof personas; stats?: StatsStore } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'router-'));
  const p = statePaths(root);
  fs.mkdirSync(p.runDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'personas'));
  fs.writeFileSync(path.join(root, 'personas', 'teams.yml'), 'teams:\n  - id: qa\n    name: Quality\n');
  const log = new ChannelLog(p.channelsDir);
  const sessions = new SessionMap(p.sessionsFile);
  const agreements = new AgreementStore(p.memoryDir);
  const approvals = new ApprovalStore(p.approvalsFile);
  const tickets = new TicketStore(p.ticketsFile);
  const offers = new OfferStore(p.offersFile);
  const feedback = new FeedbackStore(p.feedbackFile);
  const changes = new ChangeLog(p.memoryDir);
  const events: TeamEvent[] = [];
  const calls: RunOptions[] = [];
  const run = async (o: RunOptions): Promise<RunResult> => {
    calls.push(o);
    const r = await fake(o, calls.length);
    return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0, ...r };
  };
  const git: TicketGit = opts.git ?? {
    create: (id) => {
      const worktree = path.join(root, 'worktrees', id);
      fs.mkdirSync(worktree, { recursive: true });
      return { worktree, branch: `team/${id}`, base: 'develop' };
    },
    openDraftPr: () => Promise.reject(new Error('not used')),
    knownKeys: () => [],
  };
  const { settings, stats: ownStats } = teamDeps(root, opts);
  const stats = opts.stats ?? ownStats;
  const router = new Router({
    personas: opts.personas ?? personas, log, sessions, agreements, approvals, tickets, git, offers, feedback, changes, ...scoutingDeps(root), pluginsDir: path.join(root, 'plugins'), personasDir: path.join(root, 'personas'),
    specsDir: path.join(root, 'specs'), ticketPrefix: 'GIL', settings, stats, aieCards: new AieCardStore(path.join(root, 'aie-cards.json')),
    gaps: new GapStore(path.join(root, 'gaps.json')), gapCards: new GapCardStore(path.join(root, 'gap-cards.json')),
    runDir: p.runDir, notesFile: p.notesFile, repoRoot: root, interviews: new InterviewStore(path.join(root, 'interviews.json')),
    mcpConfig: (persona, channel) => path.join(p.runDir, `${persona}-${channel}.mcp.json`),
    run, bin: 'claude', contextWindow: 200000, turnTimeoutMs: 60000,
    emit: (e) => events.push(e),
  });
  return { router, log, sessions, agreements, approvals, tickets, offers, feedback, changes, events, calls, p, root, git, settings, stats };
}

test('queues turns per channel', async () => {
  const spans: { start: number; end: number }[] = [];
  const { router, log } = setup(async () => {
    const s = { start: Date.now(), end: 0 };
    spans.push(s);
    await sleep(50);
    s.end = Date.now();
    return {};
  });
  router.send('dm-bartek', 'one');
  router.send('dm-bartek', 'two');
  await router.idle();
  assert.equal(spans.length, 2);
  assert.ok(spans[1].start >= spans[0].end);
  // send() appends the developer message synchronously, so both land before either reply.
  assert.deepEqual(log.list('dm-bartek').map((m) => m.author), ['you', 'you', 'bartek', 'bartek']);
});

test('different personas run in parallel', async () => {
  const spans: { start: number; end: number }[] = [];
  const { router } = setup(async () => {
    const s = { start: Date.now(), end: 0 };
    spans.push(s);
    await sleep(50);
    s.end = Date.now();
    return {};
  });
  router.send('dm-bartek', 'a');
  router.send('dm-kasia', 'b');
  await router.idle();
  assert.ok(spans[1].start < spans[0].end);
});

test('failed turn posts system message and keeps session', async () => {
  const { router, log, events, calls } = setup((_o, n) =>
    n === 1 ? { ok: false, text: 'usage limit reached', sessionCreated: true } : {});
  router.send('dm-bartek', 'a');
  await router.idle();
  const msgs = log.list('dm-bartek');
  assert.ok(msgs.some((m) => m.kind === 'system' && m.text === 'Bartek could not finish: usage limit reached'));
  const statuses = events.filter((e) => e.type === 'status');
  assert.equal(statuses.at(-1)?.type === 'status' && statuses.at(-1)!.status, 'idle');
  router.send('dm-bartek', 'b');
  await router.idle();
  assert.ok(calls[1].args.includes('--resume'));
  assert.ok(!calls[1].args.includes('--session-id'));
});

test('compacts above threshold', async () => {
  const { router, log, calls } = setup((_o, n) => (n === 1 ? { contextTokens: 150000 } : {}));
  router.send('dm-bartek', 'a');
  await router.idle();
  assert.equal(calls.length, 2);
  assert.ok(calls[1].input.startsWith('/compact Keep:'));
  assert.ok(calls[1].args.includes('--resume'));
  const last = log.list('dm-bartek').at(-1)!;
  assert.equal(last.kind, 'status');
  assert.equal(last.text, "Compacted Bartek's context at 75%.");
});

test('no compaction below threshold', async () => {
  const { router, calls } = setup(() => ({ contextTokens: 100000 }));
  router.send('dm-bartek', 'a');
  await router.idle();
  assert.equal(calls.length, 1);
});

test('failed compaction does not block', async () => {
  const { router, log, calls } = setup((_o, n) =>
    n === 1 ? { contextTokens: 150000 } : n === 2 ? { ok: false, text: 'boom' } : {});
  router.send('dm-bartek', 'a');
  router.send('dm-bartek', 'b');
  await router.idle();
  assert.ok(log.list('dm-bartek').some((m) => m.kind === 'system' && m.text === 'Bartek could not compact: boom'));
  assert.equal(calls.length, 3);
  assert.equal(calls[2].input, 'b');
});

test('accepted agreements reach the next turn prompt', async () => {
  const { router, agreements, calls } = setup(() => ({}));
  const a = agreements.propose({
    persona: 'bartek', rule: 'Always use StoreId', why: 'leaks', withWhom: 'you', channel: 'dm-bartek',
  });
  agreements.decide(a.id, 'accepted');
  let prompt = '';
  const orig = calls;
  router.send('dm-bartek', 'a');
  await router.idle();
  const idx = orig[0].args.indexOf('--append-system-prompt-file');
  prompt = fs.readFileSync(orig[0].args[idx + 1], 'utf8');
  assert.ok(prompt.includes('Always use StoreId'));
});

test('unknown channel throws synchronously', () => {
  const { router } = setup(() => ({}));
  assert.throws(() => router.send('dm-nobody', 'x'));
});

test('empty text and thrown run do not stall the queue', async () => {
  const { router, log } = setup((_o, n) => {
    if (n === 1) throw new Error('kaboom');
    return { text: '' };
  });
  router.send('dm-bartek', 'a');
  router.send('dm-bartek', 'b');
  await router.idle();
  const msgs = log.list('dm-bartek');
  assert.ok(msgs.some((m) => m.kind === 'system' && m.text.includes('kaboom')));
  assert.ok(msgs.some((m) => m.author === 'bartek' && m.kind === 'text' && m.text === ''));
});

test('every logged message is emitted and status brackets the turn', async () => {
  const { router, log, events } = setup(() => ({}));
  router.send('dm-bartek', 'a');
  await router.idle();
  const emitted = events.flatMap((e) => (e.type === 'message' ? [e.message.id] : []));
  assert.deepEqual(emitted, log.list('dm-bartek').map((m) => m.id));
  const st = events.filter((e) => e.type === 'status').map((e) => e.type === 'status' && e.status);
  assert.deepEqual(st, ['working', 'idle']);
});

function propose(a: AgreementStore, status: 'accepted' | 'rejected') {
  const p = a.propose({ persona: 'bartek', rule: 'Rule X', why: 'reason Y', withWhom: 'you', channel: 'dm-bartek' });
  return a.decide(p.id, status);
}

test('announces an accepted agreement in the next turn input, once', async () => {
  const { router, agreements, calls } = setup(() => ({ sessionCreated: true }));
  router.noteAgreement(propose(agreements, 'accepted'));
  router.send('dm-bartek', 'hi');
  router.send('dm-bartek', 'again');
  await router.idle();
  assert.equal(calls[0].input, '[team note] The developer accepted this agreement; it is now in force: Rule X (because reason Y).\n\nhi');
  assert.equal(calls[1].input, 'again');
});

test('a direct task is noted to the PM', async () => {
  const { router, log, events, calls } = setup(() => ({}));
  assert.equal(router.noteDirectTask('bartek', 'fix the login test'), true);
  const msg = log.list('dm-piotr').at(-1)!;
  assert.equal(msg.author, 'system');
  assert.equal(msg.kind, 'status');
  assert.equal(msg.text, 'Bartek took a direct task from you: fix the login test');
  assert.ok(events.some((e) => e.type === 'message' && e.message.id === msg.id));
  router.send('dm-piotr', 'hi');
  await router.idle();
  assert.ok(calls[0].input.startsWith('[team note] Bartek took a direct task from the developer: fix the login test.'));
  assert.ok(calls[0].input.endsWith('hi'));
});

test('the PM cannot note a direct task to itself', () => {
  const { router, log } = setup(() => ({}));
  assert.throws(() => router.noteDirectTask('piotr', 'x'), Forbidden);
  assert.equal(log.list('dm-piotr').length, 0);
});

test('a direct task with no PM loaded is a no-op', () => {
  const { router, log } = setup(() => ({}), { personas: personas.filter((p) => p.role !== 'PM') });
  assert.equal(router.noteDirectTask('bartek', 'x'), false);
  assert.equal(log.list('dm-piotr').length, 0);
});

test('announces a rejected agreement', async () => {
  const { router, agreements, calls } = setup(() => ({}));
  router.noteAgreement(propose(agreements, 'rejected'));
  router.send('dm-bartek', 'hi');
  await router.idle();
  assert.equal(calls[0].input, '[team note] The developer rejected the proposed agreement: Rule X.\n\nhi');
});

test('re-queues notes when the turn fails before a session result', async () => {
  const { router, agreements, calls } = setup((_o, n) => {
    if (n === 1) throw new Error('spawn ENOENT');
    return {};
  });
  router.noteAgreement(propose(agreements, 'accepted'));
  router.send('dm-bartek', 'one');
  router.send('dm-bartek', 'two');
  await router.idle();
  assert.ok(calls[0].input.startsWith('[team note]'));
  assert.ok(calls[1].input.startsWith('[team note]'));
  assert.ok(calls[1].input.endsWith('two'));
});

test('notes survive a router restart', async () => {
  const first = setup(() => ({}));
  first.router.noteAgreement(propose(first.agreements, 'accepted'));
  const calls: RunOptions[] = [];
  const second = new Router({
    personas, log: first.log, sessions: first.sessions, agreements: first.agreements, approvals: first.approvals, tickets: first.tickets,
    offers: first.offers, feedback: first.feedback, changes: new ChangeLog(first.p.memoryDir), ...scoutingDeps(first.root), pluginsDir: path.join(first.root, 'plugins'), personasDir: path.join(first.root, 'personas'),
    specsDir: first.p.runDir, ticketPrefix: 'GIL', ...teamDeps(first.root),
    runDir: first.p.runDir, notesFile: first.p.notesFile, repoRoot: first.p.runDir, interviews: new InterviewStore(path.join(first.root, 'interviews.json')),
    git: first.git, mcpConfig: () => 'x.json',
    run: async (o) => { calls.push(o); return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }; },
    bin: 'claude', contextWindow: 200000, turnTimeoutMs: 60000, emit: () => {},
  });
  second.send('dm-bartek', 'hi');
  await second.idle();
  assert.equal(calls[0].input, '[team note] The developer accepted this agreement; it is now in force: Rule X (because reason Y).\n\nhi');
});

test('a restart mid-turn resumes the session instead of re-creating it', async () => {
  const first = setup((o) => {
    o.onEvent({ kind: 'init' });
    return new Promise<Partial<RunResult>>(() => { /* backend dies: never resolves */ });
  });
  first.router.send('dm-bartek', 'hi');
  await sleep(50);
  const calls: RunOptions[] = [];
  const second = new Router({
    personas, log: first.log, sessions: new SessionMap(first.p.sessionsFile), agreements: first.agreements, approvals: first.approvals,
    tickets: first.tickets, offers: first.offers, feedback: first.feedback, changes: new ChangeLog(first.p.memoryDir), ...scoutingDeps(first.root), pluginsDir: path.join(first.root, 'plugins'), personasDir: path.join(first.root, 'personas'), specsDir: first.p.runDir, ticketPrefix: 'GIL', ...teamDeps(first.root),
    runDir: first.p.runDir, notesFile: first.p.notesFile, repoRoot: first.p.runDir, interviews: new InterviewStore(path.join(first.root, 'interviews.json')),
    git: first.git, mcpConfig: () => 'x.json',
    run: async (o) => { calls.push(o); return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }; },
    bin: 'claude', contextWindow: 200000, turnTimeoutMs: 60000, emit: () => {},
  });
  second.send('dm-bartek', 'again');
  await second.idle();
  assert.ok(calls[0].args.includes('--resume'));
  assert.ok(!calls[0].args.includes('--session-id'));
});

test('a failed result without a created session restores queued notes exactly once', async () => {
  const { router, agreements, calls } = setup((_o, n) => (n === 1 ? { ok: false, text: 'nope', sessionCreated: false } : {}));
  router.noteAgreement(propose(agreements, 'accepted'));
  router.send('dm-bartek', 'one');
  router.send('dm-bartek', 'two');
  router.send('dm-bartek', 'three');
  await router.idle();
  assert.ok(calls[0].input.startsWith('[team note]'));
  assert.ok(calls[1].input.startsWith('[team note]'));
  assert.equal(calls[1].input.split('[team note]').length, 2);
  assert.ok(!calls[2].input.includes('[team note]'));
});

test('router passes the turn timeout to the runner', async () => {
  const { router, calls } = setup(() => ({}));
  router.send('dm-bartek', 'hi');
  await router.idle();
  assert.equal(calls[0].timeoutMs, 60000);
});

// ---- Ticket channels (slice 2a) ----

/** The persona a fake run belongs to, read from its prompt file name `<persona>-<channel>.prompt.md`. */
function who(o: RunOptions): string {
  const idx = o.args.indexOf('--append-system-prompt-file');
  return path.basename(o.args[idx + 1]).split('-')[0];
}
function promptOf(o: RunOptions): string {
  const idx = o.args.indexOf('--append-system-prompt-file');
  return fs.readFileSync(o.args[idx + 1], 'utf8');
}
const CH = 'gil-001';
function posted(r: ReturnType<Router['postTeam']>): Message {
  assert.ok(r.ok, r.ok ? '' : r.error);
  return r.message;
}

test('openTicket is PM only and allocates the next key', () => {
  const { router, events } = setup(() => ({}));
  assert.throws(() => router.openTicket('ola', 'Gift wrapping'), Forbidden);
  const t = router.openTicket('piotr', 'Gift wrapping');
  assert.equal(t.key, 'GIL-001');
  assert.equal(t.id, CH);
  assert.equal(t.turnCap, 60);
  assert.deepEqual(t.members, ['piotr']);
  assert.ok(events.some((e) => e.type === 'ticket' && e.ticket.id === CH));
  assert.equal(router.openTicket('piotr', 'Second').key, 'GIL-002');
});

test('retitleTicket is PM only, posts the old title once, and skips an unchanged title', () => {
  const { router, events, log } = setup(() => ({}));
  const t = router.openTicket('piotr', 'Shelf life under price');
  assert.throws(() => router.retitleTicket('ola', t.id, 'Ingredient count under price'), Forbidden);
  assert.throws(() => router.retitleTicket('piotr', 'gil-999', 'x'));
  const before = events.length;
  const r = router.retitleTicket('piotr', t.id, 'Ingredient count under price');
  assert.equal(r.title, 'Ingredient count under price');
  assert.ok(events.slice(before).some((e) => e.type === 'ticket' && e.ticket.title === 'Ingredient count under price'));
  const lines = log.list(t.id).filter((m) => m.author === 'system' && m.text.includes('renamed'));
  assert.deepEqual(lines.map((m) => m.text), ['Piotr renamed GIL-001 (was: Shelf life under price).']);
  router.retitleTicket('piotr', t.id, 'Ingredient count under price');
  assert.equal(log.list(t.id).filter((m) => m.text.includes('renamed')).length, 1);
});

test('unknown ticket channel throws synchronously', () => {
  const { router } = setup(() => ({}));
  assert.throws(() => router.send('gil-999', 'x'));
});

test('developer message in a ticket goes to the PM', async () => {
  const { router, log, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  const m = router.send(CH, 'Please get this specified');
  await router.idle();
  assert.equal(calls.length, 1);
  assert.equal(who(calls[0]), 'piotr');
  assert.equal(calls[0].input, `[GIL-001 · id ${m.id} · from the developer]\nPlease get this specified`);
  assert.equal(m.kind, 'text');
  assert.equal(m.author, 'you');
  assert.equal(m.to, 'piotr');
  assert.equal(log.list(CH)[0].id, m.id);
});

test('@mention routes to that persona', async () => {
  const { router, tickets, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  const m = router.send(CH, '@ola check the scope');
  await router.idle();
  assert.equal(calls.length, 1);
  assert.equal(who(calls[0]), 'ola');
  assert.equal(calls[0].input, `[GIL-001 · id ${m.id} · from the developer]\ncheck the scope`);
  assert.equal(m.text, 'check the scope');
  assert.equal(m.to, 'ola');
  assert.deepEqual(tickets.get(CH)!.members, ['piotr', 'ola']);
});

test('@ of an unknown id is left in the text and goes to the PM', async () => {
  const { router, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, '@nobody hello');
  await router.idle();
  assert.equal(who(calls[0]), 'piotr');
  assert.ok(calls[0].input.endsWith('@nobody hello'));
});

test('handoff to a persona runs its turn with the rendered input', async () => {
  const { router, tickets, calls, events } = setup(() => ({}));
  const t = router.openTicket('piotr', 'Gift wrapping');
  const r = router.postTeam('piotr', CH, { type: 'handoff', to: 'ola', text: 'Ticket opened, please spec it.', ref: 'Docs/Specs' });
  const m = posted(r);
  assert.equal(r.ok && r.escalated, false);
  await router.idle();
  assert.equal(calls.length, 1);
  assert.equal(who(calls[0]), 'ola');
  assert.equal(calls[0].input, renderForInput(m, { personas, ticket: t }));
  assert.deepEqual(tickets.get(CH)!.members, ['piotr', 'ola']);
  assert.ok(events.some((e) => e.type === 'message' && e.message.id === m.id));
  assert.ok(events.some((e) => e.type === 'ticket' && e.ticket.members.includes('ola')));
});

test('answer runs the asker\'s turn', async () => {
  const { router, tickets, calls } = setup(() => ({}));
  const t = router.openTicket('piotr', 'Gift wrapping');
  tickets.addMember(CH, 'ola');
  const q = posted(router.postTeam('ola', CH, { type: 'question', to: 'tomek', text: 'Is the cart extensible?', blocking: true }));
  await router.idle();
  assert.equal(who(calls[0]), 'tomek');
  const a = posted(router.postTeam('tomek', CH, { type: 'answer', replyTo: q.id, text: 'Yes, via attributes.' }));
  await router.idle();
  assert.equal(calls.length, 2);
  assert.equal(who(calls[1]), 'ola');
  assert.equal(calls[1].input, renderForInput(a, { personas, ticket: tickets.get(CH)!, question: q }));
  assert.equal(t.key, 'GIL-001');
});

test('decision runs no turn', async () => {
  const { router, log, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  for (const type of ['decision', 'proposal', 'status'] as const) {
    posted(router.postTeam('piotr', CH, { type, text: 'Gift wrap is per order.', why: 'simpler' }));
  }
  await router.idle();
  assert.equal(calls.length, 0);
  assert.equal(log.list(CH).length, 3);
});

test('invalid team message is rejected 400 and stores nothing', async () => {
  const { router, log, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  const r = router.postTeam('piotr', CH, { type: 'thanks', text: 'x' });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.status, 400);
  assert.ok(!r.ok && r.error.startsWith('unknown type'));
  await router.idle();
  assert.equal(log.list(CH).length, 0);
  assert.equal(calls.length, 0);
});

test('denied tool calls are posted: activity in a ticket, system line in a DM', async () => {
  const long = `npm test ${'x'.repeat(200)}`;
  const { router, log } = setup(() => ({
    denials: [{ tool: 'Bash', input: 'cd src && npm test' }, { tool: 'Bash', input: long }],
  }));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  router.send('dm-bartek', 'hi');
  await router.idle();
  const denied = log.list(CH).filter((m) => m.text.includes('was denied'));
  assert.deepEqual(denied.map((m) => [m.author, m.kind]), [['piotr', 'activity'], ['piotr', 'activity']]);
  assert.equal(denied[0].text, 'Piotr was denied Bash: cd src && npm test');
  assert.equal(denied[1].text, `Piotr was denied Bash: ${long.slice(0, 120)}`);
  const dm = log.list('dm-bartek').filter((m) => m.text.includes('was denied'));
  assert.deepEqual(dm.map((m) => [m.author, m.kind]), [['system', 'system'], ['system', 'system']]);
  assert.equal(dm[0].text, 'Bartek was denied Bash: cd src && npm test');
});

test('non-member post is rejected 403 and stores nothing', async () => {
  const { router, log, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  const r = router.postTeam('tomek', CH, { type: 'status', text: 'hi' });
  assert.deepEqual(r, { ok: false, status: 403, error: 'not a member of GIL-001' });
  await router.idle();
  assert.equal(log.list(CH).length, 0);
  assert.equal(calls.length, 0);
});

test('final reply in a ticket is activity, not text', async () => {
  const { router, log } = setup((o) => {
    o.onEvent({ kind: 'activity', text: 'Read: Docs/Specs' });
    return { text: 'x'.repeat(400) };
  });
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  const mine = log.list(CH).filter((m) => m.author === 'piotr');
  assert.deepEqual(mine.map((m) => m.kind), ['activity', 'activity']);
  assert.equal(mine[0].text, 'Read: Docs/Specs');
  assert.equal(mine[1].text, `Piotr finished: ${'x'.repeat(300)}`);
});

test('failed ticket turn still posts a system message', async () => {
  const { router, log } = setup(() => ({ ok: false, text: 'usage limit reached' }));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  assert.ok(log.list(CH).some((m) => m.kind === 'system' && m.author === 'system' && m.text === 'Piotr could not finish: usage limit reached'));
});

test('ticket prompt has the ticket protocol and the digest; dm prompt has the digest', async () => {
  const { router, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  router.openTicket('piotr', 'Loyalty points');
  router.send(CH, 'go');
  await router.idle();
  router.send('dm-piotr', 'hi');
  await router.idle();
  const ticketPrompt = promptOf(calls[0]);
  assert.ok(ticketPrompt.includes('## Ticket protocol\nYou are working in ticket GIL-001: Gift wrapping.'));
  assert.ok(ticketPrompt.includes('## Team\n'));
  assert.ok(ticketPrompt.includes('- piotr: Piotr, PM, product (you)\n'));
  assert.ok(ticketPrompt.includes('- ola: Ola, PO, product\n'));
  assert.ok(ticketPrompt.includes('Members of GIL-001: piotr\n'));
  assert.ok(ticketPrompt.includes('## My other work\n- GIL-002 Loyalty points (open): no messages yet'));
  const dmPrompt = promptOf(calls[1]);
  assert.ok(!dmPrompt.includes('## Ticket protocol'));
  assert.ok(dmPrompt.includes('## My other work\n- GIL-001 Gift wrapping (open): no messages yet; worktree (read it there): '));
  assert.ok(dmPrompt.includes('- GIL-002 Loyalty points (open): no messages yet; worktree (read it there): '));
});

test('digest names the persona that wrote the last team message', async () => {
  const { router, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  posted(router.postTeam('piotr', CH, { type: 'status', text: 'Spec\n\n## drafted' }));
  router.send('dm-piotr', 'hi');
  await router.idle();
  assert.ok(promptOf(calls[0]).includes('- GIL-001 Gift wrapping (open): last status by Piotr: Spec ## drafted'));
});

test('question to you mirrors into the PM channel', async () => {
  const { router, tickets, log, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  tickets.addMember(CH, 'ola');
  const text = 'Should gift wrapping be available for every product, or only for products the store owner marks? ' + 'y'.repeat(40);
  const q = posted(router.postTeam('ola', CH, { type: 'question', to: 'you', text, blocking: true }));
  await router.idle();
  assert.equal(calls.length, 0);
  assert.equal(log.list(CH).at(-1)!.id, q.id);
  const mirror = log.list('dm-piotr');
  assert.equal(mirror.length, 1);
  assert.equal(mirror[0].kind, 'status');
  assert.equal(mirror[0].author, 'system');
  assert.equal(mirror[0].text, `Ola asks you in GIL-001: ${text.slice(0, 120)}`);
});

test('escalated question posts the escalation line before the mirror', async () => {
  const { router, log, events } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  const q1 = posted(router.postTeam('piotr', CH, { type: 'question', to: 'ola', text: 'Per order or per item?', blocking: true }));
  const q2 = posted(router.postTeam('ola', CH, { type: 'question', to: 'piotr', text: 'What does the customer see?', blocking: true, replyTo: q1.id }));
  const r3 = router.postTeam('piotr', CH, { type: 'question', to: 'ola', text: 'Still: per order or per item?', blocking: true, replyTo: q2.id });
  assert.ok(r3.ok && r3.escalated);
  const q3 = posted(r3);
  assert.equal(q3.to, 'you');
  assert.equal(q3.escalatedFrom, 'ola');
  await router.idle();
  const line = log.list(CH).find((m) => m.kind === 'system' && m.text === 'Escalated to you after two rounds between Piotr and Ola.');
  assert.ok(line);
  const mirror = log.list('dm-piotr').find((m) => m.text.startsWith('Piotr asks you in GIL-001: Still'));
  assert.ok(mirror);
  const order = events.flatMap((e) => (e.type === 'message' ? [e.message.id] : []));
  assert.ok(order.indexOf(line!.id) < order.indexOf(mirror!.id));
});

test('developer answer goes to the asker', async () => {
  const { router, tickets, log, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  tickets.addMember(CH, 'ola');
  const q = posted(router.postTeam('ola', CH, { type: 'question', to: 'you', text: 'Per order or per item?', blocking: true }));
  const m = router.send(CH, 'Per order.', q.id);
  await router.idle();
  assert.equal(calls.length, 1);
  assert.equal(who(calls[0]), 'ola');
  assert.equal(calls[0].input, `[GIL-001 · id ${m.id} · the developer answered your question "Per order or per item?"]\nPer order.`);
  assert.equal(m.to, 'ola');
  assert.equal(m.replyTo, q.id);
  assert.ok(log.list(CH).some((x) => x.id === m.id && x.kind === 'text' && x.text === 'Per order.'));
});

test('ready-for-gate status updates the ticket', async () => {
  const { router, tickets, events } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  tickets.addMember(CH, 'ola');
  posted(router.postTeam('ola', CH, { type: 'status', text: 'Ready for the spec gate, I think' }));
  assert.equal(tickets.get(CH)!.status, 'open');
  posted(router.postTeam('piotr', CH, { type: 'status', text: 'Ready for the spec gate: Docs/Specs/GIL-001-gift-wrapping' }));
  assert.equal(tickets.get(CH)!.status, 'ready-for-gate');
  assert.ok(events.some((e) => e.type === 'ticket' && e.ticket.status === 'ready-for-gate'));
  await router.idle();
});

test('ready status posts a gate card with the spec ref', async () => {
  const { router, tickets, log } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  tickets.addMember(CH, 'ola');
  posted(router.postTeam('ola', CH, { type: 'handoff', to: 'piotr', text: 'Spec written.', ref: 'Docs/Specs/GIL-001-x/spec.md' }));
  posted(router.postTeam('piotr', CH, { type: 'status', text: 'Ready for the spec gate.' }));
  const card = log.list(CH).find((m) => m.card === 'gate')!;
  assert.ok(card);
  assert.equal(card.author, 'system');
  assert.equal(card.type, 'question');
  assert.equal(card.to, 'you');
  assert.equal(card.blocking, true);
  assert.equal(card.ref, 'Docs/Specs/GIL-001-x/spec.md');
  assert.deepEqual(card.options, ['approve']);
  assert.equal(card.text, 'GIL-001 is ready for the spec gate. Approve the spec, or reply with what to change.');
  assert.equal(tickets.get(CH)!.spec, 'Docs/Specs/GIL-001-x/spec.md');
  assert.ok(log.list('dm-piotr').some((m) => m.text.includes('GIL-001') && m.text.includes('asks you')));
  await router.idle();
});

test('a gate card without a spec handoff says so', async () => {
  const { router, log } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  posted(router.postTeam('piotr', CH, { type: 'status', text: 'Ready for the spec gate.' }));
  const card = log.list(CH).find((m) => m.card === 'gate')!;
  assert.equal(card.ref, undefined);
  assert.ok(card.text.endsWith('(no spec handoff found)'));
  await router.idle();
});

function readyTicket(s: ReturnType<typeof setup>) {
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'ola');
  posted(s.router.postTeam('ola', CH, { type: 'handoff', to: 'piotr', text: 'Spec written.', ref: 'Docs/Specs/GIL-001-x/spec.md' }));
  posted(s.router.postTeam('piotr', CH, { type: 'status', text: 'Ready for the spec gate.' }));
  return s.log.list(CH).find((m) => m.card === 'gate')!;
}

test('approving the gate reopens the ticket and wakes the PM', async () => {
  const s = setup(() => ({}));
  const card = readyTicket(s);
  await s.router.idle();
  const before = s.calls.length;
  const t = s.router.approveGate(CH);
  assert.equal(t.gate, 'approved');
  assert.equal(t.status, 'open');
  const line = s.log.list(CH).find((m) => m.text === 'Spec approved by the developer.')!;
  assert.equal(line.kind, 'status');
  assert.equal(line.replyTo, card.id);
  assert.ok(s.events.some((e) => e.type === 'ticket' && e.ticket.gate === 'approved'));
  await s.router.idle();
  assert.equal(s.calls.length, before + 1);
  assert.equal(who(s.calls[before]), 'piotr');
  assert.ok(s.calls[before].input.startsWith('[GIL-001 · team note] The developer approved the spec'));
  assert.ok(s.calls[before].input.includes('Docs/Specs/GIL-001-x/spec.md'));
});

test('approve without an open gate card is a conflict', async () => {
  const s = setup(() => ({}));
  s.router.openTicket('piotr', 'Gift wrapping');
  assert.throws(() => s.router.approveGate(CH), Conflict);
  const card = readyTicket(s);
  s.router.approveGate(CH);
  assert.throws(() => s.router.approveGate(CH), Conflict);
  assert.ok(card);
  await s.router.idle();
});

test('continuing a ticket stopped at the gate puts it back at the gate', async () => {
  const s = setup(() => ({}));
  const card = readyTicket(s);
  await s.router.idle();
  s.router.stopTicket(CH);
  assert.equal(s.tickets.get(CH)!.status, 'stopped');
  const t = s.router.continueTicket(CH);
  assert.equal(t.status, 'ready-for-gate');
  assert.equal(s.tickets.get(CH)!.status, 'ready-for-gate');
  assert.ok(s.events.some((e) => e.type === 'ticket' && e.ticket.status === 'ready-for-gate' && e.ticket.turnCap === 90));
  await s.router.idle();
  const approved = s.router.approveGate(CH);
  assert.equal(approved.gate, 'approved');
  assert.equal(s.log.list(CH).find((m) => m.text === 'Spec approved by the developer.')!.replyTo, card.id);
});

test('continuing a ticket stopped by the cap at the gate puts it back at the gate', async () => {
  const s = setup(() => ({}));
  readyTicket(s);
  await s.router.idle();
  // As admit() does at the cap.
  s.tickets.setStatus(CH, 'stopped');
  assert.equal(s.router.continueTicket(CH).status, 'ready-for-gate');
  await s.router.idle();
  assert.equal(s.router.approveGate(CH).gate, 'approved');
});

test('continuing reopens a ticket whose gate card is answered or approved', async () => {
  const s = setup(() => ({}));
  readyTicket(s);
  s.router.approveGate(CH);
  await s.router.idle();
  s.router.stopTicket(CH);
  assert.equal(s.router.continueTicket(CH).status, 'open');
  await s.router.idle();

  const r = setup(() => ({}));
  const card = readyTicket(r);
  r.router.send(CH, 'Change the limit.', card.id);
  await r.router.idle();
  r.router.stopTicket(CH);
  assert.equal(r.router.continueTicket(CH).status, 'open');
  await r.router.idle();
});

test('ready for the gate after approval, or while held, changes nothing', async () => {
  const s = setup(() => ({}));
  readyTicket(s);
  s.router.approveGate(CH);
  posted(s.router.postTeam('piotr', CH, { type: 'status', text: 'Ready for the spec gate again.' }));
  assert.equal(s.tickets.get(CH)!.status, 'open');
  assert.equal(s.log.list(CH).filter((m) => m.card === 'gate').length, 1);
  s.tickets.hold(CH, 'gil-009');
  posted(s.router.postTeam('piotr', CH, { type: 'status', text: 'Ready for the spec gate.' }));
  assert.equal(s.tickets.get(CH)!.status, 'held');
  assert.equal(s.log.list(CH).filter((m) => m.card === 'gate').length, 1);
  await s.router.idle();
});

test('replying to the gate card goes to the PM and reopens the ticket', async () => {
  const s = setup(() => ({}));
  const card = readyTicket(s);
  await s.router.idle();
  const before = s.calls.length;
  const m = s.router.send(CH, 'Add the gift message limit.', card.id);
  await s.router.idle();
  assert.equal(m.to, 'piotr');
  assert.equal(s.tickets.get(CH)!.status, 'open');
  assert.equal(s.tickets.get(CH)!.gate, undefined);
  assert.equal(who(s.calls[before]), 'piotr');
  assert.ok(s.events.some((e) => e.type === 'ticket' && e.ticket.status === 'open'));
});

test('developer and QA cannot join before the gate is approved', async () => {
  const s = setup(() => ({}));
  readyTicket(s);
  await s.router.idle();
  const before = s.calls.length;
  const stored = s.log.list(CH).length;
  const r = s.router.postTeam('piotr', CH, { type: 'handoff', to: 'bartek', text: 'Please build it.', ref: 'Docs/Specs/GIL-001-x/spec.md' });
  assert.deepEqual(r, { ok: false, status: 403, error: 'the spec gate of GIL-001 is not approved yet' });
  const q = s.router.postTeam('piotr', CH, { type: 'handoff', to: 'kasia', text: 'Please test it.', ref: 'Docs/Specs/GIL-001-x/spec.md' });
  assert.equal(q.ok, false);
  await s.router.idle();
  assert.equal(s.calls.length, before);
  assert.equal(s.log.list(CH).length, stored);
  // The developer may override with an @mention.
  s.router.send(CH, '@bartek take a look');
  await s.router.idle();
  assert.equal(who(s.calls[before]), 'bartek');
  s.router.approveGate(CH);
  const ok = s.router.postTeam('piotr', CH, { type: 'handoff', to: 'kasia', text: 'Please test it.', ref: 'Docs/Specs/GIL-001-x/spec.md' });
  assert.equal(ok.ok, true);
  await s.router.idle();
  assert.ok(s.calls.some((c) => who(c) === 'kasia'));
});

test('every ticket run counts a turn, compaction included', async () => {
  const { router, tickets } = setup((_o, n) => (n === 1 ? { contextTokens: 150000 } : {}));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  assert.equal(tickets.get(CH)!.turnsUsed, 2);
});

test('deliveries to different personas in one ticket run in parallel', async () => {
  const spans: { start: number; end: number }[] = [];
  const { router } = setup(async () => {
    const s = { start: Date.now(), end: 0 };
    spans.push(s);
    await sleep(50);
    s.end = Date.now();
    return {};
  });
  router.openTicket('piotr', 'Gift wrapping');
  posted(router.postTeam('piotr', CH, { type: 'handoff', to: 'ola', text: 'spec it', ref: 'a.md' }));
  posted(router.postTeam('piotr', CH, { type: 'handoff', to: 'tomek', text: 'refine it', ref: 'b.md' }));
  await router.idle();
  assert.equal(spans.length, 2);
  assert.ok(spans[1].start < spans[0].end);
});

function capCards(log: ChannelLog): Message[] {
  return log.list(CH).filter((m) => m.kind === 'team' && m.type === 'question' && m.author === 'system');
}

test('ticket turn cap stops delivery and asks the developer', async () => {
  let router!: Router;
  const s = setup((o) => {
    const me = who(o);
    const other = me === 'piotr' ? 'ola' : 'piotr';
    router.postTeam(me, CH, { type: 'handoff', to: other, text: 'your turn', ref: 'x.md' });
    return {};
  }, { turnCap: 2 });
  router = s.router;
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'start');
  await router.idle();
  assert.equal(s.calls.length, 2);
  assert.equal(s.tickets.get(CH)!.status, 'stopped');
  const cards = capCards(s.log);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].to, 'you');
  assert.equal(cards[0].text, 'GIL-001 reached its turn cap (2). Continue with 30 more turns, or stop the ticket?');
  assert.deepEqual(cards[0].options, ['continue', 'stop']);
  // Like every question to you, the cap card is mirrored into the PM's direct channel.
  const mirror = s.log.list('dm-piotr').filter((m) => m.text.startsWith('Turn cap asks you in GIL-001: '));
  assert.equal(mirror.length, 1);
  assert.equal(mirror[0].kind, 'status');
  assert.equal(mirror[0].author, 'system');
  assert.equal(mirror[0].text, `Turn cap asks you in GIL-001: ${cards[0].text.slice(0, 120)}`);
  assert.ok(s.log.list(CH).some((m) => m.kind === 'system' && m.text === 'Dropped a turn for Piotr: the ticket is stopped.'));
  assert.ok(s.events.some((e) => e.type === 'ticket' && e.ticket.status === 'stopped'));
  assert.deepEqual(router.postTeam('piotr', CH, { type: 'status', text: 'x' }), { ok: false, status: 403, error: 'GIL-001 is stopped' });
  router.send(CH, 'more');
  await router.idle();
  assert.equal(s.calls.length, 2);
  assert.equal(capCards(s.log).length, 1);
});

test('continue extends the cap and delivery resumes', async () => {
  const { router, tickets, log, calls } = setup(() => ({}), { turnCap: 1 });
  router.openTicket('piotr', 'Gift wrapping');
  assert.throws(() => router.continueTicket(CH), Conflict);
  router.send(CH, 'a');
  router.send(CH, 'b');
  await router.idle();
  assert.equal(calls.length, 1);
  assert.equal(tickets.get(CH)!.status, 'stopped');
  const t = router.continueTicket(CH);
  assert.equal(t.status, 'open');
  assert.equal(t.turnCap, 31);
  const cont = log.list(CH).at(-1)!;
  assert.equal(cont.kind, 'status');
  assert.equal(cont.text, 'Ticket continued with 30 more turns.');
  await router.idle();
  // Continuing resumes the ticket through the PM.
  assert.equal(calls.length, 2);
  assert.equal(who(calls[1]), 'piotr');
  assert.equal(calls[1].input, '[GIL-001 · team note] The developer continued the ticket. Use read_channel and hand the work on.');
  router.send(CH, 'c');
  await router.idle();
  assert.equal(calls.length, 3);
  assert.ok(calls[2].input.endsWith('\nc'));
});

test('stop keeps the ticket stopped', async () => {
  const { router, tickets, log, calls } = setup(() => ({}), { turnCap: 1 });
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'a');
  router.send(CH, 'b');
  await router.idle();
  const t = router.stopTicket(CH);
  assert.equal(t.status, 'stopped');
  assert.equal(tickets.get(CH)!.status, 'stopped');
  assert.equal(log.list(CH).at(-1)!.text, 'Ticket stopped by the developer.');
  router.send(CH, 'c');
  await router.idle();
  assert.equal(calls.length, 1);
});

/** The message id a persona sees in its rendered input header `[KEY · id <id> · ...]`. */
function idIn(input: string): string {
  const m = /^\[[A-Z0-9]+-\d+ · id ([^ ]+) · /.exec(input);
  assert.ok(m, `no id in input: ${input}`);
  return m[1]!;
}

test('personas reply by the id in their input, and three rounds escalate', async () => {
  let router!: Router;
  const s = setup((o) => {
    const me = who(o);
    const id = idIn(o.input);
    if (me === 'ola') {
      // Ola answers the question she was sent, by its id.
      posted(router.postTeam('ola', CH, { type: 'answer', replyTo: id, text: 'Per order.' }));
    } else if (me === 'piotr') {
      // Piotr follows up on the answer he was sent, by its id.
      router.postTeam('piotr', CH, { type: 'question', to: 'ola', text: 'And the price?', blocking: true, replyTo: id });
    }
    return {};
  });
  router = s.router;
  router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'ola');
  posted(router.postTeam('piotr', CH, { type: 'question', to: 'ola', text: 'Per order or per item?', blocking: true }));
  await router.idle();
  // ola answers, piotr asks again (round 2), ola answers, piotr's third question escalates.
  assert.deepEqual(s.calls.map(who), ['ola', 'piotr', 'ola', 'piotr']);
  const team = s.log.list(CH).filter((m) => m.kind === 'team');
  assert.deepEqual(team.map((m) => `${m.author}:${m.type}:${m.to}`), [
    'piotr:question:ola', 'ola:answer:piotr', 'piotr:question:ola', 'ola:answer:piotr', 'piotr:question:you',
  ]);
  assert.equal(team.at(-1)!.escalatedFrom, 'ola');
});

test('a proposal or decision with `to` runs that persona\'s turn', async () => {
  const { router, tickets, calls } = setup(() => ({}));
  const t = router.openTicket('piotr', 'Gift wrapping');
  const p = posted(router.postTeam('piotr', CH, { type: 'proposal', to: 'ola', text: 'Wrap per order.', why: 'simpler' }));
  await router.idle();
  assert.equal(calls.length, 1);
  assert.equal(who(calls[0]), 'ola');
  assert.equal(calls[0].input, renderForInput(p, { personas, ticket: { ...t, members: ['piotr', 'ola'] } }));
  posted(router.postTeam('piotr', CH, { type: 'decision', to: 'tomek', text: 'Wrap per order.', why: 'agreed' }));
  await router.idle();
  assert.equal(calls.length, 2);
  assert.equal(who(calls[1]), 'tomek');
  assert.deepEqual(tickets.get(CH)!.members, ['piotr', 'ola', 'tomek']);
});

const CONTINUE = '[GIL-001 · team note] You hit your per-turn limit; continue where you left off.';

test('ola and tomek get 80 turns per task', () => {
  assert.equal(personas.find((p) => p.id === 'ola')!.traits.turnsPerTask, 80);
  assert.equal(personas.find((p) => p.id === 'tomek')!.traits.turnsPerTask, 80);
});

test('a ticket turn that hits its per-turn limit continues once automatically', async () => {
  const { router, tickets, calls } = setup((_o, n) => (n <= 2 ? { ok: false, text: 'Stopped: turn cap of 20 reached.' } : {}));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  // The first run hits the limit, the automatic continuation hits it again: no third run.
  assert.equal(calls.length, 2);
  assert.equal(who(calls[1]), 'piotr');
  assert.equal(calls[1].input, CONTINUE);
  assert.equal(tickets.get(CH)!.turnsUsed, 2);
  // After a turn that is not an automatic continuation, the next limit hit continues again.
  router.send(CH, 'again');
  await router.idle();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].input.endsWith('again'), true);
});

test('a limit hit after a normal continuation auto-continues again', async () => {
  const { router, calls } = setup((_o, n) => (n === 1 || n === 3 ? { ok: false, text: 'Stopped: turn cap of 20 reached.' } : {}));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  assert.equal(calls.length, 2);
  router.send(CH, 'more');
  await router.idle();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].input, CONTINUE);
});

test('the automatic continuation counts against the ticket cap', async () => {
  const { router, log, calls } = setup(() => ({ ok: false, text: 'Stopped: turn cap of 20 reached.' }), { turnCap: 1 });
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  assert.equal(calls.length, 1);
  assert.equal(capCards(log).length, 1);
});

test('direct channels do not auto-continue', async () => {
  const { router, calls } = setup(() => ({ ok: false, text: 'Stopped: turn cap of 20 reached.' }));
  router.send('dm-piotr', 'go');
  await router.idle();
  assert.equal(calls.length, 1);
});

const idleLines = (log: ChannelLog) => log.list(CH).filter((m) => m.kind === 'system' && m.text.includes(' is idle.'));

test('a ticket turn that passes nothing on, with nothing else queued, says the ticket is idle', async () => {
  const { router, log } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  const lines = idleLines(log);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].author, 'system');
  assert.equal(lines[0].text, 'Piotr finished without passing anything on; GIL-001 is idle. @mention someone to resume.');
});

test('no idle line when the turn posted a team message', async () => {
  let router!: Router;
  const s = setup((o) => {
    if (who(o) === 'piotr') posted(router.postTeam('piotr', CH, { type: 'handoff', to: 'ola', text: 'spec it', ref: CH }));
    else posted(router.postTeam('ola', CH, { type: 'status', text: 'Drafting.' }));
    return {};
  });
  router = s.router;
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  assert.equal(s.calls.length, 2);
  assert.equal(idleLines(s.log).length, 0);
});

test('no idle line while another turn of the ticket is still queued or running', async () => {
  const { router, log, calls } = setup(async (o) => {
    await sleep(who(o) === 'piotr' ? 10 : 60);
    return {};
  });
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  router.send(CH, '@ola look too');
  await router.idle();
  assert.equal(calls.length, 2);
  const lines = idleLines(log);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].text.startsWith('Ola finished'));
});

test('the idle line waits for the automatic continuation', async () => {
  const { router, log, calls } = setup((_o, n) => (n === 1 ? { ok: false, text: 'Stopped: turn cap of 20 reached.' } : {}));
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'go');
  await router.idle();
  assert.equal(calls.length, 2);
  const all = log.list(CH);
  const lines = idleLines(log);
  assert.equal(lines.length, 1);
  // Posted after the continuation's own final line.
  assert.ok(all.findIndex((m) => m.id === lines[0].id) > all.findIndex((m) => m.text.startsWith('Piotr could not finish')));
  assert.equal(all.at(-1)!.id, lines[0].id);
});

test('stop works on an open ticket and drops its queued turns', async () => {
  const { router, tickets, log, calls, events } = setup(async () => { await sleep(30); return {}; });
  router.openTicket('piotr', 'Gift wrapping');
  router.send(CH, 'a');
  router.send(CH, 'b');
  await sleep(5);
  const t = router.stopTicket(CH);
  assert.equal(t.status, 'stopped');
  assert.ok(events.some((e) => e.type === 'ticket' && e.ticket.status === 'stopped'));
  await router.idle();
  // The running turn finishes; the queued one is dropped as with the cap.
  assert.equal(calls.length, 1);
  assert.equal(tickets.get(CH)!.status, 'stopped');
  const stop = log.list(CH).find((m) => m.text === 'Ticket stopped by the developer.')!;
  assert.equal(stop.kind, 'status');
  assert.equal(stop.replyTo, undefined);
  assert.ok(log.list(CH).some((m) => m.text === 'Dropped a turn for Piotr: the ticket is stopped.'));
  // No cap card: the developer stopped it. Stopping it again is a conflict; continue reopens it.
  assert.equal(capCards(log).length, 0);
  assert.throws(() => router.stopTicket(CH), Conflict);
  assert.equal(router.continueTicket(CH).status, 'open');
  await router.idle();
  assert.equal(calls.length, 2);
});

test('@mention is case-insensitive and tolerates a trailing comma or colon', async () => {
  const { router, calls } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  const a = router.send(CH, '@Ola, check the scope');
  const b = router.send(CH, '@TOMEK: refine it');
  const c = router.send(CH, '@ola,');
  await router.idle();
  assert.deepEqual([a, b, c].map((m) => [m.to, m.text]), [['ola', 'check the scope'], ['tomek', 'refine it'], ['ola', '']]);
  assert.deepEqual(calls.map(who).sort(), ['ola', 'ola', 'tomek']);
});

test('ticket turns run in the ticket worktree', async () => {
  const { router, tickets, calls, root } = setup(() => ({}));
  const t = router.openTicket('piotr', 'Gift wrapping');
  assert.equal(tickets.get(t.id)!.worktree, path.join(root, 'worktrees', 'gil-001'));
  router.send(CH, 'go');
  router.send('dm-bartek', 'hi');
  await router.idle();
  assert.equal(calls.find((c) => who(c) === 'piotr')!.cwd, path.join(root, 'worktrees', 'gil-001'));
  assert.equal(calls.find((c) => who(c) === 'bartek')!.cwd, root);
});

test('a dm turn can read the worktrees of its own tickets', async () => {
  const { router, calls, root } = setup(() => ({}));
  router.openTicket('piotr', 'Gift wrapping');
  router.send('dm-piotr', 'where is the spec?');
  router.send('dm-bartek', 'hi');
  await router.idle();
  const dirs = (o: { args: string[] }) => {
    const i = o.args.indexOf('--add-dir');
    return i < 0 ? [] : o.args.slice(i + 1, o.args.findIndex((a, j) => j > i && a.startsWith('--')));
  };
  assert.deepEqual(dirs(calls.find((c) => who(c) === 'piotr')!), [path.join(root, 'worktrees', 'gil-001')]);
  assert.deepEqual(dirs(calls.find((c) => who(c) === 'bartek')!), []);
  assert.ok(promptOf(calls.find((c) => who(c) === 'piotr')!).includes(`worktree (read it there): ${path.join(root, 'worktrees', 'gil-001')}`));
});

test('open_ticket stores nothing when the worktree cannot be created', () => {
  const git: TicketGit = {
    create: () => { throw new GitError('fatal: a branch named team/gil-001 already exists'); },
    openDraftPr: () => Promise.reject(new Error('not used')),
    knownKeys: () => [],
  };
  const { router, tickets } = setup(() => ({}), { git });
  assert.throws(() => router.openTicket('piotr', 'Gift wrapping'), GitError);
  assert.deepEqual(tickets.list(), []);
});

test('open_ticket skips keys known only to git (origin spec folders, leftover team branches)', () => {
  const created: string[] = [];
  const git: TicketGit = {
    create: (id) => { created.push(id); return { worktree: `/w/${id}`, branch: `team/${id}`, base: 'develop' }; },
    openDraftPr: () => Promise.reject(new Error('not used')),
    knownKeys: () => ['GIL-006-origin-only', 'GIL-009'],
  };
  const { router } = setup(() => ({}), { git });
  assert.equal(router.openTicket('piotr', 'Gift wrapping').key, 'GIL-010');
  assert.deepEqual(created, ['gil-010']);
});

test('a ticket from before 2b runs in the repo root', async () => {
  const { router, tickets, calls, root } = setup(() => ({}));
  tickets.open({ key: 'GIL-001', title: 'Old', openedBy: 'piotr', turnCap: 60 });
  router.send(CH, 'go');
  await router.idle();
  assert.equal(calls[0].cwd, root);
});

test('missing worktree drops the turn with a line', async () => {
  const { router, tickets, log, calls } = setup(() => ({}));
  const t = router.openTicket('piotr', 'Gift wrapping');
  const wt = tickets.get(t.id)!.worktree!;
  fs.rmSync(wt, { recursive: true });
  router.send(CH, 'go');
  await router.idle();
  assert.equal(calls.length, 0);
  const last = log.list(CH).at(-1)!;
  assert.equal(last.author, 'system');
  assert.equal(last.kind, 'system');
  assert.equal(last.text, `Piotr could not start: the worktree ${wt} is missing.`);
  assert.equal(tickets.get(t.id)!.turnsUsed, 0);
});

function fillTickets(tickets: TicketStore, persona: string, n: number): void {
  for (let i = 1; i <= n; i++) {
    const t = tickets.open({ key: `GIL-${100 + i}`, title: `Busy ${i}`, openedBy: 'piotr', turnCap: 60 });
    tickets.addMember(t.id, persona);
  }
}

test('a persona at its ticket limit is refused', async () => {
  const s = setup(() => ({}));
  s.router.openTicket('piotr', 'Gift wrapping');
  fillTickets(s.tickets, 'tomek', 5);
  const before = s.log.list(CH).length;
  const r = s.router.postTeam('piotr', CH, { type: 'handoff', to: 'tomek', text: 'Please take this.', ref: 'Docs/Specs' });
  assert.deepEqual(r, {
    ok: false, status: 403,
    error: 'Tomek already holds 5 active tickets (limit 5); give it to another TechLead or wait',
  });
  await s.router.idle();
  assert.equal(s.log.list(CH).length, before);
  assert.equal(s.calls.length, 0);
  assert.deepEqual(s.tickets.get(CH)!.members, ['piotr']);
});

test('stopped tickets and tickets with a PR do not count', () => {
  const s = setup(() => ({}));
  s.router.openTicket('piotr', 'Gift wrapping');
  fillTickets(s.tickets, 'tomek', 5);
  s.tickets.setStatus('gil-101', 'stopped');
  s.tickets.setPr('gil-102', 'https://example.test/pr/1');
  posted(s.router.postTeam('piotr', CH, { type: 'handoff', to: 'tomek', text: 'Please take this.', ref: 'Docs/Specs' }));
});

test('a member of the ticket is never refused', () => {
  const s = setup(() => ({}));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'tomek');
  fillTickets(s.tickets, 'tomek', 5);
  posted(s.router.postTeam('piotr', CH, { type: 'handoff', to: 'tomek', text: 'Back to you.', ref: 'Docs/Specs' }));
});

// Two approved tickets, Bartek in both; GIL-001 declares src/a.cs.
function twoApproved(s: ReturnType<typeof setup>) {
  for (const id of ['gil-001', 'gil-002']) {
    s.router.openTicket('piotr', `Ticket ${id}`);
    s.tickets.addMember(id, 'bartek');
    s.tickets.approveGate(id);
  }
  const first = s.router.declareFiles('bartek', 'gil-001', ['src/a.cs']);
  assert.ok(first.ok && !first.held);
}

test('declared files are stored and normalised', () => {
  const s = setup(() => ({}));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'bartek');
  s.tickets.approveGate(CH);
  const r = s.router.declareFiles('bartek', CH, ['.\\src\\a.cs', 'src/b/']);
  assert.deepEqual(r, { ok: true, held: false, overlap: [] });
  assert.deepEqual(s.tickets.get(CH)!.files, ['src/a.cs', 'src/b/']);
});

test('declare_files rejects bad input and non-developers', () => {
  const s = setup(() => ({}));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'bartek');
  s.tickets.addMember(CH, 'ola');
  // Not approved yet.
  assert.deepEqual(s.router.declareFiles('bartek', CH, ['a.cs']), { ok: false, status: 403, error: 'the spec gate of GIL-001 is not approved yet' });
  s.tickets.approveGate(CH);
  const status = (files: unknown, who = 'bartek') => {
    const r = s.router.declareFiles(who, CH, files);
    return r.ok ? 200 : r.status;
  };
  assert.equal(status(['../x']), 400);
  assert.equal(status(['a/../x']), 400);
  assert.equal(status(['/etc/x']), 400);
  assert.equal(status(['C:\\x']), 400);
  assert.equal(status(['a\nb']), 400);
  assert.equal(status([]), 400);
  assert.equal(status('a.cs'), 400);
  assert.equal(status([1]), 400);
  assert.equal(status(['x'.repeat(301)]), 400);
  assert.equal(status(Array.from({ length: 201 }, (_, i) => `f${i}.cs`)), 400);
  assert.equal(status(Array.from({ length: 200 }, (_, i) => `f${i}.cs`)), 200);
  assert.equal(status(['a.cs'], 'ola'), 403);
  assert.equal(status(['a.cs'], 'kasia'), 403);
  assert.equal(s.router.declareFiles('bartek', 'gil-999', ['a.cs']).ok, false);
});

test('overlap holds the ticket and asks the developer', () => {
  const s = setup(() => ({}));
  twoApproved(s);
  const r = s.router.declareFiles('bartek', 'gil-002', ['src/']);
  assert.deepEqual(r, { ok: true, held: true, overlap: [{ ticket: 'GIL-001', files: ['src/a.cs'] }] });
  const t = s.tickets.get('gil-002')!;
  assert.equal(t.status, 'held');
  assert.equal(t.heldBy, 'gil-001');
  const card = s.log.list('gil-002').find((m) => m.card === 'overlap')!;
  assert.equal(card.to, 'you');
  assert.equal(card.blocking, true);
  assert.deepEqual(card.options, ['parallel', 'hold']);
  assert.equal(card.text, 'GIL-002 touches files GIL-001 is changing: src/a.cs. Run both in parallel, or hold GIL-002 until GIL-001 has its draft PR?');
  const mirror = s.log.list('dm-piotr').find((m) => m.text.includes('GIL-002 touches files'));
  assert.ok(mirror);
  assert.ok(s.events.some((e) => e.type === 'ticket' && e.ticket.id === 'gil-002' && e.ticket.status === 'held'));
});

test('only the first overlapping ticket holds it, and tickets still waiting do not count', () => {
  const s = setup(() => ({}));
  twoApproved(s);
  s.router.openTicket('piotr', 'Third');
  s.tickets.addMember('gil-003', 'bartek');
  s.tickets.approveGate('gil-003');
  const held = s.router.declareFiles('bartek', 'gil-002', ['src/']);
  assert.ok(held.ok && held.held);
  // GIL-002 is held, so it is not in implementation: GIL-003 only meets GIL-001.
  const r = s.router.declareFiles('bartek', 'gil-003', ['src/', 'lib/']);
  assert.deepEqual(r, { ok: true, held: true, overlap: [{ ticket: 'GIL-001', files: ['src/a.cs'] }] });
  assert.equal(s.tickets.get('gil-003')!.heldBy, 'gil-001');
  // No overlap, no hold.
  s.router.openTicket('piotr', 'Fourth');
  s.tickets.addMember('gil-004', 'bartek');
  s.tickets.approveGate('gil-004');
  assert.deepEqual(s.router.declareFiles('bartek', 'gil-004', ['docs/']), { ok: true, held: false, overlap: [] });
});

test('turns of a held ticket are dropped', async () => {
  const s = setup(() => ({}));
  twoApproved(s);
  s.router.declareFiles('bartek', 'gil-002', ['src/']);
  await s.router.idle();
  const before = s.calls.length;
  // Posting into a held ticket is allowed; only the turn is dropped.
  s.router.send('gil-002', '@bartek hello');
  await s.router.idle();
  assert.equal(s.calls.length, before);
  assert.ok(s.log.list('gil-002').some((m) => m.text === 'Dropped a turn for Bartek: GIL-002 is held until GIL-001 has its draft PR.'));
  assert.equal(s.log.list('gil-002').filter((m) => m.card === 'cap').length, 0);
});

test('parallel releases and wakes the developer persona', async () => {
  const s = setup(() => ({}));
  twoApproved(s);
  s.router.declareFiles('bartek', 'gil-002', ['src/']);
  await s.router.idle();
  const before = s.calls.length;
  const card = s.log.list('gil-002').find((m) => m.card === 'overlap')!;
  const t = s.router.resolveOverlap('gil-002', 'parallel');
  assert.equal(t.status, 'open');
  assert.equal(t.heldBy, undefined);
  const line = s.log.list('gil-002').find((m) => m.replyTo === card.id)!;
  assert.equal(line.kind, 'status');
  await s.router.idle();
  assert.equal(s.calls.length, before + 1);
  assert.equal(who(s.calls[before]), 'bartek');
  assert.ok(s.calls[before].input.includes('[GIL-002 · team note] The developer let GIL-002 run in parallel with GIL-001. Continue.'));
  // The card is answered now.
  assert.throws(() => s.router.resolveOverlap('gil-002', 'parallel'), Conflict);
});

test('hold only answers the overlap card', async () => {
  const s = setup(() => ({}));
  twoApproved(s);
  s.router.declareFiles('bartek', 'gil-002', ['src/']);
  await s.router.idle();
  const before = s.calls.length;
  const t = s.router.resolveOverlap('gil-002', 'hold');
  assert.equal(t.status, 'held');
  await s.router.idle();
  assert.equal(s.calls.length, before);
  assert.throws(() => s.router.resolveOverlap('gil-002', 'hold'), Conflict);
  assert.throws(() => s.router.resolveOverlap('gil-001', 'parallel'), Conflict);
});

test('held ticket is released when its blocker stops or opens a PR', async () => {
  const s = setup(() => ({}));
  twoApproved(s);
  s.router.declareFiles('bartek', 'gil-002', ['src/']);
  await s.router.idle();
  const before = s.calls.length;
  const card = s.log.list('gil-002').find((m) => m.card === 'overlap')!;
  s.router.stopTicket('gil-001');
  const t = s.tickets.get('gil-002')!;
  assert.equal(t.status, 'open');
  assert.equal(t.heldBy, undefined);
  // The card was still open: it gets the system line.
  assert.ok(s.log.list('gil-002').some((m) => m.replyTo === card.id && m.text === 'Released: GIL-001 no longer blocks.'));
  await s.router.idle();
  assert.equal(s.calls.length, before + 1);
  assert.equal(who(s.calls[before]), 'bartek');
  assert.ok(s.calls[before].input.includes('[GIL-002 · team note] GIL-001 is done or stopped; GIL-002 is released. Continue.'));
});

test('a blocker that hits its turn cap releases the held ticket', async () => {
  const s = setup(() => ({}), { turnCap: 1 });
  twoApproved(s);
  s.router.declareFiles('bartek', 'gil-002', ['src/']);
  s.tickets.countTurn('gil-001');
  s.router.send('gil-001', '@bartek go');
  await s.router.idle();
  assert.equal(s.tickets.get('gil-001')!.status, 'stopped');
  assert.equal(s.tickets.get('gil-002')!.status, 'open');
  assert.ok(s.log.list('gil-002').some((m) => m.text === 'Released: GIL-001 no longer blocks.'));
  assert.ok(s.calls.some((c) => who(c) === 'bartek' && c.input.includes('[GIL-002 · team note] GIL-001 is done or stopped; GIL-002 is released. Continue.')));
});

test('declare_files is refused on a stopped ticket or one with a PR', () => {
  const s = setup(() => ({}));
  twoApproved(s);
  s.router.stopTicket('gil-002');
  assert.deepEqual(s.router.declareFiles('bartek', 'gil-002', ['src/']), { ok: false, status: 403, error: 'GIL-002 is not active' });
  assert.equal(s.tickets.get('gil-002')!.status, 'stopped');
  s.router.openTicket('piotr', 'Third');
  s.tickets.addMember('gil-003', 'bartek');
  s.tickets.approveGate('gil-003');
  s.tickets.setPr('gil-003', 'https://example.test/pr/1');
  assert.deepEqual(s.router.declareFiles('bartek', 'gil-003', ['src/']), { ok: false, status: 403, error: 'GIL-003 is not active' });
});

test('stopping a held ticket closes its overlap card and clears the blocker', async () => {
  const s = setup(() => ({}));
  twoApproved(s);
  s.router.declareFiles('bartek', 'gil-002', ['src/']);
  const card = s.log.list('gil-002').find((m) => m.card === 'overlap')!;
  const t = s.router.stopTicket('gil-002');
  assert.equal(t.status, 'stopped');
  assert.equal(s.tickets.get('gil-002')!.heldBy, undefined);
  assert.ok(s.log.list('gil-002').some((m) => m.replyTo === card.id && m.text === 'Ticket stopped; overlap no longer pending.'));
  s.router.continueTicket('gil-002');
  assert.equal(s.tickets.get('gil-002')!.status, 'open');
  assert.equal(s.tickets.get('gil-002')!.heldBy, undefined);
  assert.throws(() => s.router.resolveOverlap('gil-002', 'parallel'), Conflict);
  await s.router.idle();
});

// A git fake whose openDraftPr records its input and answers through `impl`.
function prGit(root: string, impl: (o: Parameters<TicketGit['openDraftPr']>[0]) => Promise<string>) {
  const calls: Parameters<TicketGit['openDraftPr']>[0][] = [];
  const git: TicketGit = {
    create: (id) => {
      const worktree = path.join(root, 'worktrees', id);
      fs.mkdirSync(worktree, { recursive: true });
      return { worktree, branch: `team/${id}`, base: 'develop' };
    },
    openDraftPr: (o) => { calls.push(o); return impl(o); },
    knownKeys: () => [],
  };
  return { git, calls };
}

function prSetup(impl: (o: Parameters<TicketGit['openDraftPr']>[0]) => Promise<string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'router-pr-'));
  const g = prGit(root, impl);
  const s = setup(() => ({}), { git: g.git });
  return { ...s, calls: s.calls, prCalls: g.calls };
}

test('PM opens a draft PR after the gate', async () => {
  const s = prSetup(async () => 'https://github.com/o/r/pull/7');
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.approveGate(CH);
  s.tickets.setSpec(CH, 'Docs/Specs/GIL-001.md');
  const r = await s.router.openDraftPr('piotr', CH, 'Adds gift wrapping.');
  assert.deepEqual(r, { ok: true, url: 'https://github.com/o/r/pull/7' });
  assert.equal(s.prCalls.length, 1);
  assert.equal(s.prCalls[0].title, 'GIL-001 Gift wrapping');
  assert.equal(s.prCalls[0].body, 'Adds gift wrapping.\n\nSpec: Docs/Specs/GIL-001.md');
  assert.equal(s.prCalls[0].branch, 'team/gil-001');
  assert.equal(s.prCalls[0].base, 'develop');
  assert.equal(s.tickets.get(CH)!.pr, 'https://github.com/o/r/pull/7');
  assert.ok(s.log.list(CH).some((m) => m.kind === 'status' && m.text === 'Draft PR opened: https://github.com/o/r/pull/7'));
});

test('the Spec line is left out when the ticket has no spec', async () => {
  const s = prSetup(async () => 'https://x/pull/1');
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.approveGate(CH);
  await s.router.openDraftPr('piotr', CH, 'Body.');
  assert.equal(s.prCalls[0].body, 'Body.');
});

test('only the PM of an approved ticket may open the PR', async () => {
  const s = prSetup(async () => 'https://x/pull/1');
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'bartek');
  const before = await s.router.openDraftPr('piotr', CH, 'Body.');
  assert.deepEqual(before, { ok: false, status: 403, error: 'the spec gate of GIL-001 is not approved yet' });
  s.tickets.approveGate(CH);
  for (const who of ['bartek', 'ola', 'nobody']) {
    const r = await s.router.openDraftPr(who, CH, 'Body.');
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.status, 403);
  }
  const unknown = await s.router.openDraftPr('piotr', 'gil-999', 'Body.');
  assert.equal(!unknown.ok && unknown.status, 400);
  assert.equal(s.prCalls.length, 0);
});

test('a second draft PR is a conflict', async () => {
  const s = prSetup(async () => 'https://x/pull/1');
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.approveGate(CH);
  assert.equal((await s.router.openDraftPr('piotr', CH, 'Body.')).ok, true);
  const again = await s.router.openDraftPr('piotr', CH, 'Body.');
  assert.equal(!again.ok && again.status, 409);
  assert.equal(s.prCalls.length, 1);
});

test('a ticket without a worktree is a conflict', async () => {
  const s = prSetup(async () => 'https://x/pull/1');
  // A ticket from before worktrees existed has no worktree.
  const old = s.tickets.open({ key: 'GIL-009', title: 'Old', openedBy: 'piotr', turnCap: 60 });
  s.tickets.approveGate(old.id);
  const r = await s.router.openDraftPr('piotr', old.id, 'Body.');
  assert.equal(!r.ok && r.status, 409);
  assert.equal(s.prCalls.length, 0);
});

test('draft PR body must be 1 to 2000 characters', async () => {
  const s = prSetup(async () => 'https://x/pull/1');
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.approveGate(CH);
  for (const body of ['', 'a'.repeat(2001), 5, undefined, null]) {
    const r = await s.router.openDraftPr('piotr', CH, body);
    assert.equal(!r.ok && r.status, 400);
  }
  assert.equal(s.prCalls.length, 0);
  assert.equal((await s.router.openDraftPr('piotr', CH, 'a'.repeat(2000))).ok, true);
});

test('failed draft PR records nothing', async () => {
  const s = prSetup(() => Promise.reject(new GitError('uncommitted changes in /w; commit them first')));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.approveGate(CH);
  const r = await s.router.openDraftPr('piotr', CH, 'Body.');
  assert.deepEqual(r, { ok: false, status: 409, error: 'uncommitted changes in /w; commit them first' });
  assert.equal(s.tickets.get(CH)!.pr, undefined);
  assert.ok(s.log.list(CH).some((m) => m.text === 'Draft PR failed: uncommitted changes in /w; commit them first'));
  // Not recorded, so the PM may try again.
  const again = await s.router.openDraftPr('piotr', CH, 'Body.');
  assert.equal(!again.ok && again.status, 409);
  assert.equal(s.prCalls.length, 2);
});

test('a non-git error from the draft PR propagates', async () => {
  const s = prSetup(() => Promise.reject(new Error('boom')));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.approveGate(CH);
  await assert.rejects(() => s.router.openDraftPr('piotr', CH, 'Body.'), /boom/);
  assert.equal(s.tickets.get(CH)!.pr, undefined);
  assert.ok(!s.log.list(CH).some((m) => m.text.startsWith('Draft PR failed:') || m.text.startsWith('Draft PR opened:')));
  // The in-flight guard is cleared.
  await assert.rejects(() => s.router.openDraftPr('piotr', CH, 'Body.'), /boom/);
});

test('a second concurrent draft PR call is refused while the first is pushing', async () => {
  let release!: (url: string) => void;
  const s = prSetup(() => new Promise<string>((r) => { release = r; }));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.approveGate(CH);
  const first = s.router.openDraftPr('piotr', CH, 'Body.');
  const second = await s.router.openDraftPr('piotr', CH, 'Body.');
  assert.deepEqual(second, { ok: false, status: 409, error: 'GIL-001 draft PR already in progress' });
  release('https://x/pull/1');
  assert.equal((await first).ok, true);
  assert.equal(s.prCalls.length, 1);
});

test('held ticket is released when its blocker opens a PR', async () => {
  const s = prSetup(async () => 'https://x/pull/1');
  twoApproved(s);
  s.router.declareFiles('bartek', 'gil-002', ['src/']);
  await s.router.idle();
  assert.equal(s.tickets.get('gil-002')!.status, 'held');
  const before = s.calls.length;
  const r = await s.router.openDraftPr('piotr', 'gil-001', 'Body.');
  assert.equal(r.ok, true);
  assert.equal(s.tickets.get('gil-002')!.status, 'open');
  await s.router.idle();
  assert.equal(s.calls.length, before + 1);
  assert.equal(who(s.calls[before]), 'bartek');
  assert.ok(s.calls[before].input.includes('GIL-001 is done or stopped; GIL-002 is released. Continue.'));
});

test("approved tools reach the next turn's args", async () => {
  const { router, approvals, calls } = setup(() => ({}));
  const a = approvals.request({ persona: 'bartek', channel: 'dm-bartek', tool: 'Bash(npm test:*)', why: 'run tests' });
  approvals.decide(a.id, 'approved');
  router.send('dm-bartek', 'hi');
  await router.idle();
  const args = calls[0].args;
  assert.ok(args.slice(args.indexOf('--allowedTools') + 1).includes('Bash(npm test:*)'));
  assert.ok(args[args.indexOf('--tools') + 1].split(',').includes('Bash'));
});

test('a grant in one channel does not reach another', async () => {
  const { router, approvals, calls } = setup(() => ({}));
  approvals.decide(approvals.request({ persona: 'bartek', channel: 'dm-bartek', tool: 'Bash(zzz:*)', why: 'w' }).id, 'approved');
  router.send('dm-kasia', 'hi');
  await router.idle();
  assert.ok(!calls[0].args.includes('Bash(zzz:*)'));
});

test('deciding enqueues a note to the persona in that channel', async () => {
  const { router, approvals, calls } = setup(() => ({}));
  const a = approvals.request({ persona: 'bartek', channel: 'dm-bartek', tool: 'Bash(npm test:*)', why: 'w' });
  router.noteApproval(approvals.decide(a.id, 'approved'));
  const b = approvals.request({ persona: 'bartek', channel: 'dm-bartek', tool: 'WebFetch', why: 'w' });
  router.noteApproval(approvals.decide(b.id, 'denied'));
  await router.idle();
  assert.equal(calls[0].input, '[team note] The developer approved Bash(npm test:*) for this channel. Retry what needed it.');
  assert.equal(calls[1].input, '[team note] The developer denied WebFetch. Continue without it or ask why.');
});

test('a note for a ticket channel carries the ticket key; an unknown persona is skipped', async () => {
  const { router, approvals, calls } = setup(() => ({}));
  const t = router.openTicket('piotr', 'A ticket');
  const a = approvals.request({ persona: 'piotr', channel: t.id, tool: 'Read', why: 'w' });
  router.noteApproval(approvals.decide(a.id, 'approved'));
  const ghost = approvals.request({ persona: 'ghost', channel: 'dm-ghost', tool: 'Read', why: 'w' });
  router.noteApproval(approvals.decide(ghost.id, 'denied'));
  await router.idle();
  const note = calls.find((c) => c.input.includes('approved Read'));
  assert.ok(note);
  assert.ok(note.input.startsWith(`[${t.key} · team note] The developer approved Read`));
  assert.ok(!calls.some((c) => c.input.includes('ghost')));
});

const hania = { ...personas[0]!, id: 'hania', name: 'Hania', role: 'HR', file: 'hania.md' };
const hela = { ...hania, id: 'hela', name: 'Hela', file: 'hela.md' };
const hr = [...personas, hania, hela];
const traits = { plan: 'none', selfReview: 'checklist', tests: 'edge-cases', asksWhen: 'blocked', turnsPerTask: 30, maxActiveTickets: 5 };
const draft = (id: string, name: string, uses: string[]) => ({
  id, name, role: 'QA', model: 'sonnet', effort: 'medium', team: 'qa', tools: ['Read', 'Grep'], uses, traits,
  compactFocus: { keep: ['critical paths'], drop: ['raw tool output'] },
  character: 'Thinks in failure modes.', duties: 'Reviews tests. Handoff contract: to PM, the verdict.',
});
const cand = (d: ReturnType<typeof draft>) => ({ draft: d, pitch: 'differs', reasons: Object.fromEntries(d.uses.map((u) => [u, 'needed'])) });
const group = (a = 'qa-two', b = 'qa-three') => ({
  candidates: [cand(draft(a, 'Zosia', ['x-skill'])), cand(draft(b, 'Basia', ['y-skill']))],
});

test('only HR can make candidates, in its own channel', () => {
  const { router, log, events } = setup(() => ({}), { personas: hr });
  const nope = (who: string, channel: string) => {
    const r = router.makeCandidates(who, channel, group());
    assert.equal(r.ok, false);
    return r.ok ? 0 : r.status;
  };
  assert.equal(nope('bartek', 'dm-bartek'), 403);
  assert.equal(nope('hania', 'dm-bartek'), 403);
  assert.equal(nope('hania', 'dm-hela'), 403);
  assert.equal(events.some((e) => e.type === 'offer'), false);

  router.send('dm-hania', 'x'.repeat(400));
  router.send('dm-hania', 'need a second QA');
  const r = router.makeCandidates('hania', 'dm-hania', group());
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.group.request, 'need a second QA');
  assert.equal(r.group.status, 'pending');
  assert.equal(r.group.candidates.length, 2);
  const posted = log.list('dm-hania').at(-1)!;
  assert.deepEqual([posted.kind, posted.author, posted.text, posted.offerGroup], ['offer', 'hania', '2 candidates for QA', r.group.id]);
  assert.deepEqual(events.filter((e) => e.type === 'offer').map((e) => (e as { group: { id: string } }).group.id), [r.group.id]);
  // The card's group is known to the UI before the card itself arrives.
  const offerAt = events.findIndex((e) => e.type === 'offer');
  const cardAt = events.findIndex((e) => e.type === 'message' && (e as { message: Message }).message.kind === 'offer');
  assert.ok(offerAt >= 0 && cardAt > offerAt, `offer at ${offerAt}, card at ${cardAt}`);
});

test('the request is the newest developer message cut to 300 chars, empty when none', () => {
  const { router } = setup(() => ({}), { personas: hr });
  const first = router.makeCandidates('hania', 'dm-hania', group());
  assert.equal(first.ok && first.group.request, '');
  router.send('dm-hania', 'y'.repeat(400));
  const second = router.makeCandidates('hania', 'dm-hania', group('qa-four', 'qa-five'));
  assert.equal(second.ok && second.group.request, 'y'.repeat(300));
});

test('a new group supersedes the previous one', () => {
  const { router, offers, events } = setup(() => ({}), { personas: hr });
  const a = router.makeCandidates('hania', 'dm-hania', group());
  assert.ok(a.ok);
  if (!a.ok) return;
  // The same draft ids are fine: the first group is superseded.
  const b = router.makeCandidates('hania', 'dm-hania', group());
  assert.ok(b.ok);
  if (!b.ok) return;
  assert.equal(offers.get(a.group.id)!.status, 'superseded');
  assert.equal(offers.get(b.group.id)!.status, 'pending');
  const offerEvents = events.filter((e) => e.type === 'offer').map((e) => (e as { group: { id: string; status: string } }).group);
  assert.deepEqual(offerEvents.map((g) => [g.id, g.status]), [
    [a.group.id, 'pending'], [b.group.id, 'pending'], [a.group.id, 'superseded'],
  ]);
  // Both of b's offer events (its own and a's superseded) come before b's card.
  const bCard = events.findIndex((e) => e.type === 'message' && (e as { message: Message }).message.offerGroup === b.group.id);
  const lastOffer = events.map((e) => e.type).lastIndexOf('offer');
  assert.ok(lastOffer < bCard, `last offer at ${lastOffer}, card at ${bCard}`);
  // Another HR's pending draft ids are taken.
  const other = router.makeCandidates('hela', 'dm-hela', group());
  assert.equal(other.ok, false);
  assert.match(other.ok ? '' : other.error, /already taken/);
});

test('invalid candidates post nothing', () => {
  const { router, log, offers, events } = setup(() => ({}), { personas: hr });
  const r = router.makeCandidates('hania', 'dm-hania', { candidates: [cand(draft('kasia', 'Zosia', ['x-skill']))] });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.status, 400);
  assert.match(r.error, /needs 2-3 candidates; /);
  assert.match(r.error, /id "kasia" is already taken/);
  assert.deepEqual(log.list('dm-hania'), []);
  assert.deepEqual(offers.pending(), []);
  assert.deepEqual(events, []);
});

const personaFiles = (root: string) => fs.readdirSync(path.join(root, 'personas')).filter((f) => f !== 'teams.yml');

function pendingGroup(s: ReturnType<typeof setup>) {
  const r = s.router.makeCandidates('hania', 'dm-hania', group());
  assert.ok(r.ok);
  return r.ok ? r.group : (undefined as never);
}

test('hiring one candidate declines the rest and the hire can be messaged', async () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const g = pendingGroup(s);
  const persona = s.router.hireCandidate(g.id, 'qa-two');
  assert.equal(persona.id, 'qa-two');
  assert.equal(persona.file, 'qa-two.md');
  assert.equal(persona.team, 'qa');
  assert.deepEqual(personaFiles(s.root), ['qa-two.md']);
  const live = (s.router as unknown as { deps: { personas: { id: string }[] } }).deps.personas;
  assert.ok(live.some((p) => p.id === 'qa-two'));
  assert.deepEqual([s.offers.get(g.id)!.status, s.offers.get(g.id)!.hired], ['hired', 'qa-two']);
  const ev = s.events.filter((e) => e.type === 'persona');
  assert.equal(ev.length, 1);
  const view = (ev[0] as unknown as { persona: unknown }).persona as Record<string, unknown>;
  assert.equal(view.channel, 'dm-qa-two');
  assert.equal('file' in view, false);
  assert.equal(s.events.filter((e) => e.type === 'offer').at(-1) && (s.events.filter((e) => e.type === 'offer').at(-1) as { group: { status: string } }).group.status, 'hired');
  assert.equal(
    s.log.list('dm-hania').at(-1)!.text,
    'Hired Zosia (QA). personas/qa-two.md is written; commit it to keep Zosia. Not hired: Basia.',
  );
  // HR hears about the hire with its next turn, as it hears about a rejection.
  assert.deepEqual(new NoteStore(s.p.notesFile).take('hania::dm-hania'), ['[team note] The developer hired Zosia (id qa-two, QA); Zosia is on the team now. Not hired: Basia.']);
  s.router.send('dm-qa-two', 'hi');
  await s.router.idle();
  const args = s.calls[0]!.args;
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
});

test('hire refuses an existing file', () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const g = pendingGroup(s);
  const file = path.join(s.root, 'personas', 'qa-two.md');
  fs.writeFileSync(file, 'mine');
  assert.throws(() => s.router.hireCandidate(g.id, 'qa-two'), (e) => e instanceof Conflict && /already exists/.test(e.message));
  assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
  assert.equal(s.offers.get(g.id)!.status, 'pending');
});

test('hiring a superseded or decided group, or a stranger, is a conflict', () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const a = pendingGroup(s);
  assert.throws(() => s.router.hireCandidate(a.id, 'nobody'), Conflict);
  const b = pendingGroup(s);
  assert.throws(() => s.router.hireCandidate(a.id, 'qa-two'), Conflict);
  s.router.hireCandidate(b.id, 'qa-three');
  assert.throws(() => s.router.hireCandidate(b.id, 'qa-two'), Conflict);
  assert.throws(() => s.router.discardGroup(b.id), Conflict);
  assert.deepEqual(personaFiles(s.root), ['qa-three.md']);
});

test('hire re-validates the whole group: a taken id is a conflict', () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const g = pendingGroup(s);
  (s.router as unknown as { deps: { personas: unknown[] } }).deps.personas.push({ ...hania, id: 'qa-three', file: 'qa-three.md' });
  assert.throws(() => s.router.hireCandidate(g.id, 'qa-two'), (e) => e instanceof Conflict && /offer is no longer valid: /.test(e.message));
  assert.deepEqual(personaFiles(s.root), []);
  assert.equal(s.offers.get(g.id)!.status, 'pending');
});

test('a failed write leaves the group pending, writes no file and announces nothing', () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const g = pendingGroup(s);
  const before = s.events.length;
  let statusAtWrite = '';
  const real = fs.writeFileSync;
  const stub = mock.method(fs, 'writeFileSync', (file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (String(file).endsWith('qa-two.md')) {
      statusAtWrite = s.offers.get(g.id)!.status;
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    return (real as (...a: unknown[]) => void)(file, ...rest);
  });
  try {
    assert.throws(() => s.router.hireCandidate(g.id, 'qa-two'), /disk full/);
  } finally {
    stub.mock.restore();
  }
  assert.equal(statusAtWrite, 'hired');
  assert.equal(s.offers.get(g.id)!.status, 'pending');
  assert.equal(s.offers.get(g.id)!.hired, undefined);
  assert.deepEqual(personaFiles(s.root), []);
  assert.deepEqual(s.events.slice(before), []);
  // The group can still be hired afterwards.
  assert.equal(s.router.hireCandidate(g.id, 'qa-two').id, 'qa-two');
});

test('hire messages name the persona file relative to the repo, or absolute outside it', () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const deps = (s.router as unknown as { deps: { personasDir: string } }).deps;
  deps.personasDir = path.join(s.root, 'team', 'people');
  fs.mkdirSync(deps.personasDir, { recursive: true });
  fs.writeFileSync(path.join(deps.personasDir, 'teams.yml'), 'teams:\n  - id: qa\n    name: Quality\n');
  s.router.hireCandidate(pendingGroup(s).id, 'qa-two');
  assert.match(s.log.list('dm-hania').at(-1)!.text, /^Hired Zosia \(QA\)\. team\/people\/qa-two\.md is written;/);

  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'personas-out-'));
  deps.personasDir = outside;
  fs.writeFileSync(path.join(outside, 'teams.yml'), 'teams:\n  - id: qa\n    name: Quality\n');
  const r = s.router.makeCandidates('hania', 'dm-hania', group('qa-four', 'qa-five'));
  assert.ok(r.ok);
  if (!r.ok) return;
  fs.writeFileSync(path.join(outside, 'qa-four.md'), 'mine');
  const abs = (id: string) => path.join(outside, `${id}.md`);
  assert.throws(() => s.router.hireCandidate(r.group.id, 'qa-four'), (e) => e instanceof Conflict && e.message === `${abs('qa-four')} already exists`);
  s.router.hireCandidate(r.group.id, 'qa-five');
  assert.ok(s.log.list('dm-hania').at(-1)!.text.startsWith(`Hired Basia (QA). ${abs('qa-five')} is written;`));
});

test('discard closes the group', () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const g = pendingGroup(s);
  const r = s.router.discardGroup(g.id);
  assert.equal(r.status, 'discarded');
  assert.equal(s.offers.get(g.id)!.status, 'discarded');
  assert.equal(s.log.list('dm-hania').at(-1)!.text, 'Candidates for QA discarded.');
  assert.equal((s.events.filter((e) => e.type === 'offer').at(-1) as { group: { status: string } }).group.status, 'discarded');
  assert.throws(() => s.router.discardGroup(g.id), Conflict);
  assert.deepEqual(personaFiles(s.root), []);
});

// ---- feedback sessions (slice 4b) ----

const fbProposal = { agreement: { rule: 'Run the build before a handoff', why: 'a broken build reached QA' }, situation: 'FB ticket', behaviour: 'skipped the build', impact: 'QA lost a day' };

function feedbackSetup(opts: { personas?: typeof personas } = {}) {
  const s = setup(() => ({}), opts);
  const session = s.router.startFeedback('bartek', 'He skipped the review.');
  return { ...s, session };
}

test('starting a session posts the feedback and wakes HR', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  assert.deepEqual([s.session.id, s.session.key, s.session.persona, s.session.hr, s.session.status], ['fb-001', 'FB-001', 'bartek', 'hania', 'open']);
  const first = s.log.list('fb-001')[0]!;
  assert.deepEqual([first.author, first.kind, first.text, first.to], ['you', 'text', 'He skipped the review.', 'hania']);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0]!.input, '[FB-001 · feedback] Feedback about Bartek from the developer: He skipped the review.');
  assert.ok(s.events.some((e) => e.type === 'feedback' && e.session.id === 'fb-001'));
  assert.equal(s.feedback.get('fb-001')!.turnsUsed, 1);
});

test('one open session per persona', () => {
  const s = feedbackSetup();
  assert.throws(() => s.router.startFeedback('bartek', 'again'), Conflict);
  assert.equal(s.log.list('fb-001').length, 1);
  assert.equal(s.router.startFeedback('kasia', 'other').id, 'fb-002');
});

test('no HR persona, no session', () => {
  const s = setup(() => ({}), { personas: personas.filter((p) => p.role !== 'HR') });
  assert.throws(() => s.router.startFeedback('bartek', 'x'), (e) => e instanceof Conflict && e.message === 'hire an HR persona first');
  assert.deepEqual(s.feedback.list(), []);
  const t = setup(() => ({}));
  assert.throws(() => t.router.startFeedback('hania', 'x'), Conflict);
  assert.throws(() => t.router.startFeedback('nobody', 'x'), /nobody/);
});

test('developer messages go to HR unless @subject', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const a = s.router.send('fb-001', 'More context: it happened twice.');
  const b = s.router.send('fb-001', '@bartek what happened?');
  await s.router.idle();
  assert.deepEqual([a.to, b.to, b.text], ['hania', 'bartek', 'what happened?']);
  const inputs = s.calls.map((c) => c.input);
  assert.ok(inputs.some((i) => i.startsWith(`[FB-001 · id ${a.id} · from the developer]\nMore context`)));
  assert.ok(inputs.some((i) => i.startsWith(`[FB-001 · id ${b.id} · from the developer]\nwhat happened?`)));
  s.router.closeFeedback('hania', 'fb-001', 'nothing to change');
  assert.throws(() => s.router.send('fb-001', 'late'), Conflict);
});

test('HR and the subject talk through post_message; others are refused', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const before = s.calls.length;
  const q = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'bartek', text: 'Which ticket was it?', blocking: true });
  assert.ok(q.ok);
  if (!q.ok) return;
  await s.router.idle();
  assert.equal(s.calls.length, before + 1);
  assert.ok(s.calls.at(-1)!.input.startsWith(`[FB-001 · id ${q.message.id} · from Hania (HR) · question]`));
  const a = s.router.postTeam('bartek', 'fb-001', { type: 'answer', replyTo: q.message.id, text: 'GIL-004.' });
  assert.ok(a.ok);
  await s.router.idle();
  assert.equal(s.calls.length, before + 2);
  const r = s.router.postTeam('kasia', 'fb-001', { type: 'status', text: 'hi' });
  assert.deepEqual(r.ok ? null : r.status, 403);
  const bad = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'kasia', text: 'x', blocking: false });
  assert.deepEqual(bad.ok ? null : bad.status, 400);
  assert.equal(s.log.list('fb-001').filter((m) => m.author === 'kasia').length, 0);
  // A question to the developer is mirrored to HR's own channel.
  const ask = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'you', text: 'Which day?', blocking: true });
  assert.ok(ask.ok);
  assert.ok(s.log.list('dm-hania').some((m) => m.kind === 'status' && m.text.startsWith('Hania asks you in FB-001: Which day?')));
});

test('a developer reply to an open question goes to the asker', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const ask = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'you', text: 'Which day?', blocking: true });
  assert.ok(ask.ok);
  if (!ask.ok) return;
  const reply = s.router.send('fb-001', 'Monday', ask.message.id);
  assert.equal(reply.to, 'hania');
  await s.router.idle();
  assert.ok(s.calls.at(-1)!.input.includes('the developer answered your question "Which day?"'));
});

test('the persona answers at most two rounds', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  for (let i = 1; i <= 2; i++) {
    const q = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'bartek', text: `Q${i}`, blocking: true });
    assert.ok(q.ok);
    if (!q.ok) return;
    assert.ok(s.router.postTeam('bartek', 'fb-001', { type: 'answer', replyTo: q.message.id, text: `A${i}` }).ok);
  }
  await s.router.idle();
  const runs = s.calls.length;
  const stored = s.log.list('fb-001').length;
  const third = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'bartek', text: 'Q3', blocking: true });
  assert.deepEqual(third, { ok: false, status: 403, error: 'two rounds are done; propose the change with propose_change or close with close_feedback' });
  await s.router.idle();
  assert.equal(s.calls.length, runs);
  assert.equal(s.log.list('fb-001').length, stored);
  // HR can still talk to the developer.
  assert.ok(s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'you', text: 'Anything else?', blocking: false }).ok);
});

test('HR proposes a change card', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const r = s.router.proposeChange('hania', 'fb-001', fbProposal);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(s.feedback.pendingProposal(s.feedback.get('fb-001')!)?.id, r.proposal.id);
  assert.equal(s.feedback.get('fb-001')!.status, 'proposed');
  const card = s.log.list('fb-001').at(-1)!;
  assert.deepEqual([card.author, card.kind, card.text, card.proposalId], ['hania', 'feedback', 'Change proposal for Bartek', r.proposal.id]);
  const ev = s.events.findLast((e) => e.type === 'feedback') as { session: { status: string }; proposal?: { id: string } };
  assert.deepEqual([ev.session.status, ev.proposal?.id], ['proposed', r.proposal.id]);
  // Only HR, and only its own session.
  const other = s.router.proposeChange('bartek', 'fb-001', fbProposal);
  assert.deepEqual(other.ok ? null : other.status, 403);
  assert.equal(s.router.proposeChange('hania', 'dm-hania', fbProposal).ok, false);
  // A second card supersedes the first.
  const again = s.router.proposeChange('hania', 'fb-001', fbProposal);
  assert.ok(again.ok);
  assert.equal(s.feedback.getProposal(r.proposal.id)!.status, 'superseded');
});

test('an invalid proposal posts nothing', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const stored = s.log.list('fb-001').length;
  const r = s.router.proposeChange('hania', 'fb-001', { situation: 's', behaviour: 'b', impact: 'i' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.ok ? null : r.status, 400);
  assert.equal(s.log.list('fb-001').length, stored);
  assert.equal(s.feedback.pendingProposal(s.feedback.get('fb-001')!), undefined);
  assert.equal(s.feedback.get('fb-001')!.status, 'open');
});

test('HR closes without a change', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  assert.equal(s.router.closeFeedback('bartek', 'fb-001', 'nope').ok, false);
  assert.equal(s.router.closeFeedback('hania', 'fb-001', 'two\nlines').ok, false);
  assert.equal(s.router.closeFeedback('hania', 'fb-001', '').ok, false);
  const r = s.router.closeFeedback('hania', 'fb-001', 'it maps to no knob');
  assert.ok(r.ok);
  assert.equal(s.feedback.get('fb-001')!.status, 'closed');
  const last = s.log.list('fb-001').at(-1)!;
  assert.deepEqual([last.author, last.kind, last.text], ['system', 'status', 'No change: it maps to no knob']);
  assert.equal((s.events.findLast((e) => e.type === 'feedback') as { session: { status: string } }).session.status, 'closed');
  assert.deepEqual(s.router.closeFeedback('hania', 'fb-001', 'again').ok, false);
  assert.equal(s.router.postTeam('bartek', 'fb-001', { type: 'status', text: 'late' }).ok, false);
});

test('HR cannot close a session whose change card is pending', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const p = s.router.proposeChange('hania', 'fb-001', fbProposal);
  assert.ok(p.ok);
  if (!p.ok) return;
  const r = s.router.closeFeedback('hania', 'fb-001', 'changed my mind');
  assert.deepEqual(r.ok ? null : r.status, 403);
  assert.equal(s.feedback.get('fb-001')!.status, 'proposed');
  assert.equal(s.feedback.getProposal(p.proposal.id)!.status, 'pending');
});

test('the two-round limit binds HR questions sent before any answer', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const runs = s.calls.length;
  const ask = (n: number) => s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'bartek', text: `Q${n}`, blocking: true });
  assert.ok(ask(1).ok);
  assert.ok(ask(2).ok);
  const stored = s.log.list('fb-001').length;
  const third = ask(3);
  assert.deepEqual(third, { ok: false, status: 403, error: 'two rounds are done; propose the change with propose_change or close with close_feedback' });
  assert.equal(s.log.list('fb-001').length, stored);
  await s.router.idle();
  assert.equal(s.calls.length - runs, 2);
});

test('feedback text is trimmed and must not be blank or over 1000 characters', () => {
  const s = setup(() => ({}));
  assert.throws(() => s.router.startFeedback('bartek', '   '), (e) => (e as Error).name === 'BadRequest');
  assert.throws(() => s.router.startFeedback('bartek', 'x'.repeat(1001)), (e) => (e as Error).name === 'BadRequest');
  assert.equal(s.router.startFeedback('bartek', '  padded  ').feedback, 'padded');
});

test('HR reads only the subject persona\'s channels, only while the session is open', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const ticket = s.router.openTicket('piotr', 'A ticket');
  const withBartek = s.router.openTicket('piotr', 'Another');
  s.tickets.addMember(withBartek.id, 'bartek');
  assert.equal(s.router.canRead('hania', 'dm-hania'), true);
  assert.equal(s.router.canRead('hania', 'dm-bartek'), true);
  assert.equal(s.router.canRead('hania', 'dm-kasia'), false);
  assert.equal(s.router.canRead('hania', withBartek.id), true);
  assert.equal(s.router.canRead('hania', ticket.id), false);
  assert.equal(s.router.canRead('hania', 'fb-001'), true);
  assert.equal(s.router.canRead('bartek', 'fb-001'), true);
  assert.equal(s.router.canRead('kasia', 'fb-001'), false);
  assert.equal(s.router.canRead('kasia', 'dm-bartek'), false);
  assert.equal(s.router.canRead('bartek', 'dm-hania'), false);
  s.router.closeFeedback('hania', 'fb-001', 'done');
  assert.equal(s.router.canRead('hania', 'dm-bartek'), false);
  assert.equal(s.router.canRead('hania', withBartek.id), false);
  assert.equal(s.router.canRead('hania', 'dm-hania'), true);
});

test('the session stops at 16 turns', async () => {
  const s = setup(() => ({}));
  const session = s.router.startFeedback('bartek', 'x');
  await s.router.idle();
  for (let i = s.feedback.get(session.id)!.turnsUsed; i < 16; i++) s.feedback.countTurn(session.id);
  const runs = s.calls.length;
  s.router.send(session.id, 'one more');
  s.router.send(session.id, '@bartek and you');
  await s.router.idle();
  assert.equal(s.calls.length, runs);
  assert.equal(s.feedback.get(session.id)!.status, 'closed');
  assert.equal(s.log.list(session.id).filter((m) => m.text === 'Feedback session closed: turn limit reached.').length, 1);
  assert.equal(s.log.list(session.id).find((m) => m.text === 'Feedback session closed: turn limit reached.')!.kind, 'system');
});

// ---- applying or dropping the change card (slice 4b) ----

/** A feedback session about Bartek whose persona files are temp copies, so applying never touches the real ones. */
function appliedSetup() {
  const s = setup(() => ({}));
  const dir = path.join(s.root, 'personas');
  const real = fileURLToPath(new URL('../personas', import.meta.url));
  for (const f of fs.readdirSync(real)) fs.copyFileSync(path.join(real, f), path.join(dir, f));
  (s.router as unknown as { deps: { personas: typeof personas } }).deps.personas = loadPersonas(dir);
  const session = s.router.startFeedback('bartek', 'He skipped the review.');
  const bartek = () => (s.router as unknown as { deps: { personas: typeof personas } }).deps.personas.find((p) => p.id === 'bartek')!;
  const file = path.join(dir, 'bartek.md');
  const propose = (body: Record<string, unknown>) => {
    const r = s.router.proposeChange('hania', session.id, { situation: 'FB ticket', behaviour: 'skipped the review', impact: 'QA lost a day', ...body });
    assert.ok(r.ok, r.ok ? '' : r.error);
    return r.ok ? r.proposal : (undefined as never);
  };
  return { ...s, session, bartek, file, propose };
}

test('apply writes knobs, sections and an accepted agreement, credited to the session', () => {
  const s = appliedSetup();
  const proposal = s.propose({
    edit: { traits: { asksWhen: 'blocked' } }, duties: 'Review your own diff before every handoff.',
    agreement: { rule: 'Run the build before a handoff', why: 'a broken build reached QA' },
  });
  s.events.length = 0;
  const originalDuties = loadPersonas(path.dirname(fileURLToPath(new URL('../personas/bartek.md', import.meta.url)))).find((p) => p.id === 'bartek')!.duties;
  const done = s.router.applyProposal(proposal.id);
  assert.equal(done.status, 'applied');
  assert.equal(s.feedback.get('fb-001')!.status, 'applied');

  const text = fs.readFileSync(s.file, 'utf8');
  assert.match(text, /asksWhen: blocked/);
  assert.match(text, /## Duties\s+Review your own diff before every handoff\./);
  assert.equal(s.bartek().traits.asksWhen, 'blocked');

  const log = s.changes.list('bartek');
  assert.deepEqual(log.map((c) => [c.field, c.from, c.to, c.by]).sort(), [
    ['duties', originalDuties, 'Review your own diff before every handoff.', 'feedback FB-001'],
    ['traits.asksWhen', 'any-ambiguity', 'blocked', 'feedback FB-001'],
  ]);

  const [agreement] = s.agreements.accepted('bartek');
  assert.deepEqual([agreement!.rule, agreement!.why, agreement!.withWhom, agreement!.channel], ['Run the build before a handoff', 'a broken build reached QA', 'you', 'fb-001']);
  assert.deepEqual(s.events.map((e) => e.type).filter((t) => t !== 'message'), ['agreement', 'persona', 'feedback']);
  const view = (s.events.find((e) => e.type === 'persona') as unknown as { persona: Record<string, unknown> }).persona;
  assert.deepEqual([view.id, view.channel, 'file' in view, (view.traits as { asksWhen: string }).asksWhen], ['bartek', 'dm-bartek', false, 'blocked']);
  const fb = s.events.findLast((e) => e.type === 'feedback') as { session: { status: string }; proposal?: { status: string } };
  assert.deepEqual([fb.session.status, fb.proposal?.status], ['applied', 'applied']);
  const last = s.log.list('fb-001').at(-1)!;
  assert.deepEqual([last.author, last.kind, last.text], ['system', 'status', 'Applied: traits.asksWhen, duties, agreement. personas/bartek.md changed; commit it.']);
});

test('apply uses the current persona values', async () => {
  const s = appliedSetup();
  const proposal = s.propose({ edit: { traits: { asksWhen: 'blocked', tests: 'gates' } } });
  // A profile edit after the card makes one knob a no-op.
  const { applyPersonaEdit } = await import('../src/personas-edit.ts');
  applyPersonaEdit(s.file, s.bartek(), { traits: { asksWhen: 'blocked' } }, 'you');
  s.router.applyProposal(proposal.id);
  assert.deepEqual(s.changes.list('bartek').map((c) => [c.field, c.from, c.to, c.by]), [['traits.tests', 'edge-cases', 'gates', 'feedback FB-001']]);
  assert.equal(s.log.list('fb-001').at(-1)!.text, 'Applied: traits.tests. personas/bartek.md changed; commit it.');
});

test('apply with nothing left to change still closes the card', async () => {
  const s = appliedSetup();
  const proposal = s.propose({ edit: { traits: { asksWhen: 'blocked' } } });
  const { applyPersonaEdit } = await import('../src/personas-edit.ts');
  applyPersonaEdit(s.file, s.bartek(), { traits: { asksWhen: 'blocked' } }, 'you');
  s.events.length = 0;
  s.router.applyProposal(proposal.id);
  assert.equal(s.feedback.getProposal(proposal.id)!.status, 'applied');
  assert.equal(s.log.list('fb-001').at(-1)!.text, 'Applied: nothing changed (the persona already matches).');
  assert.equal(s.events.some((e) => e.type === 'persona'), false);
});

test('drop closes the session without changes', () => {
  const s = appliedSetup();
  const before = fs.readFileSync(s.file, 'utf8');
  const proposal = s.propose({ edit: { traits: { asksWhen: 'blocked' } }, agreement: { rule: 'Run the build first', why: 'QA lost a day' } });
  s.events.length = 0;
  assert.equal(s.router.dropProposal(proposal.id).status, 'dropped');
  assert.equal(s.feedback.get('fb-001')!.status, 'dropped');
  assert.equal(fs.readFileSync(s.file, 'utf8'), before);
  assert.deepEqual(s.changes.list('bartek'), []);
  assert.deepEqual(s.agreements.pending(), []);
  assert.deepEqual(s.agreements.accepted('bartek'), []);
  const last = s.log.list('fb-001').at(-1)!;
  assert.deepEqual([last.author, last.kind, last.text], ['system', 'status', 'Change proposal dropped.']);
  const fb = s.events.findLast((e) => e.type === 'feedback') as { session: { status: string }; proposal?: { status: string } };
  assert.deepEqual([fb.session.status, fb.proposal?.status], ['dropped', 'dropped']);
  assert.throws(() => s.router.dropProposal(proposal.id), Conflict);
  assert.throws(() => s.router.applyProposal(proposal.id), Conflict);
});

test('a superseded proposal cannot be applied', () => {
  const s = appliedSetup();
  const first = s.propose({ edit: { traits: { asksWhen: 'blocked' } } });
  const second = s.propose({ edit: { traits: { tests: 'gates' } } });
  assert.throws(() => s.router.applyProposal(first.id), Conflict);
  assert.throws(() => s.router.dropProposal(first.id), Conflict);
  assert.throws(() => s.router.applyProposal('nope'), (e) => e instanceof Error && e.name === 'NotFound');
  assert.equal(s.bartek().traits.asksWhen, 'any-ambiguity');
  s.router.applyProposal(second.id);
  assert.throws(() => s.router.applyProposal(second.id), Conflict);
});

test('a failing step stops the apply, names the step and leaves the card pending', async () => {
  const s = appliedSetup();
  const proposal = s.propose({ duties: 'New duties.', agreement: { rule: 'Run the build first', why: 'QA lost a day' } });
  // Break the Duties heading so the sections step cannot find its place.
  fs.writeFileSync(s.file, fs.readFileSync(s.file, 'utf8').replace('## Duties', '## Work'));
  const { UnsupportedLayout } = await import('../src/personas-edit.ts');
  assert.throws(() => s.router.applyProposal(proposal.id), (e) => e instanceof UnsupportedLayout && /^apply failed at sections: /.test(e.message));
  assert.equal(s.feedback.getProposal(proposal.id)!.status, 'pending');
  assert.equal(s.feedback.get('fb-001')!.status, 'proposed');
  // Nothing after the failing step ran.
  assert.deepEqual(s.changes.list('bartek'), []);
  assert.deepEqual(s.agreements.accepted('bartek'), []);
  assert.equal(s.log.list('fb-001').some((m) => m.text.startsWith('Applied')), false);
});

test('an agreement-only card does not claim the file changed', () => {
  const s = appliedSetup();
  const before = fs.readFileSync(s.file, 'utf8');
  const proposal = s.propose({ agreement: { rule: 'Run the build first', why: 'QA lost a day' } });
  s.events.length = 0;
  s.router.applyProposal(proposal.id);
  assert.equal(s.log.list('fb-001').at(-1)!.text, 'Applied: agreement.');
  assert.equal(fs.readFileSync(s.file, 'utf8'), before);
  assert.equal(s.events.some((e) => e.type === 'persona'), false);
  assert.equal(s.agreements.accepted('bartek').length, 1);
});

test('a later step failing reports what was written, and a retry logs the knob only once', () => {
  const s = appliedSetup();
  const proposal = s.propose({ edit: { traits: { asksWhen: 'blocked' } }, duties: 'New duties.', agreement: { rule: 'Run the build first', why: 'QA lost a day' } });
  // The stored card is made invalid after validation, so the sections step fails the same way every time.
  const stored = JSON.parse(fs.readFileSync(s.p.feedbackFile, 'utf8')) as { proposals: { id: string; duties?: string }[] };
  stored.proposals.find((x) => x.id === proposal.id)!.duties = '# not a section';
  fs.writeFileSync(s.p.feedbackFile, JSON.stringify(stored));
  s.events.length = 0;
  const fails = (suffix: string) => assert.throws(() => s.router.applyProposal(proposal.id), (e) =>
    e instanceof Error && e.message.startsWith('apply failed at sections: ') && e.message.endsWith(suffix));
  fails('(already written: traits.asksWhen; commit personas/bartek.md)');
  assert.equal(s.events.filter((e) => e.type === 'persona').length, 1);
  // The retry writes nothing new (the knob already matches), so it has nothing to report.
  fails('must not contain a line starting with "#"');
  assert.equal(s.events.filter((e) => e.type === 'persona').length, 1);
  assert.deepEqual(s.changes.list('bartek').map((c) => c.field), ['traits.asksWhen']);
  assert.equal(s.feedback.getProposal(proposal.id)!.status, 'pending');
  assert.deepEqual(s.agreements.accepted('bartek'), []);
});

test('apply does not add a second accepted agreement when one for the session already exists', () => {
  const s = appliedSetup();
  const proposal = s.propose({ agreement: { rule: 'Run the build first', why: 'QA lost a day' } });
  const a = s.agreements.propose({ persona: 'bartek', rule: 'Run the build first', why: 'QA lost a day', withWhom: 'you', channel: 'fb-001' });
  s.agreements.decide(a.id, 'accepted');
  s.router.applyProposal(proposal.id);
  assert.equal(s.agreements.accepted('bartek').length, 1);
  assert.equal(s.log.list('fb-001').at(-1)!.text, 'Applied: agreement.');
});

test('a threaded third HR question to the subject still gets the two-round refusal', async () => {
  const s = feedbackSetup();
  await s.router.idle();
  const q1 = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'bartek', text: 'Q1', blocking: true });
  assert.ok(q1.ok);
  if (!q1.ok) return;
  assert.ok(s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'bartek', text: 'Q2', blocking: true, replyTo: q1.message.id }).ok);
  const stored = s.log.list('fb-001').length;
  const third = s.router.postTeam('hania', 'fb-001', { type: 'question', to: 'bartek', text: 'Q3', blocking: true, replyTo: q1.message.id });
  assert.deepEqual(third, { ok: false, status: 403, error: 'two rounds are done; propose the change with propose_change or close with close_feedback' });
  assert.equal(s.log.list('fb-001').length, stored);
});

test('a turn queued before apply or drop does not run', async () => {
  for (const decide of ['apply', 'drop'] as const) {
    const s = appliedSetup();
    await s.router.idle();
    const proposal = s.propose({ duties: 'Review your own diff before every handoff.' });
    s.router.send(s.session.id, '@bartek one more thing');
    const runs = s.calls.length;
    if (decide === 'apply') s.router.applyProposal(proposal.id); else s.router.dropProposal(proposal.id);
    await s.router.idle();
    assert.equal(s.calls.length, runs, decide);
  }
});

test('the turn cap while a change card is pending keeps the card and the session', async () => {
  const s = appliedSetup();
  await s.router.idle();
  const proposal = s.propose({ duties: 'Review your own diff before every handoff.' });
  for (let i = s.feedback.get(s.session.id)!.turnsUsed; i < 16; i++) s.feedback.countTurn(s.session.id);
  const runs = s.calls.length;
  s.router.send(s.session.id, '@bartek one more');
  s.router.send(s.session.id, 'and another');
  await s.router.idle();
  assert.equal(s.calls.length, runs);
  assert.equal(s.feedback.get(s.session.id)!.status, 'proposed');
  assert.equal(s.feedback.getProposal(proposal.id)!.status, 'pending');
  const lines = s.log.list(s.session.id).filter((m) => m.text === 'Turn limit reached; apply or drop the change card.');
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.kind, 'system');
  assert.equal(s.router.applyProposal(proposal.id).status, 'applied');
});

// ---- scouting prompt (slice 4c) ----

test('a scouting channel turn carries the scouting protocol, not the ticket protocol', async () => {
  const s = setup(() => ({}));
  const session = s.router.startScouting({ personas: ['bartek'], request: 'Bartek cannot profile .NET.', origin: 'developer' });
  await s.router.idle();
  const prompt = promptOf(s.calls[0]!);
  assert.ok(prompt.includes(`## Skill scouting\nYou are running skill scouting ${session.key} for Bartek: Bartek cannot profile .NET. Ask Rafał (R&D)`));
  assert.ok(!prompt.includes('## Ticket protocol'));
  assert.ok(prompt.includes(`Members of ${session.key}: hania, rafal, marta`));
});

// ---- live settings and persona stats (slice 5) ----

test('a compactAt change applies from the next turn', async () => {
  const s = setup(() => ({ contextTokens: 150000 }));
  s.router.send('dm-bartek', 'a');
  await s.router.idle();
  assert.equal(s.calls.length, 2);
  s.settings.set('compactAt', 0.8);
  s.router.send('dm-bartek', 'b');
  await s.router.idle();
  assert.equal(s.calls.length, 3);
  s.settings.set('compactAt', 0.75);
  s.router.send('dm-bartek', 'c');
  await s.router.idle();
  assert.equal(s.calls.length, 5);
  assert.equal(s.log.list('dm-bartek').at(-1)!.text, "Compacted Bartek's context at 75%.");
});

test('a ticketTurnCap change applies to tickets opened after it; existing tickets keep theirs', () => {
  const s = setup(() => ({}));
  const first = s.router.openTicket('piotr', 'One');
  s.settings.set('ticketTurnCap', 120);
  const second = s.router.openTicket('piotr', 'Two');
  assert.equal(second.turnCap, 120);
  assert.equal(s.tickets.get(first.id)!.turnCap, 60);
});

test('turns are counted per persona and per ticket key; compaction runs are not turns', async () => {
  const s = setup((o) => (o.input.startsWith('/compact') ? {} : { contextTokens: 150000 }));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.router.send(CH, 'go');
  s.router.send('dm-piotr', 'hi');
  await s.router.idle();
  const r = s.stats.get('piotr');
  assert.equal(r.turns, 2);
  assert.deepEqual(r.tickets, { 'GIL-001': 1 });
  assert.equal(r.compactions, 2);
});

test('a failed compaction records nothing', async () => {
  const s = setup((_o, n) => (n === 1 ? { contextTokens: 150000 } : { ok: false, text: 'boom' }));
  s.router.send('dm-bartek', 'a');
  await s.router.idle();
  assert.equal(s.stats.get('bartek').compactions, 0);
});

test('a question re-asked after a compaction counts as re-asked; asks to you count per ticket', async () => {
  const s = setup((o) => (who(o) === 'ola' && !o.input.startsWith('/compact') ? { contextTokens: 150000 } : {}));
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'ola');
  const text = 'Should gift wrapping cost extra for every order placed?';
  posted(s.router.postTeam('ola', CH, { type: 'question', to: 'you', text, blocking: true }));
  // A question to another persona is a team question but not an ask.
  posted(s.router.postTeam('ola', CH, { type: 'question', to: 'piotr', text: 'Which spec template applies here?', blocking: false }));
  assert.equal(s.stats.get('ola').reasked, 0);
  s.router.send(CH, '@ola carry on');
  await s.router.idle();
  assert.equal(s.stats.get('ola').compactions, 1);
  posted(s.router.postTeam('ola', CH, { type: 'question', to: 'you', text: 'Should gift wrapping cost extra for every order?', blocking: true }));
  await s.router.idle();
  const r = s.stats.get('ola');
  assert.equal(r.reasked, 1);
  assert.deepEqual(r.asks, { 'GIL-001': 2 });
});

test('an escalated question is one ask; system cards and developer messages record nothing', async () => {
  const s = setup(() => ({}), { turnCap: 60 });
  s.router.openTicket('piotr', 'Gift wrapping');
  const q1 = posted(s.router.postTeam('piotr', CH, { type: 'question', to: 'ola', text: 'Per order or per item?', blocking: true }));
  const q2 = posted(s.router.postTeam('ola', CH, { type: 'question', to: 'piotr', text: 'What does the customer see?', blocking: true, replyTo: q1.id }));
  const r3 = s.router.postTeam('piotr', CH, { type: 'question', to: 'ola', text: 'Still: per order or per item?', blocking: true, replyTo: q2.id });
  assert.ok(r3.ok && r3.escalated);
  await s.router.idle();
  assert.deepEqual(s.stats.get('piotr').asks, { 'GIL-001': 1 });
  assert.deepEqual(s.stats.get('ola').asks, {});
  assert.ok(s.stats.all().every((r) => r.persona !== 'system' && r.persona !== 'you'));
});

test('a cap stop is counted for the persona whose turn hit the cap', async () => {
  const s = setup(() => ({}), { turnCap: 1 });
  s.router.openTicket('piotr', 'Gift wrapping');
  s.router.send(CH, 'one');
  s.router.send(CH, 'two');
  s.router.send(CH, 'three');
  await s.router.idle();
  assert.equal(s.stats.get('piotr').capStops, 1);
  assert.equal(s.stats.get('piotr').turns, 1);
});

test('a turn ended by turnsPerTask is counted, in any channel', async () => {
  const s = setup((_o, n) => (n === 1 ? { ok: false, text: 'Stopped: turn cap of 20 reached.' } : {}));
  s.router.send('dm-bartek', 'go');
  s.router.send('dm-bartek', 'again');
  await s.router.idle();
  assert.equal(s.stats.get('bartek').turnsPerTaskStops, 1);
  assert.equal(s.stats.get('bartek').turns, 2);
});

test('a stats store that cannot write never drops a turn, a delivery or a cap stop', async (t) => {
  t.mock.method(console, 'error', () => {});
  const blocker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-')), 'blocker');
  fs.writeFileSync(blocker, 'a file, not a folder');
  let router!: Router;
  const s = setup((o) => {
    if (who(o) === 'piotr' && !o.input.startsWith('/compact')) router.postTeam('piotr', CH, { type: 'handoff', to: 'ola', text: 'your turn', ref: 'x.md' });
    return { contextTokens: 150000 };
  }, { turnCap: 2, stats: new StatsStore(path.join(blocker, 'stats.json')) });
  router = s.router;
  s.router.openTicket('piotr', 'Gift wrapping');
  s.tickets.addMember(CH, 'ola');
  const q = posted(s.router.postTeam('ola', CH, { type: 'question', to: 'piotr', text: 'Which spec template applies here?', blocking: true }));
  await s.router.idle();
  // The question reached piotr, his handoff reached ola, and both compactions ran.
  assert.deepEqual(s.calls.filter((o) => !o.input.startsWith('/compact')).map(who), ['piotr', 'ola']);
  assert.ok(s.calls[0]!.input.includes(q.id));
  assert.ok(s.log.list(CH).some((m) => m.text === "Compacted Piotr's context at 75%."));
  // The next turn finds the cap used up: the ticket still stops and asks the developer.
  s.router.send(CH, 'more');
  await s.router.idle();
  assert.equal(s.tickets.get(CH)!.status, 'stopped');
  assert.equal(capCards(s.log).length, 1);
  assert.ok(s.log.list(CH).some((m) => m.text === 'Dropped a turn for Piotr: the ticket is stopped.'));
  assert.ok(!s.log.list(CH).some((m) => m.text.includes('could not finish')));
});

test('HR forwards a message into another persona\'s chat and wakes it', async () => {
  const { router, log, calls } = setup(() => ({}));
  const r = router.forwardMessage('hania', 'dm-hania', { persona: 'rafal', text: 'Research what Uncle Bob says about quality gates.' });
  assert.deepEqual(r, { ok: true, persona: 'rafal' });
  const fwd = log.list('dm-rafal').at(-1)!;
  assert.equal(fwd.author, 'hania');
  assert.equal(fwd.kind, 'text');
  assert.equal(fwd.text, "Forwarded by Hania at the developer's request: Research what Uncle Bob says about quality gates.");
  const status = log.list('dm-hania').at(-1)!;
  assert.equal(status.author, 'system');
  assert.equal(status.kind, 'status');
  assert.equal(status.text, 'Forwarded to Rafał.');
  await router.idle();
  const turn = calls.find((c) => c.input.startsWith('[forwarded'));
  assert.ok(turn, 'rafal got a turn');
  assert.equal(turn.input, "[forwarded by Hania at the developer's request] Research what Uncle Bob says about quality gates.");
});

test('forwarding is HR-only, from its own channel, to another known persona', () => {
  const { router, log } = setup(() => ({}));
  const before = log.list('dm-rafal').length;
  assert.equal((router.forwardMessage('bartek', 'dm-bartek', { persona: 'rafal', text: 'x' }) as { status: number }).status, 403);
  assert.equal((router.forwardMessage('hania', 'dm-bartek', { persona: 'rafal', text: 'x' }) as { status: number }).status, 403);
  assert.equal((router.forwardMessage('hania', 'gil-001', { persona: 'rafal', text: 'x' }) as { status: number }).status, 403);
  assert.equal((router.forwardMessage('hania', 'dm-hania', { persona: 'nobody', text: 'x' }) as { status: number }).status, 400);
  assert.equal((router.forwardMessage('hania', 'dm-hania', { persona: 'hania', text: 'x' }) as { status: number }).status, 400);
  assert.equal((router.forwardMessage('hania', 'dm-hania', { persona: 'rafal', text: '' }) as { status: number }).status, 400);
  assert.equal((router.forwardMessage('hania', 'dm-hania', { persona: 'rafal', text: 'x'.repeat(4001) }) as { status: number }).status, 400);
  assert.equal(log.list('dm-rafal').length, before);
});

// ---- recruitment interviews ----

const ivGroup = (a = 'qa-two', b = 'qa-three', o: { role?: string; tools?: string[] } = {}) => ({
  candidates: [a, b].map((id, i) => cand({ ...draft(id, i === 0 ? 'Zosia' : 'Basia', [i === 0 ? 'x-skill' : 'y-skill']), role: o.role ?? 'QA', tools: o.tools ?? ['Read', 'Grep'] })),
});

function interviewSetup(fake: Fake = () => ({}), o: { tools?: string[] } = {}) {
  const s = setup(fake, { personas: [...hr] });
  const r = s.router.makeCandidates('hania', 'dm-hania', ivGroup('qa-two', 'qa-three', o));
  assert.ok(r.ok);
  const g = r.ok ? r.group : (undefined as never);
  return { ...s, g };
}

test('interview opens one recruitment per group and returns it again', () => {
  const s = interviewSetup();
  const a = s.router.startInterview(s.g.id);
  const b = s.router.startInterview(s.g.id);
  assert.equal(a.id, 'iv-001');
  assert.equal(b.id, 'iv-001');
  assert.deepEqual(a.candidates.map((c) => [c.draft, c.name, c.status]), [['qa-two', 'Zosia', 'open'], ['qa-three', 'Basia', 'open']]);
  assert.equal(a.hr, 'hania');
  assert.equal(a.hrChannel, 'dm-hania');
  assert.equal(a.role, 'QA');
  assert.equal(s.events.filter((e) => e.type === 'interview').length, 1);
  assert.equal(s.router.interviews().length, 1);
  assert.equal(s.offers.get(s.g.id)!.status, 'pending');
});

test('a candidate answers in its tab with read-only tools and no team tools', async () => {
  const s = interviewSetup(() => ({}), { tools: ['Read', 'Edit(src/**)'] });
  s.router.startInterview(s.g.id);
  const m = s.router.send('iv-001', 'hi', undefined, 'qa-two');
  assert.equal(m.candidate, 'qa-two');
  await s.router.idle();
  const args = s.calls[0]!.args;
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,TodoWrite');
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.equal(args.some((a) => a.startsWith('mcp__team__') || a.startsWith('Edit')), false);
  const mcp = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8'));
  assert.deepEqual(mcp, { mcpServers: {} });
  const prompt = fs.readFileSync(args[args.indexOf('--append-system-prompt-file') + 1]!, 'utf8');
  assert.match(prompt, /a candidate for QA/);
  const last = s.log.list('iv-001').at(-1)!;
  assert.deepEqual([last.author, last.kind, last.candidate, last.text], ['qa-two', 'text', 'qa-two', 'done']);
  assert.deepEqual(personaFiles(s.root), []);
  const live = (s.router as unknown as { deps: { personas: { id: string }[] } }).deps.personas;
  assert.equal(live.some((p) => p.id === 'qa-two'), false);
  assert.equal(s.router.interviewSession('iv-001')!.candidates[0]!.turnsUsed, 1);
});

test('an offer keeps HR\'s brief, and a brief must be 1 to 2000 characters', () => {
  const s = setup(() => ({}), { personas: [...hr] });
  for (const brief of ['', '   ', 'x'.repeat(2001), 42]) {
    const bad = s.router.makeCandidates('hania', 'dm-hania', { ...group(), brief });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /^group: brief /);
  }
  const r = s.router.makeCandidates('hania', 'dm-hania', { ...group(), brief: '  Gates replace review.\nThey run in a loop.  ' });
  assert.ok(r.ok);
  if (r.ok) assert.equal(r.group.brief, 'Gates replace review.\nThey run in a loop.');
  const none = s.router.makeCandidates('hania', 'dm-hania', group('qa-four', 'qa-five'));
  assert.ok(none.ok);
  if (none.ok) assert.equal('brief' in none.group, false);
});

test('a candidate\'s prompt carries the brief, its pitch and the other candidates', async () => {
  const s = setup(() => ({}), { personas: [...hr] });
  const g = ivGroup();
  g.candidates[0]!.pitch = 'Depth: owns every gate.';
  g.candidates[1]!.pitch = 'Speed: cheap gates first.';
  const r = s.router.makeCandidates('hania', 'dm-hania', { ...g, brief: 'Gates replace review.' });
  assert.ok(r.ok);
  if (!r.ok) return;
  s.router.startInterview(r.group.id);
  s.router.send('iv-001', 'hi', undefined, 'qa-two');
  await s.router.idle();
  const args = s.calls[0]!.args;
  const prompt = fs.readFileSync(args[args.indexOf('--append-system-prompt-file') + 1]!, 'utf8');
  assert.ok(prompt.includes('Why the team is hiring, from HR:\nGates replace review.'));
  assert.ok(prompt.includes('HR offered you as: Depth: owns every gate.'));
  assert.ok(prompt.includes('Other candidates for this role:\n- Basia: Speed: cheap gates first.'));
  assert.equal(prompt.includes('- Zosia:'), false);
  assert.match(prompt, /at most 12 turns/);
});

test('interview messages need a known open candidate', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  assert.throws(() => s.router.send('iv-001', 'hi'), /candidate must be a draft id/);
  assert.throws(() => s.router.send('iv-001', 'hi', undefined, 'nobody'), Conflict);
  assert.throws(() => s.router.send('iv-009', 'hi', undefined, 'qa-two'), /unknown channel/);
});

test('candidate turns do not touch stats', async () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  const before = JSON.stringify(s.stats.all());
  s.router.send('iv-001', 'hi', undefined, 'qa-two');
  await s.router.idle();
  assert.equal(JSON.stringify(s.stats.all()), before);
});

test('candidate turns and their compaction record no cost', async () => {
  const s = setup(() => ({ contextTokens: 190000, costUsd: 0.3 }), { personas: [...hr], compactAt: 0.5 });
  const g = s.router.makeCandidates('hania', 'dm-hania', ivGroup());
  assert.ok(g.ok);
  if (!g.ok) return;
  s.router.startInterview(g.group.id);
  const before = JSON.stringify([s.stats.all(), s.stats.daily()]);
  s.router.send('iv-001', 'hi', undefined, 'qa-two');
  await s.router.idle();
  assert.equal(s.calls.length, 2);
  assert.equal(JSON.stringify([s.stats.all(), s.stats.daily()]), before);
});

test('the turn cap stops a candidate at 12', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  const store = (s.router as unknown as { deps: { interviews: InterviewStore } }).deps.interviews;
  store.update('iv-001', (r) => { r.candidates[0]!.turnsUsed = 12; });
  assert.throws(() => s.router.send('iv-001', 'hi', undefined, 'qa-two'), (e) => e instanceof Conflict && /turn cap reached: hire or reject/.test(e.message));
  assert.equal(s.calls.length, 0);
});

test('reject marks the tab, notes HR, and refuses further messages', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  const r = s.router.rejectCandidate('iv-001', 'qa-two', 'too slow');
  assert.deepEqual([r.candidates[0]!.status, r.candidates[0]!.reason], ['rejected', 'too slow']);
  assert.deepEqual(new NoteStore(s.p.notesFile).take('hania::dm-hania'), ['[IV-001] The developer rejected Zosia (id qa-two): too slow.']);
  assert.equal(s.log.list('iv-001').at(-1)!.candidate, 'qa-two');
  assert.throws(() => s.router.send('iv-001', 'hi', undefined, 'qa-two'), Conflict);
  assert.throws(() => s.router.rejectCandidate('iv-001', 'qa-two'), Conflict);
  assert.throws(() => s.router.rejectCandidate('iv-001', 'qa-three', 'a\nb'), BadRequest);
  s.router.rejectCandidate('iv-001', 'qa-three');
  assert.deepEqual(new NoteStore(s.p.notesFile).take('hania::dm-hania'), ['[IV-001] The developer rejected Basia (id qa-three): no reason given.']);
});

test('hire from the interview writes the persona and carries the session', async () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  s.router.send('iv-001', 'hi', undefined, 'qa-two');
  await s.router.idle();
  const interviewSession = s.sessions.get('qa-two', 'iv-001');
  assert.equal(interviewSession.started, true);
  // A restart between interview and hire: a fresh store on the same file still hires.
  const deps = (s.router as unknown as { deps: { interviews: InterviewStore } }).deps;
  deps.interviews = new InterviewStore(path.join(s.root, 'interviews.json'));
  const persona = s.router.hireFromInterview('iv-001', 'qa-two');
  assert.equal(persona.id, 'qa-two');
  const r = s.router.interviewSession('iv-001')!;
  assert.equal(r.status, 'hired');
  assert.deepEqual(r.candidates.map((c) => c.status), ['hired', 'rejected']);
  assert.deepEqual(personaFiles(s.root), ['qa-two.md']);
  assert.deepEqual(s.sessions.get('qa-two', 'dm-qa-two'), { sessionId: interviewSession.sessionId, started: true });
  assert.equal(s.log.list('iv-001').at(-1)!.text, 'Hired Zosia.');
  assert.deepEqual(new NoteStore(s.p.notesFile).take('hania::dm-hania'), ['[team note] The developer hired Zosia (id qa-two, QA); Zosia is on the team now. Not hired: Basia.']);
  s.router.send('dm-qa-two', 'x');
  await s.router.idle();
  const args = s.calls.at(-1)!.args;
  assert.equal(args[args.indexOf('--resume') + 1], interviewSession.sessionId);
  assert.throws(() => s.router.send('iv-001', 'more', undefined, 'qa-three'), Conflict);
});

test('hire or reject while the candidate is working is a conflict', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const s = interviewSetup(async () => { await gate; return {}; });
  s.router.startInterview(s.g.id);
  s.router.send('iv-001', 'hi', undefined, 'qa-two');
  assert.throws(() => s.router.hireFromInterview('iv-001', 'qa-two'), Conflict);
  assert.throws(() => s.router.rejectCandidate('iv-001', 'qa-two'), Conflict);
  release();
  await s.router.idle();
  assert.equal(s.router.interviewSession('iv-001')!.candidates[0]!.status, 'open');
  assert.deepEqual(personaFiles(s.root), []);
});

test('a failed hire leaves the recruitment open', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  fs.writeFileSync(path.join(s.root, 'personas', 'qa-two.md'), 'taken');
  assert.throws(() => s.router.hireFromInterview('iv-001', 'qa-two'), Conflict);
  const r = s.router.interviewSession('iv-001')!;
  assert.equal(r.status, 'open');
  assert.equal(r.candidates[0]!.status, 'open');
});

test('a same-role revision adds tabs, re-offers kept ids and withdraws the rest', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  s.router.rejectCandidate('iv-001', 'qa-two', 'too slow');
  const r2 = s.router.makeCandidates('hania', 'dm-hania', ivGroup('qa-two', 'qa-four'));
  assert.ok(r2.ok);
  const r = s.router.interviewSession('iv-001')!;
  assert.equal(r.groups.length, 2);
  assert.equal(r.status, 'open');
  const by = Object.fromEntries(r.candidates.map((c) => [c.draft, c]));
  assert.deepEqual([by['qa-two']!.status, by['qa-two']!.turnsUsed, by['qa-two']!.reason], ['open', 0, undefined]);
  assert.equal(by['qa-three']!.status, 'withdrawn');
  assert.equal(by['qa-four']!.status, 'open');
  const texts = s.log.list('iv-001').map((m) => m.text);
  assert.ok(texts.includes('Hania revised the offer: Zosia, Basia.'), texts.join(' | '));
  assert.ok(texts.includes('Zosia was re-offered by Hania.'));
  assert.equal(s.events.filter((e) => e.type === 'interview').at(-1) && (s.events.filter((e) => e.type === 'interview').at(-1) as { recruitment: { groups: string[] } }).recruitment.groups.length, 2);
});

test('a revision keeps the candidate\'s session', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  const before = s.sessions.get('qa-two', 'iv-001').sessionId;
  s.router.makeCandidates('hania', 'dm-hania', ivGroup('qa-two', 'qa-four'));
  assert.equal(s.sessions.get('qa-two', 'iv-001').sessionId, before);
});

test('a group for another role closes the recruitment', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  s.router.makeCandidates('hania', 'dm-hania', ivGroup('pm-two', 'pm-three', { role: 'PM' }));
  const r = s.router.interviewSession('iv-001')!;
  assert.equal(r.status, 'closed');
  assert.equal(s.log.list('iv-001').at(-1)!.text, 'Closed: Hania posted candidates for PM.');
});

test('discarding the interviewed group closes the recruitment', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  s.router.discardGroup(s.g.id);
  assert.equal(s.router.interviewSession('iv-001')!.status, 'closed');
  assert.equal(s.log.list('iv-001').at(-1)!.text, 'Offer discarded.');
});

test('hire after a revision uses the new group', () => {
  const s = interviewSetup();
  s.router.startInterview(s.g.id);
  const r2 = s.router.makeCandidates('hania', 'dm-hania', ivGroup('qa-two', 'qa-four'));
  assert.ok(r2.ok);
  if (!r2.ok) return;
  assert.throws(() => s.router.hireFromInterview('iv-001', 'qa-three'), Conflict);
  s.router.hireFromInterview('iv-001', 'qa-four');
  assert.equal(s.offers.get(r2.group.id)!.status, 'hired');
  assert.equal(s.offers.get(r2.group.id)!.hired, 'qa-four');
});

test('compaction does not count against the interview cap', async () => {
  const s = setup(() => ({ contextTokens: 190000 }), { personas: [...hr], compactAt: 0.5 });
  const g = s.router.makeCandidates('hania', 'dm-hania', ivGroup());
  assert.ok(g.ok);
  if (!g.ok) return;
  s.router.startInterview(g.group.id);
  s.router.send('iv-001', 'hi', undefined, 'qa-two');
  await s.router.idle();
  assert.equal(s.calls.length, 2);
  assert.equal(s.router.interviewSession('iv-001')!.candidates[0]!.turnsUsed, 1);
});

test('a candidate with no read-only tools cannot be interviewed', () => {
  const s = interviewSetup(() => ({}), { tools: ['Edit', 'Bash(dotnet test:*)'] });
  s.router.startInterview(s.g.id);
  assert.throws(() => s.router.send('iv-001', 'hi', undefined, 'qa-two'), (e) => e instanceof Conflict && /no read-only tools/.test(e.message));
  assert.equal(s.calls.length, 0);
});

test("a turn's cost is recorded once as a costed turn, and a compaction adds cost without another costed turn", async () => {
  const { router, stats } = setup((_o, n) => (n === 1 ? { contextTokens: 150000, costUsd: 0.3 } : { costUsd: 0.1 }));
  router.send('dm-bartek', 'a');
  await router.idle();
  assert.equal(stats.get('bartek').costed, 1);
  assert.equal(Math.round(stats.get('bartek').costUsd * 100) / 100, 0.4);
});

test('a failed turn that reports a cost still records it; one without a cost records none', async () => {
  const { router, stats } = setup((_o, n) => (n === 1 ? { ok: false, text: 'boom', costUsd: 0.2 } : { ok: false, text: 'boom' }));
  router.send('dm-bartek', 'a');
  await router.idle();
  router.send('dm-bartek', 'b');
  await router.idle();
  assert.equal(stats.get('bartek').turns, 2);
  assert.equal(stats.get('bartek').costed, 1);
  assert.equal(stats.get('bartek').costUsd, 0.2);
});

// ---- persona training ----

test('a training channel turn carries the training protocol; developer messages reach HR', async () => {
  const s = setup(() => ({}));
  const session = s.router.startTraining({ persona: 'bartek', request: 'Bartek should review pull requests.' });
  await s.router.idle();
  assert.equal(session.id, 'tr-001');
  assert.ok(promptOf(s.calls[0]!).includes('## Training\n'));
  assert.ok(!promptOf(s.calls[0]!).includes('## Ticket protocol'));
  assert.equal(s.router.send('tr-001', 'Keep it small.').to, 'hania');
  await s.router.idle();
  assert.equal(s.calls.length, 2);
  assert.equal(s.router.trainingSession('tr-001')!.turnsUsed, 2);
  assert.ok(s.router.canRead('hania', 'tr-001'));
  assert.ok(!s.router.canRead('ola', 'tr-001'));
});

// ---- team brainstorm ----

test('a brainstorm turn carries the brainstorm protocol; developer messages reach the lead', async () => {
  const s = setup(() => ({}));
  const session = s.router.startBrainstorm({ topic: 'Should we cache prices?' });
  await s.router.idle();
  assert.equal(session.id, 'bs-001');
  assert.ok(promptOf(s.calls[0]!).includes('## Brainstorm\n'));
  assert.ok(!promptOf(s.calls[0]!).includes('## Ticket protocol'));
  assert.equal(s.router.send('bs-001', 'Keep it small.').to, 'ola');
  await s.router.idle();
  assert.equal(s.calls.length, 2);
  assert.equal(s.router.brainstormSession('bs-001')!.turnsUsed, 2);
  assert.ok(s.router.canRead('ola', 'bs-001'));
  assert.ok(!s.router.canRead('kasia', 'bs-001'));
});

test('answering a bound question in its ticket closes the brainstorm', async () => {
  const s = setup(() => ({}));
  const ticket = s.tickets.open({ key: 'GIL-012', title: 'Price cache', openedBy: 'piotr', turnCap: 60 });
  s.tickets.addMember(ticket.id, 'bartek');
  const q = s.log.append({ channel: ticket.id, author: 'bartek', kind: 'team', type: 'question', to: 'you', blocking: true, text: 'Cache?' });
  s.router.startBrainstorm({ topic: 'Cache?', question: { ticket: ticket.id, message: q.id } });
  await s.router.idle();
  s.router.send(ticket.id, 'Yes, per store.', q.id);
  await s.router.idle();
  const after = s.router.brainstormSession('bs-001')!;
  assert.deepEqual([after.phase, after.closedReason], ['closed', 'No outcome: the question was answered by hand']);
});

test('an ideas turn that fails before it runs still counts as a pass', async () => {
  const s = setup(() => ({}));
  s.router.startBrainstorm({ topic: 'Cache?' });
  await s.router.idle();
  assert.equal(s.router.setLineup('ola', 'bs-001', { members: [], why: 'small' }).ok, true);
  // Every ideas turn now fails while the router prepares it, before the run starts.
  (s.router as unknown as { deps: { mcpConfig: () => string } }).deps.mcpConfig = () => { throw new Error('no config'); };
  s.router.decideBrainstorm(s.router.pendingBrainstormCards()[0]!.id, 'confirm');
  await s.router.idle();
  const after = s.router.brainstormSession('bs-001')!;
  assert.deepEqual(after.ideas, { ola: 'passed', tomek: 'passed' });
  assert.equal(after.phase, 'discussion');
});

test('the language preference reaches the turn prompt', async () => {
  const s = setup(() => ({}));
  const prefs = new PreferencesStore(path.join(s.root, 'preferences.json'));
  prefs.set({ language: 'Polish' });
  (s.router as unknown as { deps: { preferences: PreferencesStore } }).deps.preferences = prefs;
  s.router.send('dm-ada', 'hej');
  await s.router.idle();
  assert.ok(promptOf(s.calls[0]!).includes('Write to the developer in Polish;'));
});
