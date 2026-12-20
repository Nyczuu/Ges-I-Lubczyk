import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { loadPersonas } from '../src/personas.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { AgreementStore } from '../src/state/agreements.ts';
import { ApprovalStore } from '../src/state/approvals.ts';
import { FeedbackStore } from '../src/state/feedback.ts';
import { OfferStore } from '../src/state/offers.ts';
import { ChangeLog } from '../src/state/changes.ts';
import { statePaths } from '../src/state/paths.ts';
import { createServer } from '../src/http/server.ts';
import { Router } from '../src/router.ts';
import { GitError, type TicketGit } from '../src/git/ticket-git.ts';
import { SessionMap } from '../src/state/sessions.ts';
import { TicketStore } from '../src/state/tickets.ts';
import { ScoutingStore } from '../src/state/scouting.ts';
import { TrainingStore } from '../src/state/training.ts';
import { BrainstormStore } from '../src/state/brainstorm.ts';
import { PreferencesStore } from '../src/state/preferences.ts';
import { SnapshotStore } from '../src/state/snapshots.ts';
import { SettingsStore } from '../src/state/settings.ts';
import { StatsStore } from '../src/state/stats.ts';
import { AieCardStore } from '../src/state/aie-cards.ts';
import { GapCardStore } from '../src/state/gap-cards.ts';
import { GapStore } from '../src/state/gaps.ts';
import { InterviewStore } from '../src/state/interviews.ts';
import { ScoutError } from '../src/scout/run.ts';
import { RunStore } from '../src/state/runs.ts';
import type { Change, Message, Persona } from '../src/types.ts';
import type { TeamEvent } from '../src/types.ts';

const PERSONAS_DIR = fileURLToPath(new URL('../personas', import.meta.url));
const realPersonas = loadPersonas(PERSONAS_DIR);
const personas = realPersonas;
const TOKEN = 'tok-123';
const INTERNAL = 'int-456';
const RUNS_FIXTURES = fileURLToPath(new URL('./fixtures/runs', import.meta.url));
const TEAM_DEFAULTS = { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: 3 };
/** Live team settings and persona stats under `root`. */
const teamDeps = (root: string) => ({
  settings: new SettingsStore(path.join(root, 'settings.json'), TEAM_DEFAULTS),
  stats: new StatsStore(path.join(root, 'stats.json')),
});

/** Scouting deps for a Router under `root`; the runner is never reached in these tests. */
const scoutingDeps = (root: string) => ({
  training: new TrainingStore({ sessions: path.join(root, 'tr', 'sessions.json'), cards: path.join(root, 'tr', 'cards.json') }), brainstorm: new BrainstormStore({ sessions: path.join(root, 'bs', 'sessions.json'), cards: path.join(root, 'bs', 'cards.json') }), preferences: new PreferencesStore(path.join(root, 'preferences.json')),
  scouting: new ScoutingStore({
    sessions: path.join(root, 'scouting', 'sessions.json'), cards: path.join(root, 'scouting', 'cards.json'), skips: path.join(root, 'scouting', 'skips.json'),
    fetches: path.join(root, 'scouting', 'fetches.json'), reviews: path.join(root, 'scouting', 'reviews.json'),
  }),
  snapshots: new SnapshotStore(path.join(root, 'scouting', 'snapshots.json')),
  runner: () => Promise.reject(new ScoutError('gh is not installed')),
  scoutCache: path.join(root, 'scout-cache'),
});

async function setup(uiDir: string | null = null, own?: { personas: Persona[]; personasDir: string }) {
  const personas = own?.personas ?? realPersonas;
  const personasDir = own?.personasDir ?? PERSONAS_DIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'http-'));
  const p = statePaths(root);
  const log = new ChannelLog(p.channelsDir);
  const agreements = new AgreementStore(p.memoryDir);
  const approvals = new ApprovalStore(p.approvalsFile);
  const tickets = new TicketStore(p.ticketsFile);
  const emitter = new EventEmitter();
  const sent: [string, string][] = [];
  const noted: { status: string; rule: string }[] = [];
  const notedApprovals: { status: string; tool: string }[] = [];
  const router = {
    send: (channel: string, text: string) => {
      sent.push([channel, text]);
      return log.append({ channel, author: 'you', kind: 'text', text });
    },
    noteAgreement: (a: { status: string; rule: string }) => { noted.push({ status: a.status, rule: a.rule }); },
    noteApproval: (a: { status: string; tool: string }) => { notedApprovals.push({ status: a.status, tool: a.tool }); },
  } as unknown as Router;
  const { settings, stats } = teamDeps(root);
  const server: http.Server = createServer({ token: TOKEN, internalToken: INTERNAL, personas, log, agreements, approvals, router, tickets, runs: new RunStore(RUNS_FIXTURES), changes: new ChangeLog(p.memoryDir), personasDir, uiDir, emitter, settings, stats });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + url, {
      method,
      headers: { 'x-team-token': url.startsWith('/internal/') ? INTERNAL : TOKEN, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { server, port, base, call, p, sent, noted, notedApprovals, log, emitter, agreements, approvals, settings, stats, close: () => { server.closeAllConnections(); return new Promise<void>((r) => server.close(() => r())); } };
}

test('refuses missing token', async () => {
  const t = await setup();
  try {
    const r = await fetch(t.base + '/api/personas');
    assert.equal(r.status, 401);
    const bad = await t.call('GET', '/api/personas', undefined, { 'x-team-token': 'nope' });
    assert.equal(bad.status, 401);
  } finally { await t.close(); }
});

test('refuses foreign origin', async () => {
  const t = await setup();
  try {
    for (const url of ['/api/channels/dm-bartek/messages', '/internal/agreements', '/']) {
      const r = await t.call('POST', url, { text: 'hi' }, { origin: 'http://evil.test' });
      assert.equal(r.status, 403, url);
    }
    const sameHost = await t.call('GET', '/api/personas', undefined, { origin: `http://localhost:${t.port}` });
    assert.equal(sameHost.status, 200);
    assert.deepEqual(t.sent, []);
  } finally { await t.close(); }
});

test('personas listing hides file and adds channel', async () => {
  const t = await setup();
  try {
    const list = await (await t.call('GET', '/api/personas')).json() as Record<string, unknown>[];
    assert.ok(list.length > 0);
    assert.equal('file' in list[0], false);
    assert.equal(list[0].channel, `dm-${list[0].id}`);
  } finally { await t.close(); }
});

test('posting a message starts a turn', async () => {
  const t = await setup();
  try {
    const r = await t.call('POST', '/api/channels/dm-bartek/messages', { text: 'hi' });
    assert.equal(r.status, 202);
    assert.equal(((await r.json()) as { text: string }).text, 'hi');
    assert.deepEqual(t.sent, [['dm-bartek', 'hi']]);
    const list = await (await t.call('GET', '/api/channels/dm-bartek/messages')).json() as unknown[];
    assert.equal(list.length, 1);
  } finally { await t.close(); }
});

test('input validation', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('POST', '/api/channels/dm-bartek/messages', { text: '' })).status, 400);
    assert.equal((await t.call('POST', '/api/channels/dm-bartek/messages', { text: 5 })).status, 400);
    assert.equal((await t.call('POST', '/api/channels/dm-bartek/messages', '{nope')).status, 400);
    assert.equal((await t.call('POST', '/api/channels/dm-bartek/messages', { text: 'x'.repeat(70000) })).status, 413);
    assert.equal((await t.call('POST', '/api/channels/dm-ghost/messages', { text: 'hi' })).status, 404);
    assert.equal((await t.call('GET', '/api/channels/..%2F..%2Fx/messages')).status, 404);
    assert.equal((await t.call('GET', '/api/personas/..%2Fx/agreements')).status, 404);
    assert.equal((await t.call('POST', '/api/agreements/not-a-uuid', { decision: 'accepted' })).status, 404);
    assert.equal((await t.call('GET', '/api/nothing')).status, 404);
    assert.deepEqual(t.sent, []);
  } finally { await t.close(); }
});

test('internal propose shows a card and accept writes memory', async () => {
  const t = await setup();
  try {
    const events: TeamEvent[] = [];
    t.emitter.on('event', (e: TeamEvent) => events.push(e));
    const p = await t.call('POST', '/internal/agreements', { persona: 'bartek', channel: 'dm-bartek', rule: 'r', why: 'w' });
    assert.equal(p.status, 201);
    const pending = await (await t.call('GET', '/api/agreements?status=pending')).json() as { id: string }[];
    assert.equal(pending.length, 1);
    const msgs = await (await t.call('GET', '/api/channels/dm-bartek/messages')).json() as { kind: string }[];
    assert.ok(msgs.some((m) => m.kind === 'agreement'));
    assert.deepEqual(events.map((e) => e.type).sort(), ['agreement', 'message']);

    const id = pending[0].id;
    const ok = await t.call('POST', `/api/agreements/${id}`, { decision: 'accepted' });
    assert.equal(ok.status, 200);
    assert.deepEqual(t.noted.map((n) => n.status), ['accepted']);
    assert.equal((await t.call('POST', `/api/agreements/${id}`, { decision: 'accepted' })).status, 409);
    assert.equal((await t.call('POST', `/api/agreements/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, { decision: 'accepted' })).status, 404);
    assert.equal((await t.call('POST', `/api/agreements/${id}`, { decision: 'maybe' })).status, 400);
    const acc = await (await t.call('GET', '/api/personas/bartek/agreements')).json() as unknown[];
    assert.equal(acc.length, 1);
  } finally { await t.close(); }
});

test('internal propose validates body', async () => {
  const t = await setup();
  try {
    const good = { persona: 'bartek', channel: 'dm-bartek', rule: 'r', why: 'w' };
    for (const bad of [
      { ...good, persona: 'ghost' },
      { ...good, channel: 'dm-kasia' },
      { ...good, rule: '' },
      { ...good, rule: 'a\nb' },
      { ...good, why: 'a\rb' },
      { ...good, why: 'x'.repeat(301) },
      { ...good, rule: 5 },
    ]) {
      assert.equal((await t.call('POST', '/internal/agreements', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await t.call('POST', '/internal/agreements', good, { 'x-team-token': 'x' })).status, 401);
    assert.equal((await t.call('POST', '/internal/agreements', good, { 'x-team-token': TOKEN })).status, 401);
    assert.equal(t.agreements.pending().length, 0);
  } finally { await t.close(); }
});

test('ws delivers events', async () => {
  const t = await setup();
  try {
    const ws = new WebSocket(`ws://127.0.0.1:${t.port}/ws?token=${TOKEN}`);
    const got = new Promise<TeamEvent>((resolve, reject) => {
      ws.on('message', (d) => resolve(JSON.parse(String(d))));
      ws.on('error', reject);
    });
    await new Promise<void>((r) => ws.on('open', () => r()));
    t.emitter.emit('event', { type: 'status', persona: 'bartek', channel: 'dm-bartek', status: 'working' });
    assert.equal((await got).type, 'status');
    ws.close();
  } finally { await t.close(); }
});

test('ws refuses bad token and foreign origin', async () => {
  const t = await setup();
  try {
    const attempt = (url: string, headers: Record<string, string> = {}) => new Promise<number>((resolve) => {
      const ws = new WebSocket(url, { headers });
      ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode ?? 0); ws.terminate(); });
      ws.on('open', () => { resolve(101); ws.close(); });
      ws.on('error', () => {});
    });
    assert.equal(await attempt(`ws://127.0.0.1:${t.port}/ws`), 401);
    assert.equal(await attempt(`ws://127.0.0.1:${t.port}/ws?token=bad`), 401);
    assert.equal(await attempt(`ws://127.0.0.1:${t.port}/ws?token=${TOKEN}`, { origin: 'http://evil.test' }), 403);
  } finally { await t.close(); }
});

test('index gets token injected and static files stay inside uiDir', async () => {
  const ui = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-'));
  fs.writeFileSync(path.join(ui, 'index.html'), '<script>window.T="__TEAM_TOKEN__"</script>');
  fs.writeFileSync(path.join(ui, 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(path.dirname(ui), 'secret.txt'), 'secret');
  const t = await setup(ui);
  try {
    const body = await (await fetch(t.base + '/')).text();
    assert.ok(body.includes(TOKEN));
    assert.ok(!body.includes('__TEAM_TOKEN__'));
    const js = await fetch(t.base + '/app.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') ?? '', /javascript/);
    assert.equal((await fetch(t.base + '/missing.js')).status, 404);
    assert.equal((await fetch(t.base + '/..%2Fsecret.txt')).status, 404);
    assert.equal((await fetch(t.base + '/%2e%2e/secret.txt')).status, 404);
  } finally { await t.close(); }
});

test('no uiDir means 404 for the index', async () => {
  const t = await setup(null);
  try {
    assert.equal((await fetch(t.base + '/')).status, 404);
  } finally { await t.close(); }
});

test('tokens are not interchangeable', async () => {
  const t = await setup();
  try {
    const good = { persona: 'bartek', channel: 'dm-bartek', rule: 'r', why: 'w' };
    assert.equal((await t.call('POST', '/internal/agreements', good, { 'x-team-token': TOKEN })).status, 401);
    assert.equal((await t.call('GET', '/api/personas', undefined, { 'x-team-token': INTERNAL })).status, 401);
    assert.equal((await t.call('POST', '/internal/agreements', good)).status, 201);
    const ws = new WebSocket(`ws://127.0.0.1:${t.port}/ws?token=${INTERNAL}`);
    const code = await new Promise<number>((resolve) => {
      ws.on('unexpected-response', (_q, res) => { resolve(res.statusCode ?? 0); ws.terminate(); });
      ws.on('open', () => { resolve(101); ws.close(); });
      ws.on('error', () => {});
    });
    assert.equal(code, 401);
  } finally { await t.close(); }
});

test('static responses forbid framing', async () => {
  const ui = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-'));
  fs.writeFileSync(path.join(ui, 'index.html'), '__TEAM_TOKEN__');
  fs.writeFileSync(path.join(ui, 'app.js'), '1');
  const t = await setup(ui);
  try {
    for (const p of ['/', '/app.js']) {
      const r = await fetch(t.base + p);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
      assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'");
      await r.text();
    }
  } finally { await t.close(); }
});

// ---- tickets and team messages (real Router, stubbed claude runs) ----

async function setupTeam(gitOverride?: TicketGit, o: { teams?: string; personas?: Persona[] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'http-team-'));
  const p = statePaths(root);
  fs.mkdirSync(p.runDir, { recursive: true });
  fs.mkdirSync(path.join(root, 'personas'));
  fs.writeFileSync(path.join(root, 'personas', 'teams.yml'), o.teams ?? 'teams:\n  - id: qa\n    name: Quality\n');
  const log = new ChannelLog(p.channelsDir);
  const agreements = new AgreementStore(p.memoryDir);
  const approvals = new ApprovalStore(p.approvalsFile);
  const tickets = new TicketStore(p.ticketsFile);
  const emitter = new EventEmitter();
  const hania = { ...realPersonas[0]!, id: 'hania', name: 'Hania', role: 'HR', file: 'hania.md' };
  const rafal = { ...hania, id: 'rafal', name: 'Rafał', role: 'R&D', file: 'rafal.md' };
  const marta = { ...hania, id: 'marta', name: 'Marta', role: 'AI Engineer', file: 'marta.md' };
  const personas = o.personas ?? [...realPersonas, hania, rafal, marta];
  const git: TicketGit = gitOverride ?? {
    create: (id) => {
      const worktree = path.join(root, 'worktrees', id);
      fs.mkdirSync(worktree, { recursive: true });
      return { worktree, branch: `team/${id}`, base: 'develop' };
    },
    openDraftPr: () => Promise.reject(new Error('not used')),
    knownKeys: () => [],
  };
  const { settings, stats } = teamDeps(root);
  const router = new Router({
    personas, log, sessions: new SessionMap(p.sessionsFile), agreements, approvals, tickets, git,
    offers: new OfferStore(p.offersFile), feedback: new FeedbackStore(p.feedbackFile), changes: new ChangeLog(p.memoryDir), ...scoutingDeps(root), pluginsDir: path.join(root, 'plugins'), personasDir: path.join(root, 'personas'),
    specsDir: path.join(root, 'specs'), ticketPrefix: 'GIL', settings, stats, aieCards: new AieCardStore(path.join(root, 'aie-cards.json')),
    gaps: new GapStore(path.join(root, 'gaps.json')), gapCards: new GapCardStore(path.join(root, 'gap-cards.json')),
    runDir: p.runDir, notesFile: p.notesFile, repoRoot: root, interviews: new InterviewStore(path.join(root, 'interviews.json')),
    mcpConfig: (persona, channel) => path.join(p.runDir, `${persona}-${channel}.mcp.json`),
    run: async () => ({ ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }),
    bin: 'claude', contextWindow: 200000, turnTimeoutMs: 60000,
    emit: (e) => emitter.emit('event', e),
  });
  const server: http.Server = createServer({ token: TOKEN, internalToken: INTERNAL, personas, log, agreements, approvals, router, tickets, runs: new RunStore(RUNS_FIXTURES), changes: new ChangeLog(p.memoryDir), personasDir: PERSONAS_DIR, uiDir: null, emitter, settings, stats });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + url, {
      method,
      headers: { 'x-team-token': url.startsWith('/internal/') ? INTERNAL : TOKEN, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const open = async (persona = 'piotr', title = 'A ticket') => (await (await call('POST', '/internal/tickets', { persona, title })).json()) as { id: string; key: string };
  return { call, log, tickets, approvals, router, emitter, open, root, settings, stats, personas, close: async () => { await router.idle(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); } };
}

test('lists tickets', async () => {
  const t = await setupTeam();
  try {
    assert.deepEqual(await (await t.call('GET', '/api/tickets')).json(), []);
    const ticket = await t.open();
    const list = await (await t.call('GET', '/api/tickets')).json() as { id: string }[];
    assert.deepEqual(list.map((x) => x.id), [ticket.id]);
  } finally { await t.close(); }
});

test('ticket channel messages are served, unknown ids 404', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    t.log.append({ channel: ticket.id, author: 'piotr', kind: 'text', text: 'hello' });
    const ok = await t.call('GET', `/api/channels/${ticket.id}/messages`);
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as Message[]).length, 1);
    for (const id of ['gil-999', 'dm-nobody', '..%2Fx', 'x']) {
      assert.equal((await t.call('GET', `/api/channels/${id}/messages`)).status, 404, id);
      assert.equal((await t.call('POST', `/api/channels/${id}/messages`, { text: 'hi' })).status, 404, id);
    }
  } finally { await t.close(); }
});

test('posting to a ticket channel validates replyTo and refuses the turn-cap card', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    const q = t.log.append({ channel: ticket.id, author: 'piotr', kind: 'team', type: 'question', to: 'you', blocking: true, text: 'which?' });
    const cap = t.log.append({ channel: ticket.id, author: 'system', kind: 'team', type: 'question', to: 'you', blocking: true, text: 'cap reached' });
    const post = (body: unknown) => t.call('POST', `/api/channels/${ticket.id}/messages`, body);
    assert.equal((await post({ text: 'x', replyTo: 'nope' })).status, 400);
    assert.equal((await post({ text: 'x', replyTo: '0'.repeat(36) })).status, 400);
    const capRes = await post({ text: 'x', replyTo: cap.id });
    assert.equal(capRes.status, 400);
    assert.equal(((await capRes.json()) as { error: string }).error, 'use continue or stop for the turn cap');
    const ok = await post({ text: 'the first', replyTo: q.id });
    assert.equal(ok.status, 202);
    assert.equal(((await ok.json()) as Message).replyTo, q.id);
  } finally { await t.close(); }
});

test('internal message rejects invalid input', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    const before = t.log.list(ticket.id).length;
    const post = (body: unknown) => t.call('POST', '/internal/messages', body);
    assert.equal((await post({ persona: 'nobody', channel: ticket.id, message: { type: 'status', text: 'x' } })).status, 400);
    assert.equal((await post({ persona: 'piotr', channel: 'gil-999', message: { type: 'status', text: 'x' } })).status, 400);
    const words = await post({ persona: 'piotr', channel: ticket.id, message: { type: 'status', text: 'word '.repeat(200) } });
    assert.equal(words.status, 400);
    assert.match(((await words.json()) as { error: string }).error, /150/);
    assert.equal((await post({ persona: 'ola', channel: ticket.id, message: { type: 'status', text: 'x' } })).status, 403);
    assert.equal(t.log.list(ticket.id).length, before);
    const ok = await post({ persona: 'piotr', channel: ticket.id, message: { type: 'status', text: 'on it' } });
    assert.equal(ok.status, 201);
    const body = await ok.json() as { message: Message; escalated: boolean };
    assert.equal(body.message.text, 'on it');
    assert.equal(body.escalated, false);
  } finally { await t.close(); }
});

test('read_channel refuses non-member', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    t.log.append({ channel: ticket.id, author: 'piotr', kind: 'text', text: 'one' });
    t.log.append({ channel: ticket.id, author: 'piotr', kind: 'activity', text: 'noise' });
    t.log.append({ channel: ticket.id, author: 'piotr', kind: 'text', text: 'two' });
    const get = (persona: string, channel: string, extra = '') => t.call('GET', `/internal/channels/${channel}?persona=${persona}${extra}`);
    const denied = await get('ola', ticket.id);
    assert.equal(denied.status, 403);
    assert.equal(((await denied.json()) as { error: string }).error, 'not a member');
    assert.equal((await get('ola', 'dm-piotr')).status, 403);
    assert.equal((await get('ola', 'dm-ola')).status, 200);
    const mine = await (await get('piotr', ticket.id)).json() as Message[];
    assert.deepEqual(mine.map((m) => m.text), ['one', 'two']);
    const last = await (await get('piotr', ticket.id, '&limit=1')).json() as Message[];
    assert.deepEqual(last.map((m) => m.text), ['two']);
    assert.equal((await get('piotr', ticket.id, '&limit=0')).status, 400);
    assert.equal((await get('nobody', ticket.id)).status, 400);
    assert.equal((await get('piotr', 'gil-999')).status, 404);
  } finally { await t.close(); }
});

test('open questions endpoint excludes answered ones', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    const ask = (text: string) => t.log.append({ channel: ticket.id, author: 'piotr', kind: 'team', type: 'question', to: 'you', blocking: true, text });
    const answered = ask('answered');
    const open = ask('still open');
    t.log.append({ channel: ticket.id, author: 'you', kind: 'text', text: 'yes', replyTo: answered.id });
    // A system line pointing at a persona's question does not close it.
    t.log.append({ channel: ticket.id, author: 'system', kind: 'status', text: 'noted', replyTo: open.id });
    t.log.append({ channel: ticket.id, author: 'piotr', kind: 'team', type: 'question', to: 'ola', blocking: false, text: 'to a persona' });
    const r = await t.call('GET', '/api/questions?status=open');
    assert.equal(r.status, 200);
    assert.deepEqual(((await r.json()) as Message[]).map((m) => m.text), [open.text]);
    assert.equal((await t.call('GET', '/api/questions')).status, 400);
  } finally { await t.close(); }
});

test('cap: stop from open or stopped-by-cap, continue only when stopped', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    const cap = (id: string, action: unknown) => t.call('POST', `/api/tickets/${id}/cap`, { action });
    assert.equal((await cap(ticket.id, 'continue')).status, 409);
    assert.equal((await cap(ticket.id, 'later')).status, 400);
    assert.equal((await cap('gil-999', 'continue')).status, 404);
    // Stop works on an open ticket; a second stop is a conflict; continue works on any stopped ticket.
    const stop = await cap(ticket.id, 'stop');
    assert.equal(stop.status, 200);
    assert.equal(((await stop.json()) as { status: string }).status, 'stopped');
    assert.equal((await cap(ticket.id, 'stop')).status, 409);
    const r = await cap(ticket.id, 'continue');
    assert.equal(r.status, 200);
    const body = await r.json() as { status: string; turnCap: number };
    assert.equal(body.status, 'open');
    assert.equal(body.turnCap, 90);
  } finally { await t.close(); }
});

test('gate API approves, rejects bad actions, 404s unknown tickets', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    const gate = (id: string, action: unknown) => t.call('POST', `/api/tickets/${id}/gate`, { action });
    assert.equal((await gate('gil-999', 'approve')).status, 404);
    assert.equal((await gate(ticket.id, 'later')).status, 400);
    assert.equal((await gate(ticket.id, 'approve')).status, 409);
    const ready = await t.call('POST', '/internal/messages', { persona: 'piotr', channel: ticket.id, message: { type: 'status', text: 'Ready for the spec gate.' } });
    assert.equal(ready.status, 201);
    const card = t.log.list(ticket.id).find((m) => m.card === 'gate')!;
    // A reply to the gate card is accepted; a reply to a cap card is still refused.
    const reply = await t.call('POST', `/api/channels/${ticket.id}/messages`, { text: 'change it', replyTo: card.id });
    assert.equal(reply.status, 202);
    assert.equal(t.tickets.get(ticket.id)!.status, 'open');
    assert.equal((await gate(ticket.id, 'approve')).status, 409);
    await t.call('POST', '/internal/messages', { persona: 'piotr', channel: ticket.id, message: { type: 'status', text: 'Ready for the spec gate again.' } });
    const r = await gate(ticket.id, 'approve');
    assert.equal(r.status, 200);
    const body = await r.json() as { gate: string; status: string };
    assert.equal(body.gate, 'approved');
    assert.equal(body.status, 'open');
  } finally { await t.close(); }
});

test('internal tickets is PM only', async () => {
  const t = await setupTeam();
  try {
    assert.equal((await t.call('POST', '/internal/tickets', { persona: 'ola', title: 'x' })).status, 403);
    assert.equal((await t.call('POST', '/internal/tickets', { persona: 'nobody', title: 'x' })).status, 400);
    assert.equal((await t.call('POST', '/internal/tickets', { persona: 'piotr', title: '' })).status, 400);
    assert.equal((await t.call('POST', '/internal/tickets', { persona: 'piotr', title: 'x'.repeat(121) })).status, 400);
    const r = await t.call('POST', '/internal/tickets', { persona: 'piotr', title: 'Real one' });
    assert.equal(r.status, 201);
    const ticket = await r.json() as { key: string; members: string[] };
    assert.equal(ticket.key, 'GIL-001');
    assert.deepEqual(ticket.members, ['piotr']);
    assert.deepEqual(t.tickets.list().map((x) => x.key), ['GIL-001']);
  } finally { await t.close(); }
});

test('new routes demand the right token', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    const api = await t.call('GET', '/api/tickets', undefined, { 'x-team-token': INTERNAL });
    assert.equal(api.status, 401);
    const internal = await t.call('GET', `/internal/channels/${ticket.id}?persona=piotr`, undefined, { 'x-team-token': TOKEN });
    assert.equal(internal.status, 401);
    const missing = await fetch(`${(await t.call('GET', '/api/tickets')).url}`.replace('/api/tickets', '/internal/tickets'), { method: 'POST' });
    assert.equal(missing.status, 401);
  } finally { await t.close(); }
});

test('open ticket returns 409 on a git error', async () => {
  const t = await setupTeam({
    create: () => { throw new GitError('fatal: a branch named team/gil-001 already exists'); },
    openDraftPr: () => Promise.reject(new Error('not used')),
    knownKeys: () => [],
  });
  try {
    const r = await t.call('POST', '/internal/tickets', { persona: 'piotr', title: 'x' });
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { error: string }).error, /already exists/);
    assert.deepEqual(t.tickets.list(), []);
  } finally { await t.close(); }
});

test('internal ticket-title renames from the ticket channel, PM only', async () => {
  const t = await setupTeam();
  try {
    const a = await t.open();
    const title = (persona: string, channel: string, x: unknown) => t.call('POST', '/internal/ticket-title', { persona, channel, title: x });
    assert.equal((await title('nobody', a.id, 'New')).status, 400);
    assert.equal((await title('piotr', 'dm-piotr', 'New')).status, 400);
    assert.equal((await title('piotr', a.id, '')).status, 400);
    assert.equal((await title('piotr', a.id, 'x'.repeat(121))).status, 400);
    assert.equal((await title('ola', a.id, 'New')).status, 403);
    const r = await title('piotr', a.id, 'New goal');
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { title: string }).title, 'New goal');
    assert.equal(t.tickets.get(a.id)!.title, 'New goal');
  } finally { await t.close(); }
});

test('internal files and the overlap API', async () => {
  const t = await setupTeam();
  try {
    const a = await t.open();
    const b = await t.open();
    for (const x of [a, b]) { t.tickets.addMember(x.id, 'bartek'); t.tickets.approveGate(x.id); }
    const files = (persona: string, channel: string, f: unknown) => t.call('POST', '/internal/files', { persona, channel, files: f });
    assert.equal((await files('nobody', a.id, ['x'])).status, 400);
    assert.equal((await files('bartek', 'gil-999', ['x'])).status, 400);
    assert.equal((await files('bartek', a.id, ['../x'])).status, 400);
    assert.equal((await files('ola', a.id, ['x'])).status, 403);
    const first = await files('bartek', a.id, ['src/a.cs']);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, held: false, overlap: [], key: a.key });
    const second = await files('bartek', b.id, ['src/']);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { ok: true, held: true, overlap: [{ ticket: a.key, files: ['src/a.cs'] }], key: b.key });

    const overlap = (id: string, action: unknown) => t.call('POST', `/api/tickets/${id}/overlap`, { action });
    assert.equal((await overlap('gil-999', 'parallel')).status, 404);
    assert.equal((await overlap(b.id, 'later')).status, 400);
    assert.equal((await overlap(a.id, 'parallel')).status, 409);
    // A plain reply to the overlap card must use the overlap API.
    const card = t.log.list(b.id).find((m) => m.card === 'overlap')!;
    assert.equal((await t.call('POST', `/api/channels/${b.id}/messages`, { text: 'ok', replyTo: card.id })).status, 400);
    const r = await overlap(b.id, 'parallel');
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { status: string }).status, 'open');
    assert.equal((await overlap(b.id, 'parallel')).status, 409);
  } finally { await t.close(); }
});

test('internal pr: status mapping and success', async () => {
  const worktrees: string[] = [];
  const t = await setupTeam({
    create: (id) => ({ worktree: `/w/${id}`, branch: `team/${id}`, base: 'develop' }),
    knownKeys: () => [],
    openDraftPr: async (o) => {
      worktrees.push(o.worktree);
      if (o.body.startsWith('fail')) throw new GitError('gh: not logged in');
      return 'https://github.com/o/r/pull/7';
    },
  });
  try {
    const a = await t.open();
    const pr = (persona: string, channel: string, body: unknown) => t.call('POST', '/internal/pr', { persona, channel, body });
    assert.equal((await pr('nobody', a.id, 'x')).status, 400);
    assert.equal((await pr('piotr', 'gil-999', 'x')).status, 400);
    assert.equal((await pr('piotr', a.id, 'x')).status, 403);
    t.tickets.approveGate(a.id);
    assert.equal((await pr('ola', a.id, 'x')).status, 403);
    assert.equal((await pr('piotr', a.id, '')).status, 400);
    const failed = await pr('piotr', a.id, 'fail please');
    assert.equal(failed.status, 409);
    assert.deepEqual(await failed.json(), { error: 'gh: not logged in' });
    const ok = await pr('piotr', a.id, 'Adds wrapping.');
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { url: 'https://github.com/o/r/pull/7' });
    assert.equal(t.tickets.get(a.id)!.pr, 'https://github.com/o/r/pull/7');
    assert.equal((await pr('piotr', a.id, 'again')).status, 409);
    assert.deepEqual(worktrees, [`/w/${a.id}`, `/w/${a.id}`]);
  } finally { await t.close(); }
});

test('approvals API lists pending, decides once', async () => {
  const t = await setup();
  try {
    const events: TeamEvent[] = [];
    t.emitter.on('event', (e: TeamEvent) => events.push(e));
    const ask = { persona: 'bartek', channel: 'dm-bartek', tool: 'Bash(npm test:*)', why: 'run tests' };
    const r = await t.call('POST', '/internal/approvals', ask);
    assert.equal(r.status, 201);
    assert.deepEqual(events.map((e) => e.type).sort(), ['approval', 'message']);
    const msgs = await (await t.call('GET', '/api/channels/dm-bartek/messages')).json() as Message[];
    const card = msgs.find((m) => m.kind === 'approval')!;
    assert.equal(card.text, 'Bash(npm test:*)');
    assert.equal(card.why, 'run tests');
    assert.equal(card.author, 'bartek');
    const pending = await (await t.call('GET', '/api/approvals?status=pending')).json() as { id: string }[];
    assert.equal(pending.length, 1);
    assert.equal(card.approvalId, pending[0].id);
    assert.equal((await t.call('GET', '/api/approvals?status=all')).status, 400);
    assert.equal((await t.call('GET', '/api/approvals')).status, 400);

    const id = pending[0].id;
    assert.equal((await t.call('POST', `/api/approvals/${id}`, { decision: 'maybe' })).status, 400);
    const ok = await t.call('POST', `/api/approvals/${id}`, { decision: 'approved' });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { status: string }).status, 'approved');
    assert.deepEqual(t.notedApprovals, [{ status: 'approved', tool: 'Bash(npm test:*)' }]);
    assert.ok(events.some((e) => e.type === 'approval' && e.approval.status === 'approved'));
    assert.equal((await t.call('POST', `/api/approvals/${id}`, { decision: 'denied' })).status, 409);
    assert.equal((await t.call('POST', `/api/approvals/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, { decision: 'approved' })).status, 404);
    assert.equal((await t.call('POST', '/api/approvals/not-a-uuid', { decision: 'approved' })).status, 404);
    assert.deepEqual(await (await t.call('GET', '/api/approvals?status=pending')).json(), []);
  } finally { await t.close(); }
});

test('request_approval rejects malformed tool strings and foreign channels', async () => {
  const t = await setup();
  try {
    for (const tool of ['Bash(x)\nRead', 'mcp__team__open_ticket', 'bash(x)', '', 5]) {
      const r = await t.call('POST', '/internal/approvals', { persona: 'bartek', channel: 'dm-bartek', tool, why: 'w' });
      assert.equal(r.status, 400, String(tool));
    }
    const outside = await t.call('POST', '/internal/approvals', { persona: 'bartek', channel: 'dm-bartek', tool: 'Edit(~/.ssh/**)', why: 'w' });
    assert.equal(outside.status, 400);
    assert.match(await outside.text(), /file patterns must be repo-relative/);
    assert.equal((await t.call('POST', '/internal/approvals', { persona: 'bartek', channel: 'dm-bartek', tool: 'Read', why: 'a\nb' })).status, 400);
    assert.equal((await t.call('POST', '/internal/approvals', { persona: 'nobody', channel: 'dm-bartek', tool: 'Read', why: 'w' })).status, 400);
    assert.equal((await t.call('POST', '/internal/approvals', { persona: 'bartek', channel: 'dm-kasia', tool: 'Read', why: 'w' })).status, 403);
    assert.equal((await t.call('POST', '/internal/approvals', { persona: 'bartek', channel: 'gil-099', tool: 'Read', why: 'w' })).status, 403);
    assert.deepEqual(t.approvals.pending(), []);
  } finally { await t.close(); }
});

test('direct-tasks route validates and notes to the PM', async () => {
  const t = await setupTeam();
  try {
    const ask = (b: object) => t.call('POST', '/internal/direct-tasks', b);
    const ok = await ask({ persona: 'bartek', channel: 'dm-bartek', summary: 'fix it' });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { noted: true });
    const msgs = await (await t.call('GET', '/api/channels/dm-piotr/messages')).json() as Message[];
    assert.ok(msgs.some((m) => m.kind === 'status' && m.text === 'Bartek took a direct task from you: fix it'));
    assert.equal((await ask({ persona: 'nobody', channel: 'dm-bartek', summary: 'x' })).status, 400);
    assert.equal((await ask({ persona: 'bartek', channel: 'dm-kasia', summary: 'x' })).status, 403);
    assert.equal((await ask({ persona: 'bartek', channel: 'dm-bartek', summary: 'a\nb' })).status, 400);
    assert.equal((await ask({ persona: 'bartek', channel: 'dm-bartek', summary: '' })).status, 400);
    assert.equal((await ask({ persona: 'piotr', channel: 'dm-piotr', summary: 'x' })).status, 403);
  } finally { await t.close(); }
});

test('request_approval refuses every grant to a persona that reads the web', async () => {
  const t = await setup();
  try {
    const r = await t.call('POST', '/internal/approvals', { persona: 'rafal', channel: 'dm-rafal', tool: 'Read', why: 'read the skills' });
    assert.equal(r.status, 400);
    assert.deepEqual(await r.json(), { error: 'Rafał reads the web and gets no other tools' });
    assert.equal(t.approvals.pending().length, 0);
  } finally { await t.close(); }
});

test('request_approval accepts a ticket the persona is a member of, refuses one it is not', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open('piotr');
    const ask = (persona: string) => t.call('POST', '/internal/approvals', { persona, channel: ticket.id, tool: 'Read', why: 'w' });
    assert.equal((await ask('piotr')).status, 201);
    assert.equal((await ask('bartek')).status, 403);
    assert.equal(t.approvals.pending().length, 1);
  } finally { await t.close(); }
});

test('request_approval refuses unsafe tools and de-duplicates pending requests', async () => {
  const t = await setup();
  try {
    const ask = (tool: string, why = 'w') => t.call('POST', '/internal/approvals', { persona: 'bartek', channel: 'dm-bartek', tool, why });
    for (const tool of ['WebFetch', 'WebSearch', 'Bash', 'Bash(gh pr create:*)', 'Bash(git push:*)', 'Bash(curl:*)', 'Read(\u202Ex)']) {
      assert.equal((await ask(tool)).status, 400, tool);
    }
    assert.equal((await ask('Read', 'a\nb')).status, 400);
    assert.equal(t.approvals.pending().length, 0);
    const first = await ask('Bash(npm test:*)');
    assert.equal(first.status, 201);
    const again = await ask('Bash(npm test:*)', 'other reason');
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as { id: string }).id, ((await first.json()) as { id: string }).id);
    assert.equal(t.approvals.pending().length, 1);
    const msgs = await (await t.call('GET', '/api/channels/dm-bartek/messages')).json() as Message[];
    assert.equal(msgs.filter((m) => m.kind === 'approval').length, 1);
  } finally { await t.close(); }
});

test('the internal token cannot decide an approval', async () => {
  const t = await setup();
  try {
    const a = t.approvals.request({ persona: 'bartek', channel: 'dm-bartek', tool: 'Read', why: 'w' });
    const r = await t.call('POST', `/api/approvals/${a.id}`, { decision: 'approved' }, { 'x-team-token': INTERNAL });
    assert.equal(r.status, 401);
    assert.equal(t.approvals.pending().length, 1);
  } finally { await t.close(); }
});

test('runs API lists a ticket\'s runs and returns one run', async () => {
  const t = await setup();
  try {
    const list = await (await t.call('GET', '/api/runs?ticket=GIL-010')).json() as { runId: string }[];
    assert.deepEqual(list.map((r) => r.runId), ['run-new', 'run-old']);
    const one = await t.call('GET', '/api/runs/run-new');
    assert.equal(one.status, 200);
    assert.equal(((await one.json()) as { agentList: unknown[] }).agentList.length, 3);
  } finally { await t.close(); }
});

test('run ids with path characters and unknown ids give 404 over HTTP', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('GET', '/api/runs/..%2Fx')).status, 404);
    assert.equal((await t.call('GET', '/api/runs/no-such-run')).status, 404);
  } finally { await t.close(); }
});

test('runs API validates the ticket key', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('GET', '/api/runs?ticket=gil-1')).status, 400);
    assert.equal((await t.call('GET', '/api/runs')).status, 400);
  } finally { await t.close(); }
});

function personaCopy(): { personas: Persona[]; personasDir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-personas-'));
  for (const f of fs.readdirSync(PERSONAS_DIR)) fs.copyFileSync(path.join(PERSONAS_DIR, f), path.join(dir, f));
  return { personas: loadPersonas(dir), personasDir: dir };
}

test('PATCH persona emits a persona event and logs the change', async () => {
  const own = personaCopy();
  const t = await setup(null, own);
  try {
    const events: TeamEvent[] = [];
    t.emitter.on('event', (e: TeamEvent) => events.push(e));
    const r = await t.call('PATCH', '/api/personas/ada', { effort: 'low', traits: { turnsPerTask: 33 } });
    assert.equal(r.status, 200);
    const view = await r.json() as Record<string, any>;
    assert.equal(view.effort, 'low');
    assert.equal(view.traits.turnsPerTask, 33);
    assert.equal(view.channel, 'dm-ada');
    assert.equal('file' in view, false);
    const ev = events.find((e) => e.type === 'persona');
    assert.ok(ev && ev.type === 'persona' && ev.persona.id === 'ada' && ev.persona.effort === 'low');
    const log = await (await t.call('GET', '/api/personas/ada/changes')).json() as Change[];
    assert.deepEqual(log.map((c) => [c.field, c.from, c.to]).sort(), [['effort', 'high', 'low'], ['traits.turnsPerTask', '20', '33']]);
    assert.match(fs.readFileSync(path.join(own.personasDir, 'ada.md'), 'utf8'), /effort: low/);
    // GET /api/personas reflects the edit
    const all = await (await t.call('GET', '/api/personas')).json() as { id: string; effort: string }[];
    assert.equal(all.find((x) => x.id === 'ada')!.effort, 'low');
    // an edit that changes nothing logs nothing and emits nothing
    events.length = 0;
    assert.equal((await t.call('PATCH', '/api/personas/ada', { effort: 'low' })).status, 200);
    assert.equal(events.length, 0);
    assert.equal(((await (await t.call('GET', '/api/personas/ada/changes')).json()) as Change[]).length, 2);
  } finally { await t.close(); }
});

test('PATCH persona: unknown persona is 404, changes of an unknown persona are 404', async () => {
  const t = await setup(null, personaCopy());
  try {
    assert.equal((await t.call('PATCH', '/api/personas/nobody', { effort: 'low' })).status, 404);
    assert.equal((await t.call('GET', '/api/personas/nobody/changes')).status, 404);
  } finally { await t.close(); }
});

test('invalid edit changes nothing', async () => {
  const own = personaCopy();
  const t = await setup(null, own);
  try {
    const file = path.join(own.personasDir, 'ada.md');
    const before = fs.readFileSync(file, 'utf8');
    const snapshot = JSON.stringify(own.personas.find((p) => p.id === 'ada'));
    const events: TeamEvent[] = [];
    t.emitter.on('event', (e: TeamEvent) => events.push(e));
    for (const bad of [{ effort: 'ultra' }, { traits: { turnsPerTask: 0 } }, { traits: { maxActiveTickets: 21 } }, { traits: { speed: 1 } }, { model: 'gpt' }, {}, []]) {
      const r = await t.call('PATCH', '/api/personas/ada', bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    assert.equal((await t.call('PATCH', '/api/personas/ada', '{nope')).status, 400);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(JSON.stringify(own.personas.find((p) => p.id === 'ada')), snapshot);
    assert.deepEqual(await (await t.call('GET', '/api/personas/ada/changes')).json(), []);
    assert.equal(events.length, 0);
  } finally { await t.close(); }
});

test('PATCH persona: unknown prototype key is 400, an unsupported file layout is 422', async () => {
  const own = personaCopy();
  const file = path.join(own.personasDir, 'ada.md');
  const t = await setup(null, own);
  try {
    const r = await t.call('PATCH', '/api/personas/ada', { traits: { constructor: 'x' } });
    assert.equal(r.status, 400);
    assert.deepEqual(await r.json(), { error: 'unknown field: traits.constructor' });
    const flow = fs.readFileSync(file, 'utf8').replace(/traits:\r?\n(  .*\r?\n)+/, 'traits: { plan: none, selfReview: none, tests: gates, asksWhen: blocked, turnsPerTask: 20, maxActiveTickets: 5 }\n');
    fs.writeFileSync(file, flow);
    const own2 = own.personas.find((p) => p.id === 'ada')!;
    assert.equal(own2.traits.plan, 'none');
    const bad = await t.call('PATCH', '/api/personas/ada', { traits: { plan: 'per-unit' } });
    assert.equal(bad.status, 422);
    assert.match(((await bad.json()) as { error: string }).error, /cannot edit traits\.plan: the persona file uses a layout this editor does not support/);
    assert.equal(fs.readFileSync(file, 'utf8'), flow);
  } finally { await t.close(); }
});

test('list_skills is HR-only and searches the catalog', async () => {
  const t = await setupTeam();
  try {
    const skill = path.join(t.root, '.claude', 'skills', 'alpha-check', 'SKILL.md');
    fs.mkdirSync(path.dirname(skill), { recursive: true });
    fs.writeFileSync(skill, '---\nname: alpha-check\ndescription: "Checks alpha things."\n---\nbody\n');
    const get = (q: string, persona = 'hania') => t.call('GET', `/internal/skills?persona=${persona}&q=${encodeURIComponent(q)}`);
    assert.equal((await get('alpha', 'bartek')).status, 403);
    assert.equal((await get('alpha', 'nobody')).status, 400);
    const r = await get('alpha');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), [{ name: 'alpha-check', kind: 'skill', source: 'repo', description: 'Checks alpha things.' }]);
    assert.deepEqual(await (await get('zzz-nothing')).json(), []);
  } finally { await t.close(); }
});

/** Posts a 2-candidate QA offer as Hania and returns its group id. */
function offerMaker(t: Awaited<ReturnType<typeof setupTeam>>) {
  const traits = { plan: 'none', selfReview: 'checklist', tests: 'edge-cases', asksWhen: 'blocked', turnsPerTask: 30, maxActiveTickets: 5 };
  const cand = (id: string, name: string, use: string) => ({
    draft: {
      id, name, role: 'QA', model: 'sonnet', effort: 'medium', team: 'qa', tools: ['Read'], uses: [use], traits,
      compactFocus: { keep: ['a'], drop: ['b'] }, character: 'c', duties: 'Reviews. Handoff contract: to PM, verdict.',
    },
    pitch: 'p', reasons: { [use]: 'needed' },
  });
  return async (a: string, b: string): Promise<string> => {
    const r = await t.call('POST', '/internal/offers', { persona: 'hania', channel: 'dm-hania', candidates: [cand(a, 'Zosia', 'u-one'), cand(b, 'Basia', 'u-two')] });
    assert.equal(r.status, 201);
    return ((await r.json()) as { group: { id: string } }).group.id;
  };
}

test('internal offers keep HR\'s brief', async () => {
  const t = await setupTeam();
  try {
    const traits = { plan: 'none', selfReview: 'checklist', tests: 'edge-cases', asksWhen: 'blocked', turnsPerTask: 30, maxActiveTickets: 5 };
    const cand = (id: string, name: string, use: string) => ({
      draft: {
        id, name, role: 'QA', model: 'sonnet', effort: 'medium', team: 'qa', tools: ['Read'], uses: [use], traits,
        compactFocus: { keep: ['a'], drop: ['b'] }, character: 'c', duties: 'Reviews. Handoff contract: to PM, verdict.',
      },
      pitch: 'p', reasons: { [use]: 'needed' },
    });
    const r = await t.call('POST', '/internal/offers', {
      persona: 'hania', channel: 'dm-hania', brief: 'Gates replace review.', candidates: [cand('qa-two', 'Zosia', 'u-one'), cand('qa-three', 'Basia', 'u-two')],
    });
    assert.equal(r.status, 201);
    assert.equal(((await r.json()) as { group: { brief?: string } }).group.brief, 'Gates replace review.');
  } finally {
    await t.close();
  }
});

test('internal offers are HR-only and post one card', async () => {
  const t = await setupTeam();
  try {
    const traits = { plan: 'none', selfReview: 'checklist', tests: 'edge-cases', asksWhen: 'blocked', turnsPerTask: 30, maxActiveTickets: 5 };
    const cand = (id: string, name: string, use: string) => ({
      draft: {
        id, name, role: 'QA', model: 'sonnet', effort: 'medium', team: 'qa', tools: ['Read'], uses: [use], traits,
        compactFocus: { keep: ['a'], drop: ['b'] }, character: 'c', duties: 'Reviews. Handoff contract: to PM, verdict.',
      },
      pitch: 'p', reasons: { [use]: 'needed' },
    });
    const candidates = [cand('qa-two', 'Zosia', 'u-one'), cand('qa-three', 'Basia', 'u-two')];
    const post = (persona: string, channel: string, body: unknown = candidates) => t.call('POST', '/internal/offers', { persona, channel, candidates: body });
    assert.equal((await post('nobody', 'dm-hania')).status, 400);
    assert.equal((await post('bartek', 'dm-bartek')).status, 403);
    assert.equal((await post('hania', 'dm-bartek')).status, 403);
    const bad = await post('hania', 'dm-hania', []);
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /needs 2-3 candidates/);
    const ok = await post('hania', 'dm-hania');
    assert.equal(ok.status, 201);
    const body = await ok.json() as { group: { id: string; candidates: unknown[] } };
    assert.equal(body.group.candidates.length, 2);
    assert.equal(t.log.list('dm-hania').at(-1)!.offerGroup, body.group.id);
  } finally { await t.close(); }
});

test('offers API lists pending, opens interviews, refuses hire, discards, 404s and 409s', async () => {
  const t = await setupTeam();
  try {
    const make = offerMaker(t);
    const id = await make('qa-two', 'qa-three');
    assert.equal((await t.call('GET', '/api/offers')).status, 400);
    const list = await (await t.call('GET', '/api/offers?status=pending')).json() as { id: string }[];
    assert.deepEqual(list.map((g) => g.id), [id]);

    const post = (gid: string, body: unknown) => t.call('POST', `/api/offers/${gid}`, body);
    const nope = await post(id, { action: 'nope' });
    assert.equal(nope.status, 400);
    assert.match(((await nope.json()) as { error: string }).error, /action must be interview or discard/);
    const hire = await post(id, { action: 'hire', candidate: 'qa-two' });
    assert.equal(hire.status, 400);
    assert.match(((await hire.json()) as { error: string }).error, /hire from the interview/);
    assert.equal((await post('00000000-0000-0000-0000-000000000000', { action: 'discard' })).status, 404);
    assert.equal((await post('not-an-id', { action: 'discard' })).status, 404);
    assert.equal((await post('00000000-0000-0000-0000-000000000000', { action: 'interview' })).status, 404);

    const opened = await post(id, { action: 'interview' });
    assert.equal(opened.status, 200);
    assert.equal(((await opened.json()) as { id: string }).id, 'iv-001');
    assert.equal(((await (await post(id, { action: 'interview' })).json()) as { id: string }).id, 'iv-001');

    const gone = await post(id, { action: 'discard' });
    assert.equal(gone.status, 200);
    assert.equal(((await gone.json()) as { status: string }).status, 'discarded');
    assert.equal((await post(id, { action: 'discard' })).status, 409);
    assert.equal((await post(id, { action: 'interview' })).status, 200);
    const id2 = await make('qa-four', 'qa-five');
    await post(id2, { action: 'discard' });
    assert.equal((await post(id2, { action: 'interview' })).status, 409);
  } finally { await t.close(); }
});

test('interview messages need a candidate and the channel is readable', async () => {
  const t = await setupTeam();
  try {
    const id = await offerMaker(t)('qa-two', 'qa-three');
    await t.call('POST', `/api/offers/${id}`, { action: 'interview' });
    assert.equal((await t.call('POST', '/api/channels/iv-001/messages', { text: 'hi' })).status, 400);
    assert.equal((await t.call('POST', '/api/channels/iv-001/messages', { text: 'hi', candidate: 'qa-two' })).status, 202);
    const log = await t.call('GET', '/api/channels/iv-001/messages');
    assert.equal(log.status, 200);
    assert.ok(((await log.json()) as { candidate?: string }[]).some((m) => m.candidate === 'qa-two'));
    assert.equal((await t.call('GET', '/api/channels/iv-999/messages')).status, 404);
    const all = await (await t.call('GET', '/api/interviews')).json() as { id: string }[];
    assert.deepEqual(all.map((r) => r.id), ['iv-001']);
  } finally { await t.close(); }
});

test('interview hire and reject over HTTP', async () => {
  const t = await setupTeam();
  try {
    const id = await offerMaker(t)('qa-two', 'qa-three');
    await t.call('POST', `/api/offers/${id}`, { action: 'interview' });
    const post = (rid: string, body: unknown) => t.call('POST', `/api/interviews/${rid}`, body);
    assert.equal((await post('iv-009', { action: 'reject', candidate: 'qa-two' })).status, 404);
    assert.equal((await post('iv-001', { action: 'nope', candidate: 'qa-two' })).status, 400);
    assert.equal((await post('iv-001', { action: 'reject' })).status, 400);
    assert.equal((await post('iv-001', { action: 'reject', candidate: 'qa-two', reason: 'a\nb' })).status, 400);
    const rejected = await post('iv-001', { action: 'reject', candidate: 'qa-two', reason: 'too slow' });
    assert.equal(rejected.status, 200);
    assert.equal(((await rejected.json()) as { candidates: { status: string }[] }).candidates[0]!.status, 'rejected');
    assert.equal((await post('iv-001', { action: 'reject', candidate: 'qa-two' })).status, 409);
    const hired = await post('iv-001', { action: 'hire', candidate: 'qa-three' });
    assert.equal(hired.status, 200);
    const view = await hired.json() as Record<string, unknown>;
    assert.equal(view.id, 'qa-three');
    assert.equal(view.channel, 'dm-qa-three');
    assert.equal('file' in view, false);
    assert.equal(fs.existsSync(path.join(t.root, 'personas', 'qa-three.md')), true);
    assert.deepEqual(await (await t.call('GET', '/api/offers?status=pending')).json(), []);
  } finally { await t.close(); }
});

// ---- feedback sessions (slice 4b) ----

test('feedback API starts, lists and rejects sessions', async () => {
  const t = await setupTeam();
  try {
    assert.deepEqual(await (await t.call('GET', '/api/feedback')).json(), []);
    for (const text of ['', '   ', 'x'.repeat(1001), 5]) {
      assert.equal((await t.call('POST', '/api/feedback', { persona: 'bartek', text })).status, 400, String(text).slice(0, 5));
    }
    assert.equal((await t.call('POST', '/api/feedback', { persona: 'nobody', text: 'hi' })).status, 404);
    const ok = await t.call('POST', '/api/feedback', { persona: 'bartek', text: 'He skipped the review.' });
    assert.equal(ok.status, 201);
    const session = await ok.json() as { id: string; hr: string; persona: string };
    assert.deepEqual([session.id, session.hr, session.persona], ['fb-001', 'hania', 'bartek']);
    assert.equal((await t.call('POST', '/api/feedback', { persona: 'bartek', text: 'again' })).status, 409);
    assert.equal((await t.call('POST', '/api/feedback', { persona: 'hania', text: 'about HR' })).status, 409);
    assert.deepEqual(((await (await t.call('GET', '/api/feedback')).json()) as { id: string }[]).map((s) => s.id), ['fb-001']);

    // The session channel is served and takes developer messages while open.
    const msgs = await (await t.call('GET', '/api/channels/fb-001/messages')).json() as Message[];
    assert.equal(msgs[0]!.text, 'He skipped the review.');
    assert.equal((await t.call('POST', '/api/channels/fb-001/messages', { text: 'more' })).status, 202);
    assert.equal((await t.call('GET', '/api/channels/fb-999/messages')).status, 404);
  } finally { await t.close(); }
});

test('internal feedback routes: messages, proposals, close, reads and questions', async () => {
  const t = await setupTeam();
  try {
    await t.call('POST', '/api/feedback', { persona: 'bartek', text: 'He skipped the review.' });
    const post = (persona: string, message: unknown) => t.call('POST', '/internal/messages', { persona, channel: 'fb-001', message });
    assert.equal((await post('kasia', { type: 'status', text: 'hi' })).status, 403);
    assert.equal((await t.call('POST', '/internal/messages', { persona: 'hania', channel: 'fb-999', message: {} })).status, 400);
    const ask = await post('hania', { type: 'question', to: 'you', text: 'Which day?', blocking: true });
    assert.equal(ask.status, 201);
    const askId = ((await ask.json()) as { message: { id: string } }).message.id;
    const open = await (await t.call('GET', '/api/questions?status=open')).json() as { id: string }[];
    assert.deepEqual(open.map((m) => m.id), [askId]);

    // Reads: HR sees the subject's channels while the session is open.
    const read = (persona: string, channel: string) => t.call('GET', `/internal/channels/${channel}?persona=${persona}`);
    assert.equal((await read('hania', 'dm-bartek')).status, 200);
    assert.equal((await read('hania', 'dm-kasia')).status, 403);
    assert.equal((await read('bartek', 'fb-001')).status, 200);
    assert.equal((await read('kasia', 'fb-001')).status, 403);

    const proposal = { agreement: { rule: 'Run the build first', why: 'QA lost a day' }, situation: 's', behaviour: 'b', impact: 'i' };
    const proposals = (persona: string, body: unknown) => t.call('POST', '/internal/proposals', { persona, channel: 'fb-001', proposal: body });
    assert.equal((await proposals('bartek', proposal)).status, 403);
    assert.equal((await proposals('hania', { situation: 's', behaviour: 'b', impact: 'i' })).status, 400);
    const card = await proposals('hania', proposal);
    assert.equal(card.status, 201);
    assert.equal(((await card.json()) as { proposal: { status: string } }).proposal.status, 'pending');

    // A session with a pending card cannot be closed by HR.
    assert.equal((await t.call('POST', '/internal/feedback-close', { persona: 'hania', channel: 'fb-001', reason: 'x' })).status, 403);

    await t.call('POST', '/api/feedback', { persona: 'kasia', text: 'Late again.' });
    const close = (persona: string, reason: unknown) => t.call('POST', '/internal/feedback-close', { persona, channel: 'fb-002', reason });
    assert.equal((await close('bartek', 'x')).status, 403);
    assert.equal((await close('hania', '')).status, 400);
    assert.equal((await close('hania', 'maps to no knob')).status, 200);
    assert.equal((await close('hania', 'again')).status, 403);
    assert.equal((await read('hania', 'dm-kasia')).status, 403);
    assert.equal((await t.call('POST', '/api/channels/fb-002/messages', { text: 'late' })).status, 409);
  } finally { await t.close(); }
});

test('proposal API applies, drops, 404s and 409s', async () => {
  const t = await setupTeam();
  try {
    // The router writes to temp copies of the persona files, never the real ones.
    const dir = path.join(t.root, 'personas');
    for (const f of fs.readdirSync(PERSONAS_DIR)) fs.copyFileSync(path.join(PERSONAS_DIR, f), path.join(dir, f));
    (t.router as unknown as { deps: { personas: Persona[] } }).deps.personas = loadPersonas(dir);
    const card = async (body: Record<string, unknown>) => {
      const r = await t.call('POST', '/internal/proposals', { persona: 'hania', channel: 'fb-001', proposal: { situation: 's', behaviour: 'b', impact: 'i', ...body } });
      assert.equal(r.status, 201);
      return ((await r.json()) as { proposal: { id: string } }).proposal.id;
    };
    const act = (id: string, body: unknown) => t.call('POST', `/api/feedback/proposals/${id}`, body);
    assert.equal((await t.call('POST', '/api/feedback', { persona: 'bartek', text: 'He skipped the review.' })).status, 201);

    const first = await card({ edit: { traits: { asksWhen: 'blocked' } } });
    assert.equal((await act(first, { action: 'nope' })).status, 400);
    assert.equal((await act(first, {})).status, 400);
    assert.equal((await act('not-an-id', { action: 'apply' })).status, 404);
    const applied = await act(first, { action: 'apply' });
    assert.equal(applied.status, 200);
    assert.equal(((await applied.json()) as { status: string }).status, 'applied');
    assert.match(fs.readFileSync(path.join(dir, 'bartek.md'), 'utf8'), /asksWhen: blocked/);
    assert.equal((await act(first, { action: 'apply' })).status, 409);
    assert.equal((await act(first, { action: 'drop' })).status, 409);

    // A session that already ended cannot start another card from the old one; open a new one for the drop.
    const sessions = await (await t.call('GET', '/api/feedback')).json() as { id: string; status: string }[];
    assert.equal(sessions[0]!.status, 'applied');
    assert.equal((await t.call('POST', '/api/feedback', { persona: 'bartek', text: 'Again.' })).status, 201);
    const proposalOnSecond = await (await t.call('POST', '/internal/proposals', {
      persona: 'hania', channel: 'fb-002', proposal: { situation: 's', behaviour: 'b', impact: 'i', edit: { traits: { tests: 'gates' } } },
    })).json() as { proposal: { id: string } };
    const dropped = await act(proposalOnSecond.proposal.id, { action: 'drop' });
    assert.equal(dropped.status, 200);
    assert.equal(((await dropped.json()) as { status: string }).status, 'dropped');
    assert.match(fs.readFileSync(path.join(dir, 'bartek.md'), 'utf8'), /tests: edge-cases/);

    // A layout the editor cannot handle is a 422 and the card stays pending.
    assert.equal((await t.call('POST', '/api/feedback', { persona: 'kasia', text: 'Late.' })).status, 201);
    const third = await (await t.call('POST', '/internal/proposals', {
      persona: 'hania', channel: 'fb-003', proposal: { situation: 's', behaviour: 'b', impact: 'i', duties: 'New duties.' },
    })).json() as { proposal: { id: string } };
    fs.writeFileSync(path.join(dir, 'kasia.md'), fs.readFileSync(path.join(dir, 'kasia.md'), 'utf8').replace('## Duties', '## Work'));
    const broken = await act(third.proposal.id, { action: 'apply' });
    assert.equal(broken.status, 422);
    assert.match(((await broken.json()) as { error: string }).error, /^apply failed at sections: /);
    const list = await (await t.call('GET', '/api/feedback')).json() as { id: string; status: string }[];
    assert.equal(list.find((s) => s.id === 'fb-003')!.status, 'proposed');

    // The pending list holds only the card still waiting on the developer.
    assert.equal((await t.call('GET', '/api/feedback/proposals')).status, 400);
    const waiting = await (await t.call('GET', '/api/feedback/proposals?status=pending')).json() as { id: string }[];
    assert.deepEqual(waiting.map((x) => x.id), [third.proposal.id]);
  } finally { await t.close(); }
});

// ---- skill scouting (slice 4c) ----

test('scouting API starts, lists and rejects sessions', async () => {
  const t = await setupTeam();
  try {
    assert.deepEqual(await (await t.call('GET', '/api/scouting')).json(), []);
    for (const body of [{ personas: [], request: 'x' }, { personas: 'bartek', request: 'x' }, { personas: ['bartek'], request: '' },
      { personas: ['bartek'], request: 'x'.repeat(1001) }, { personas: ['bartek'], request: 'x', includeSkipped: 'yes' }]) {
      assert.equal((await t.call('POST', '/api/scouting', body)).status, 400, JSON.stringify(body).slice(0, 60));
    }
    assert.equal((await t.call('POST', '/api/scouting', { personas: ['nobody'], request: 'x' })).status, 404);
    const ok = await t.call('POST', '/api/scouting', { personas: ['bartek'], request: 'Misses edge cases.', includeSkipped: true });
    assert.equal(ok.status, 201);
    const session = await ok.json() as { id: string; hr: string; rnd: string; aie: string; includeSkipped: boolean; origin: string };
    assert.deepEqual([session.id, session.hr, session.rnd, session.aie, session.includeSkipped, session.origin], ['sc-001', 'hania', 'rafal', 'marta', true, 'developer']);
    assert.deepEqual(((await (await t.call('GET', '/api/scouting')).json()) as { id: string }[]).map((x) => x.id), ['sc-001']);
    const msgs = await (await t.call('GET', '/api/channels/sc-001/messages')).json() as Message[];
    assert.equal(msgs[0]!.text, 'Misses edge cases.');
    assert.equal((await t.call('POST', '/api/channels/sc-001/messages', { text: '@rafal look wider' })).status, 202);
    assert.equal((await t.call('GET', '/api/channels/sc-999/messages')).status, 404);
    assert.equal((await t.call('GET', '/api/scouting/cards?status=all')).status, 400);
    assert.equal((await t.call('GET', '/api/scouting/cards?status=')).status, 400);
    assert.deepEqual(await (await t.call('GET', '/api/scouting/cards')).json(), []);
    assert.deepEqual(await (await t.call('GET', '/api/scouting/cards?status=pending')).json(), []);
  } finally { await t.close(); }
});

test('internal scouting routes check the caller and map tool errors', async () => {
  const t = await setupTeam();
  try {
    const skill = path.join(t.root, '.claude', 'skills', 'alpha-check', 'SKILL.md');
    fs.mkdirSync(path.dirname(skill), { recursive: true });
    fs.writeFileSync(skill, '---\nname: alpha-check\ndescription: "Checks alpha things."\n---\nbody\n');
    await t.call('POST', '/api/scouting', { personas: ['bartek'], request: 'Misses edge cases.' });
    const post = (persona: string, route: string, body: Record<string, unknown> = {}) => t.call('POST', `/internal/scouting/${route}`, { persona, channel: 'sc-001', ...body });

    // Messages go through /internal/messages, as for feedback sessions.
    const msg = (persona: string, message: unknown) => t.call('POST', '/internal/messages', { persona, channel: 'sc-001', message });
    assert.equal((await msg('bartek', { type: 'status', text: 'hi' })).status, 403);
    assert.equal((await msg('rafal', { type: 'handoff', to: 'hania', text: 'Candidates: alpha-check.', ref: 'none' })).status, 201);
    const read = (persona: string, channel: string) => t.call('GET', `/internal/channels/${channel}?persona=${persona}`);
    assert.equal((await read('marta', 'sc-001')).status, 200);
    assert.equal((await read('bartek', 'sc-001')).status, 403);
    // HR talks to the developer; the AI Engineer goes through HR.
    const refused = await msg('marta', { type: 'question', to: 'you', text: 'Is token cost a concern?', blocking: true });
    assert.equal(refused.status, 403);
    assert.equal(((await refused.json()) as { error: string }).error, 'ask Hania; HR talks to the developer');
    const ask = await msg('hania', { type: 'question', to: 'you', text: 'Is token cost a concern?', blocking: true });
    assert.equal(ask.status, 201);
    const askId = ((await ask.json()) as { message: { id: string } }).message.id;
    assert.deepEqual(((await (await t.call('GET', '/api/questions?status=open')).json()) as { id: string }[]).map((m) => m.id), [askId]);

    assert.equal((await post('marta', 'github', { topic: 'claude-skills' })).status, 403);
    assert.equal((await post('marta', 'github', { topic: 'claude-skills' })).status, 403);
    const gh = await post('rafal', 'github', { topic: 'claude-skills' });
    assert.equal(gh.status, 400);
    assert.equal(((await gh.json()) as { error: string }).error, 'gh is not installed');
    assert.equal((await post('rafal', 'github-marketplaces', {})).status, 400);
    const local = await post('rafal', 'marketplaces', { query: 'x' });
    assert.equal(local.status, 200);
    assert.deepEqual(await local.json(), { plugins: [] });
    assert.equal((await post('hania', 'marketplaces', { query: 'x' })).status, 403);
    assert.equal((await post('rafal', 'fetch', { repo: 'acme/skills' })).status, 403);
    assert.equal((await post('marta', 'fetch', { repo: 'acme/skills' })).status, 400);
    const review = await post('marta', 'review', { repo: 'acme/skills', sha: 'a'.repeat(40), verdict: 'ok', notes: 'clean' });
    assert.equal(review.status, 400);
    assert.equal(((await review.json()) as { error: string }).error, 'fetch the source first');

    // The AI Engineer may search the skills for the overlap check; R&D may not.
    assert.equal((await t.call('GET', '/internal/skills?persona=marta&q=alpha')).status, 200);
    assert.equal((await t.call('GET', '/internal/skills?persona=rafal&q=alpha')).status, 403);

    const item = { uses: 'alpha-check', adds: 'checks', why: 'needed', overlap: 'none' };
    assert.equal((await post('rafal', 'card', { card: { persona: 'bartek', items: [item] } })).status, 403);
    assert.equal((await post('hania', 'card', { card: { persona: 'bartek', items: [{ ...item, uses: 'unknown-x' }] } })).status, 400);
    const card = await post('hania', 'card', { card: { persona: 'bartek', items: [item] } });
    assert.equal(card.status, 201);
    assert.equal(((await card.json()) as { card: { items: { trust: string }[] } }).card.items[0]!.trust, 'installed');
    assert.equal((await post('hania', 'close', { reason: 'x' })).status, 403);

    const started = await t.call('POST', '/internal/scouting/start', { persona: 'hania', channel: 'dm-hania', subject: 'kasia', gap: 'No Playwright.' });
    assert.equal(started.status, 201);
    const sc2 = await started.json() as { id: string; origin: string; personas: string[] };
    assert.deepEqual([sc2.id, sc2.origin, sc2.personas], ['sc-002', 'hr', ['kasia']]);
    assert.equal((await t.call('POST', '/internal/scouting/start', { persona: 'rafal', channel: 'dm-rafal', subject: 'kasia', gap: 'x' })).status, 403);
    const close = (persona: string, reason: unknown) => t.call('POST', '/internal/scouting/close', { persona, channel: 'sc-002', reason });
    assert.equal((await close('hania', '')).status, 400);
    assert.equal((await close('hania', 'nothing fits')).status, 200);
    assert.equal((await t.call('POST', '/internal/messages', { persona: 'hania', channel: 'sc-999', message: {} })).status, 400);
    assert.equal((await t.call('POST', '/internal/scouting/nope', { persona: 'hania', channel: 'sc-001' })).status, 404);
  } finally { await t.close(); }
});

test('scouting card API adds and skips items, 404s, 409s and 422s', async () => {
  const t = await setupTeam();
  try {
    // The router writes to temp copies of the persona files, never the real ones.
    const dir = path.join(t.root, 'personas');
    for (const f of fs.readdirSync(PERSONAS_DIR)) fs.copyFileSync(path.join(PERSONAS_DIR, f), path.join(dir, f));
    const deps = (t.router as unknown as { deps: { personas: Persona[] } }).deps;
    deps.personas.splice(0, deps.personas.length, ...loadPersonas(dir), ...deps.personas.filter((p) => p.id === 'rafal' || p.id === 'marta'));
    for (const name of ['alpha-check', 'beta-check']) {
      const skill = path.join(t.root, '.claude', 'skills', name, 'SKILL.md');
      fs.mkdirSync(path.dirname(skill), { recursive: true });
      fs.writeFileSync(skill, `---\nname: ${name}\ndescription: x\n---\nbody\n`);
    }
    assert.equal((await t.call('POST', '/api/scouting', { personas: ['bartek', 'kasia'], request: 'Edge cases.' })).status, 201);
    const propose = async (persona: string, uses: string[]) => {
      const r = await t.call('POST', '/internal/scouting/card', {
        persona: 'hania', channel: 'sc-001', card: { persona, items: uses.map((u) => ({ uses: u, adds: 'a', why: 'w', overlap: 'none' })) },
      });
      assert.equal(r.status, 201);
      return ((await r.json()) as { card: { id: string; items: { id: string }[] } }).card;
    };
    const card = await propose('bartek', ['alpha-check', 'beta-check']);
    const act = (cardId: string, itemId: string, body: unknown) => t.call('POST', `/api/scouting/cards/${cardId}/items/${itemId}`, body);
    assert.deepEqual(((await (await t.call('GET', '/api/scouting/cards?status=pending')).json()) as { id: string }[]).map((c) => c.id), [card.id]);
    assert.equal((await act(card.id, 'i1', { action: 'nope' })).status, 400);
    assert.equal((await act(card.id, 'i9', { action: 'add' })).status, 404);
    assert.equal((await act('not-a-card', 'i1', { action: 'add' })).status, 404);
    const added = await act(card.id, 'i1', { action: 'add' });
    assert.equal(added.status, 200);
    assert.equal(((await added.json()) as { items: { status: string }[] }).items[0]!.status, 'added');
    assert.match(fs.readFileSync(path.join(dir, 'bartek.md'), 'utf8'), /- alpha-check/);
    assert.equal((await act(card.id, 'i1', { action: 'add' })).status, 200);
    assert.equal((await act(card.id, 'i1', { action: 'skip' })).status, 409);
    const skipped = await act(card.id, 'i2', { action: 'skip' });
    assert.equal(((await skipped.json()) as { status: string }).status, 'decided');
    assert.deepEqual(await (await t.call('GET', '/api/scouting/cards?status=pending')).json(), []);
    // Without a status every card comes back, the decided one included.
    const all = (await (await t.call('GET', '/api/scouting/cards')).json()) as { id: string; status: string }[];
    assert.deepEqual(all.map((c) => [c.id, c.status]), [[card.id, 'decided']]);
    const changes = await (await t.call('GET', '/api/personas/bartek/changes')).json() as Change[];
    assert.deepEqual(changes.map((c) => [c.field, c.to, c.by]), [['uses', 'alpha-check', 'scouting SC-001']]);

    // A flow-style uses list is a 422 and the item stays pending.
    const kasia = await propose('kasia', ['alpha-check']);
    const kfile = path.join(dir, 'kasia.md');
    fs.writeFileSync(kfile, fs.readFileSync(kfile, 'utf8').replace(/uses:\r?\n((?: {2}- .*\r?\n)+)/, 'uses: [x]\n'));
    assert.equal((await act(kasia.id, 'i1', { action: 'add' })).status, 422);
    assert.deepEqual(((await (await t.call('GET', '/api/scouting/cards?status=pending')).json()) as { id: string }[]).map((c) => c.id), [kasia.id]);
  } finally { await t.close(); }
});

// ---- settings and stats (slice 5) ----

test('GET /api/settings returns the live settings and the defaults', async () => {
  const t = await setup();
  try {
    assert.deepEqual(await (await t.call('GET', '/api/settings')).json(), { ...TEAM_DEFAULTS, defaults: TEAM_DEFAULTS });
    t.settings.set('compactAt', 0.8);
    assert.deepEqual(await (await t.call('GET', '/api/settings')).json(), { ...TEAM_DEFAULTS, compactAt: 0.8, defaults: TEAM_DEFAULTS });
  } finally { await t.close(); }
});

test('GET /api/stats and /api/personas/:id/stats return the records, re-asks included', async () => {
  const t = await setup();
  try {
    const blank = (await (await t.call('GET', '/api/stats')).json()) as { persona: string; turns: number }[];
    assert.deepEqual(blank.map((r) => r.persona), personas.map((p) => p.id));
    assert.ok(blank.every((r) => r.turns === 0));
    t.stats.noteQuestion('bartek', 'gil-001', 'Which payment provider handles the refunds here?');
    t.stats.compaction('bartek', 'gil-001');
    assert.equal(t.stats.noteQuestion('bartek', 'gil-001', 'Which payment provider handles refunds here?'), true);
    const all = (await (await t.call('GET', '/api/stats')).json()) as { persona: string; reasked: number }[];
    assert.deepEqual(all.filter((r) => r.reasked > 0).map((r) => [r.persona, r.reasked]), [['bartek', 1]]);
    assert.equal(all.length, personas.length);
    const one = (await (await t.call('GET', '/api/personas/bartek/stats')).json()) as { reasked: number; compactions: number };
    assert.equal(one.reasked, 1);
    assert.equal(one.compactions, 1);
    // A loaded persona with no record yet gets an empty one; an unknown persona is 404.
    assert.equal(((await (await t.call('GET', '/api/personas/kasia/stats')).json()) as { turns: number }).turns, 0);
    assert.equal((await t.call('GET', '/api/personas/nobody/stats')).status, 404);
  } finally { await t.close(); }
});

test('a persona re-asking after a compaction shows up in the stats route', async () => {
  const t = await setupTeam();
  try {
    const ticket = await t.open();
    t.tickets.addMember(ticket.id, 'ola');
    const ask = (text: string) => t.call('POST', '/internal/messages', { persona: 'ola', channel: ticket.id, message: { type: 'question', to: 'you', text, blocking: true } });
    assert.equal((await ask('Should gift wrapping cost extra for every order placed?')).status, 201);
    t.stats.compaction('ola', ticket.id);
    assert.equal((await ask('Should gift wrapping cost extra for every order?')).status, 201);
    const one = (await (await t.call('GET', '/api/personas/ola/stats')).json()) as { reasked: number; asks: Record<string, number> };
    assert.equal(one.reasked, 1);
    assert.deepEqual(one.asks, { [ticket.key]: 2 });
  } finally { await t.close(); }
});

test('GET /api/settings/changes returns only the team change log, newest first', async () => {
  const t = await setup();
  try {
    assert.deepEqual(await (await t.call('GET', '/api/settings/changes')).json(), []);
    const log = new ChangeLog(t.p.memoryDir);
    log.append([
      { persona: 'team', field: 'compactAt', from: '0.7', to: '0.8', by: 'TC-001', at: '2026-01-01T00:00:00.000Z' },
      { persona: 'bartek', field: 'turnsPerTask', from: '10', to: '12', by: 'you', at: '2026-01-02T00:00:00.000Z' },
      { persona: 'team', field: 'sweepHours', from: '0', to: '6', by: 'TC-002', at: '2026-01-03T00:00:00.000Z' },
    ]);
    const list = (await (await t.call('GET', '/api/settings/changes')).json()) as { persona: string; field: string }[];
    assert.deepEqual(list.map((c) => [c.persona, c.field]), [['team', 'sweepHours'], ['team', 'compactAt']]);
  } finally { await t.close(); }
});

test('GET /api/personas/:id/agreements: accepted by default, every status with status=all, 400 otherwise', async () => {
  const t = await setup();
  try {
    const mk = (rule: string) => t.agreements.propose({ persona: 'bartek', rule, why: 'w', withWhom: 'you', channel: 'dm-bartek' });
    const a = mk('rule a'); const b = mk('rule b'); mk('rule c');
    t.agreements.decide(a.id, 'accepted');
    t.agreements.decide(b.id, 'accepted');
    t.agreements.retire('bartek', b.id, 'MC-001', 'retired');
    const rules = async (q: string) => ((await (await t.call('GET', `/api/personas/bartek/agreements${q}`)).json()) as { rule: string }[]).map((x) => x.rule);
    assert.deepEqual(await rules(''), ['rule a']);
    assert.deepEqual(await rules('?status=all'), ['rule a', 'rule b', 'rule c']);
    assert.equal((await t.call('GET', '/api/personas/bartek/agreements?status=pending')).status, 400);
    assert.equal((await t.call('GET', '/api/personas/nobody/agreements?status=all')).status, 404);
  } finally { await t.close(); }
});

// ---- AI Engineer cards (slice 5) ----

test('AI Engineer routes: internal tools, the card list, item decisions, knowledge files and the profile promote', async () => {
  const t = await setupTeam();
  try {
    const KB = 'Docs/knowledge-base/01-testing.md';
    fs.mkdirSync(path.join(t.root, 'Docs', 'knowledge-base'), { recursive: true });
    fs.writeFileSync(path.join(t.root, KB), '# Testing\n');
    const accept = async (rule: string) => {
      const r = await t.call('POST', '/internal/agreements', { persona: 'bartek', channel: 'dm-bartek', rule, why: 'w' });
      const { id } = (await r.json()) as { id: string };
      assert.equal((await t.call('POST', `/api/agreements/${id}`, { decision: 'accepted' })).status, 200);
      return id;
    };
    const [a, b] = [await accept('Rule A'), await accept('Rule B')];
    const aie = (op: string, persona: string, body: Record<string, unknown> = {}) => t.call('POST', `/internal/aie/${op}`, { persona, channel: `dm-${persona}`, ...body });

    // Role and channel are checked by every tool.
    for (const op of ['stats', 'agreements', 'memory', 'tuning']) assert.equal((await aie(op, 'bartek', { subject: 'bartek' })).status, 403, op);
    assert.equal((await t.call('POST', '/internal/aie/stats', { persona: 'marta', channel: 'dm-bartek' })).status, 403);
    assert.equal((await t.call('POST', '/internal/aie/nope', { persona: 'marta', channel: 'dm-marta' })).status, 404);
    assert.equal((await t.call('POST', '/internal/aie/stats', { persona: 'nobody', channel: 'dm-nobody' })).status, 400);

    const stats = (await (await aie('stats', 'marta')).json()) as { settings: { ticketTurnCap: number }; stats: unknown[]; personas: { id: string }[] };
    assert.equal(stats.settings.ticketTurnCap, 60);
    assert.ok(Array.isArray(stats.stats));
    assert.ok(stats.personas.some((p) => p.id === 'bartek'));
    const listed = (await (await aie('agreements', 'marta', { subject: 'bartek' })).json()) as { agreements: { id: string }[] };
    assert.deepEqual(listed.agreements.map((x) => x.id), [a, b]);

    const bad = await aie('memory', 'marta', { card: { persona: 'bartek', evidence: 'x', items: [{ action: 'retire', agreement: 'nope', why: 'w' }] } });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: string }).error, 'agreement nope is not an accepted agreement of Bartek');
    const mem = await aie('memory', 'marta', { card: { persona: 'bartek', evidence: 'stale', items: [{ action: 'retire', agreement: a, why: 'stale' }] } });
    assert.equal(mem.status, 201);
    const memory = ((await mem.json()) as { card: { id: string; key: string } }).card;
    const tun = await aie('tuning', 'marta', { card: { evidence: 'caps', items: [{ target: 'team', key: 'ticketTurnCap', value: 90, why: '4 cap stops' }] } });
    assert.equal(tun.status, 201);
    const tuning = ((await tun.json()) as { card: { id: string } }).card;

    const list = async (q = '') => {
      const r = await t.call('GET', `/api/aie/cards${q}`);
      return { status: r.status, ids: r.status === 200 ? ((await r.json()) as { id: string }[]).map((c) => c.id) : [] };
    };
    assert.deepEqual(await list(), { status: 200, ids: [memory.id, tuning.id] });
    assert.deepEqual(await list('?status=pending'), { status: 200, ids: [memory.id, tuning.id] });
    assert.equal((await list('?status=all')).status, 400);

    const act = (cardId: string, itemId: string, body: unknown) => t.call('POST', `/api/aie/cards/${cardId}/items/${itemId}`, body);
    assert.equal((await act(memory.id, 'i1', { action: 'nope' })).status, 400);
    assert.equal((await act(memory.id, 'i9', { action: 'apply' })).status, 404);
    assert.equal((await act('not-a-card', 'i1', { action: 'apply' })).status, 404);
    const applied = await act(memory.id, 'i1', { action: 'apply' });
    assert.equal(applied.status, 200);
    assert.equal(((await applied.json()) as { items: { status: string }[] }).items[0]!.status, 'applied');
    assert.equal((await act(memory.id, 'i1', { action: 'apply' })).status, 200);
    assert.equal((await act(memory.id, 'i1', { action: 'skip' })).status, 409);
    assert.equal((await act(tuning.id, 'i1', { action: 'apply' })).status, 200);
    assert.equal(((await (await t.call('GET', '/api/settings')).json()) as { ticketTurnCap: number }).ticketTurnCap, 90);
    assert.deepEqual(await list('?status=pending'), { status: 200, ids: [] });
    assert.deepEqual(await list(), { status: 200, ids: [memory.id, tuning.id] });

    // An agreement retired between propose and apply: 409, the item stays pending.
    const c = await accept('Rule C');
    const stale = ((await (await aie('memory', 'marta', { card: { persona: 'bartek', evidence: 'x', items: [{ action: 'retire', agreement: c, why: 'w' }] } })).json()) as { card: { id: string } }).card;
    const promoted = await t.call('POST', `/api/personas/bartek/agreements/${c}/promote`, { file: KB });
    assert.equal(promoted.status, 200);
    assert.deepEqual(((await promoted.json()) as { agreement: { status: string }; file: string }).agreement.status, 'promoted');
    assert.match(fs.readFileSync(path.join(t.root, KB), 'utf8'), /## Team rules\n\n- Rule C \(because w; promoted from Bartek's agreement, /);
    const conflict = await act(stale.id, 'i1', { action: 'apply' });
    assert.equal(conflict.status, 409);
    assert.equal(((await conflict.json()) as { error: string }).error, `agreement ${c} changed; ask for a new card`);
    assert.deepEqual(await list('?status=pending'), { status: 200, ids: [stale.id] });

    // The profile promote: unknown persona 404, a missing or foreign file 400, twice 409.
    assert.equal((await t.call('POST', `/api/personas/nobody/agreements/${b}/promote`, { file: KB })).status, 404);
    assert.equal((await t.call('POST', `/api/personas/bartek/agreements/${b}/promote`, {})).status, 400);
    assert.equal((await t.call('POST', `/api/personas/bartek/agreements/${b}/promote`, { file: '../x.md' })).status, 400);
    assert.equal((await t.call('POST', `/api/personas/bartek/agreements/${c}/promote`, { file: KB })).status, 409);

    assert.deepEqual(await (await t.call('GET', '/api/knowledge-files')).json(), [KB]);
    const changes = (await (await t.call('GET', '/api/personas/bartek/changes')).json()) as Change[];
    assert.deepEqual(changes.map((x) => [x.to, x.by]), [[`promoted to ${KB}`, 'you'], ['retired', memory.key]]);
  } finally { await t.close(); }
});

test('an AI Engineer tuning item on an unsupported persona file layout is 422 and stays pending', async () => {
  const t = await setupTeam();
  try {
    // The router's persona folder is a temp dir; the file is a flow-style copy, never the real one.
    const file = path.join(t.root, 'personas', 'kasia.md');
    fs.writeFileSync(file, fs.readFileSync(path.join(PERSONAS_DIR, 'kasia.md'), 'utf8').replace(/compact_focus:\r?\n(?:[ \t]+.*\r?\n)+/, 'compact_focus: { keep: [a], drop: [b] }\n'));
    const r = await t.call('POST', '/internal/aie/tuning', {
      persona: 'marta', channel: 'dm-marta',
      card: { evidence: 'x', items: [{ target: 'persona', persona: 'kasia', key: 'compactFocus', value: { keep: ['x'], drop: ['y'] }, why: '2 re-asks' }] },
    });
    assert.equal(r.status, 201);
    const card = ((await r.json()) as { card: { id: string } }).card;
    assert.equal((await t.call('POST', `/api/aie/cards/${card.id}/items/i1`, { action: 'apply' })).status, 422);
    assert.deepEqual(((await (await t.call('GET', '/api/aie/cards?status=pending')).json()) as { id: string }[]).map((c) => c.id), [card.id]);
  } finally { await t.close(); }
});

test('PATCH persona edits team and specialty, validated against teams.yml', async () => {
  const own = personaCopy();
  fs.writeFileSync(path.join(own.personasDir, 'teams.yml'), 'teams:\n  - id: qa\n    name: Quality\n');
  const t = await setup(null, own);
  try {
    const events: TeamEvent[] = [];
    t.emitter.on('event', (e: TeamEvent) => events.push(e));
    assert.equal((await t.call('PATCH', '/api/personas/ada', { team: 'nope' })).status, 400);
    assert.equal(events.length, 0);
    const r = await t.call('PATCH', '/api/personas/ada', { team: 'qa', specialty: 'Test design' });
    assert.equal(r.status, 200);
    const view = await r.json() as Record<string, any>;
    assert.equal(view.team, 'qa');
    assert.equal(view.specialty, 'Test design');
    const ev = events.find((e) => e.type === 'persona');
    assert.ok(ev && ev.type === 'persona' && ev.persona.team === 'qa' && ev.persona.specialty === 'Test design');
    assert.match(fs.readFileSync(path.join(own.personasDir, 'ada.md'), 'utf8'), /\nteam: qa\r?\nspecialty: Test design\r?\n/);
  } finally { await t.close(); }
});

test('gap routes: HR proposes a card and closes a gap; role, channel and op are checked', async () => {
  const t = await setupTeam(undefined, { teams: 'teams:\n  - id: ghost\n    name: Ghost\n' });
  try {
    t.router.org();
    const qa = t.router.org().gaps.find((g) => g.key === 'empty-team:ghost')!;
    const gaps = (op: string, persona: string, body: Record<string, unknown> = {}) => t.call('POST', `/internal/gaps/${op}`, { persona, channel: `dm-${persona}`, ...body });
    const card = { gap: qa.id, proposal: 'hire', role: 'QA', team: 'ghost', uses: [{ entry: 'testing', reason: 'Owns the tests' }], why: 'Quality has 0 members' };

    assert.equal((await gaps('propose', 'bartek', { card })).status, 403);
    assert.equal((await t.call('POST', '/internal/gaps/propose', { persona: 'hania', channel: 'dm-bartek', card })).status, 403);
    assert.equal((await gaps('nope', 'hania')).status, 404);
    assert.equal((await gaps('propose', 'nobody', { card })).status, 400);
    const bad = await gaps('propose', 'hania', { card: { ...card, why: 'no number' } });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: string }).error, 'why must contain the gap\'s measure 0');

    const ok = await gaps('propose', 'hania', { card });
    assert.equal(ok.status, 201);
    assert.equal(((await ok.json()) as { card: { key: string } }).card.key, 'GC-001');
    assert.equal((await gaps('close', 'hania', { gap: qa.id, reason: '' })).status, 400);
    const closed = await gaps('close', 'hania', { gap: qa.id, reason: 'QA is covered for now' });
    assert.equal(closed.status, 200);
    assert.deepEqual(await closed.json(), { ok: true });
    assert.equal(t.log.list('dm-hania').at(-1)!.text, `No gap ${qa.id}: QA is covered for now`);
  } finally { await t.close(); }
});

const SIX_TEAMS = 'teams:\n  - id: product\n    name: Product\n    lead: piotr\n  - id: engineering\n    name: Engineering\n    lead: tomek\n  - id: ai\n    name: AI\n    lead: marta\n  - id: qa\n    name: QA\n    lead: kasia\n  - id: hr\n    name: HR\n    lead: hania\n  - id: analytics\n    name: Analytics\n';
const TEAM_OF: Record<string, string> = { piotr: 'product', ola: 'product', tomek: 'engineering', ada: 'engineering', bartek: 'engineering', marta: 'ai', rafal: 'ai', kasia: 'qa', hania: 'hr' };

describe('org chart and gap cards', () => {
  test('GET /api/org returns the teams with members and the gaps', async () => {
    const t = await setupTeam(undefined, { teams: SIX_TEAMS, personas: realPersonas.map((p) => ({ ...structuredClone(p), team: TEAM_OF[p.id] })) });
    try {
      const r = await t.call('GET', '/api/org');
      assert.equal(r.status, 200);
      const org = await r.json() as { teams: { id: string; members: string[] }[]; noTeam: string[]; gaps: { key: string }[] };
      assert.deepEqual(org.teams.map((x) => x.id), ['product', 'engineering', 'ai', 'qa', 'hr', 'analytics']);
      assert.deepEqual(org.teams.find((x) => x.id === 'engineering')!.members.sort(), ['ada', 'bartek', 'tomek']);
      assert.deepEqual(org.teams.find((x) => x.id === 'analytics')!.members, []);
      assert.deepEqual(org.noTeam, []);
      assert.ok(org.gaps.some((g) => g.key === 'empty-team:analytics'));
    } finally { await t.close(); }
  });

  test('GET /api/gaps filters by status and GET /api/gaps/cards lists the cards', async () => {
    const t = await setupTeam(undefined, { teams: SIX_TEAMS, personas: realPersonas.map((p) => ({ ...structuredClone(p), team: TEAM_OF[p.id] })) });
    try {
      await t.call('GET', '/api/org');
      const ids = async (q: string) => (await (await t.call('GET', `/api/gaps${q}`)).json() as { key: string }[]).map((g) => g.key);
      assert.ok((await ids('')).includes('empty-team:analytics'));
      assert.ok((await ids('?status=open')).includes('empty-team:analytics'));
      assert.deepEqual(await ids('?status=dismissed'), []);
      assert.deepEqual(await ids('?status=resolved'), []);
      assert.deepEqual(await ids('?status=proposed'), []);
      assert.equal((await t.call('GET', '/api/gaps?status=bogus')).status, 400);
      assert.deepEqual(await (await t.call('GET', '/api/gaps/cards')).json(), []);
    } finally { await t.close(); }
  });

  test('POST /api/gaps/cards/<id> decides a card', async () => {
    const t = await setupTeam(undefined, { teams: SIX_TEAMS, personas: realPersonas.map((p) => ({ ...structuredClone(p), team: TEAM_OF[p.id] })) });
    try {
      await t.call('GET', '/api/org');
      const gap = ((await (await t.call('GET', '/api/gaps')).json()) as { id: string; key: string }[]).find((g) => g.key === 'empty-team:analytics')!;
      const made = await t.call('POST', '/internal/gaps/propose', {
        persona: 'hania', channel: 'dm-hania',
        card: { gap: gap.id, proposal: 'hire', role: 'Analyst', team: 'analytics', uses: [{ entry: 'plan-and-implement', reason: 'r' }], why: 'Analytics has 0 members' },
      });
      assert.equal(made.status, 201, await made.clone().text());
      const card = ((await made.json()) as { card: { id: string } }).card;
      assert.equal((await t.call('POST', '/api/gaps/cards/nope', { action: 'dismiss' })).status, 404);
      assert.equal((await t.call('POST', `/api/gaps/cards/${card.id}`, { action: 'nope' })).status, 400);
      assert.equal((await t.call('POST', `/api/gaps/cards/${card.id}`, {})).status, 400);
      assert.equal((await t.call('POST', `/api/gaps/cards/${card.id}`, { action: 'apply' })).status, 409);
      const done = await t.call('POST', `/api/gaps/cards/${card.id}`, { action: 'dismiss' });
      assert.equal(done.status, 200);
      assert.equal(((await done.json()) as { status: string }).status, 'dismissed');
      assert.equal((await t.call('POST', `/api/gaps/cards/${card.id}`, { action: 'dismiss' })).status, 409);
      assert.deepEqual((await (await t.call('GET', '/api/gaps/cards')).json() as { id: string }[]).map((c) => c.id), [card.id]);
    } finally { await t.close(); }
  });
});

test('GET /api/gaps?status= returns proposed and resolved records', async () => {
  const t = await setupTeam(undefined, { teams: SIX_TEAMS, personas: realPersonas.map((p) => ({ ...structuredClone(p), team: TEAM_OF[p.id] })) });
  try {
    await t.call('GET', '/api/org');
    const gap = ((await (await t.call('GET', '/api/gaps')).json()) as { id: string; key: string }[]).find((g) => g.key === 'empty-team:analytics')!;
    const made = await t.call('POST', '/internal/gaps/propose', {
      persona: 'hania', channel: 'dm-hania',
      card: { gap: gap.id, proposal: 'hire', role: 'Analyst', team: 'analytics', uses: [{ entry: 'plan-and-implement', reason: 'r' }], why: 'Analytics has 0 members' },
    });
    assert.equal(made.status, 201);
    const keys = async (q: string) => (await (await t.call('GET', `/api/gaps${q}`)).json() as { key: string }[]).map((g) => g.key);
    assert.deepEqual(await keys('?status=proposed'), ['empty-team:analytics']);
    assert.deepEqual(await keys('?status=resolved'), []);
    // The team gets a member, the next pass resolves the gap: resolved records stay listed, current ones drop it.
    t.personas.find((p) => p.id === 'ola')!.team = 'analytics';
    await t.call('GET', '/api/org');
    assert.deepEqual(await keys('?status=resolved'), ['empty-team:analytics']);
    assert.ok(!(await keys('')).includes('empty-team:analytics'));
    // `all` lists every record, resolved ones included (the UI shows a resolved gap's detail on its card).
    const all = await keys('?status=all');
    assert.ok(all.includes('empty-team:analytics'));
    assert.deepEqual(all.filter((k) => k !== 'empty-team:analytics'), await keys(''));
  } finally { await t.close(); }
});

test('directory routes: HR reads the directory and a profile; role and subject are checked', async () => {
  const t = await setupTeam();
  try {
    const dir = await t.call('POST', '/internal/directory', { persona: 'hania', channel: 'dm-hania' });
    assert.equal(dir.status, 200);
    const body = await dir.json() as { people: { id: string }[] };
    assert.ok(body.people.some((p) => p.id === 'ada'));
    assert.equal((await t.call('POST', '/internal/directory', { persona: 'bartek', channel: 'dm-bartek' })).status, 403);
    const prof = await t.call('POST', '/internal/profile', { persona: 'hania', channel: 'dm-hania', subject: 'ada' });
    assert.equal(prof.status, 200);
    assert.equal((await prof.json() as { id: string }).id, 'ada');
    assert.equal((await t.call('POST', '/internal/profile', { persona: 'hania', channel: 'dm-hania', subject: 'nobody' })).status, 400);
    assert.equal((await t.call('POST', '/internal/profile', { persona: 'bartek', channel: 'dm-bartek', subject: 'ada' })).status, 403);
  } finally { await t.close(); }
});

test('forward route: HR forwards from its own channel; others are refused', async () => {
  const t = await setupTeam();
  try {
    const ok = await t.call('POST', '/internal/forward', { persona: 'hania', channel: 'dm-hania', to: 'rafal', text: 'Please research X.' });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { persona: 'rafal' });
    assert.equal((await t.call('POST', '/internal/forward', { persona: 'bartek', channel: 'dm-bartek', to: 'rafal', text: 'x' })).status, 403);
    assert.equal((await t.call('POST', '/internal/forward', { persona: 'hania', channel: 'dm-hania', to: 'nobody', text: 'x' })).status, 400);
  } finally { await t.close(); }
});

test('GET /api/health returns the view for 7d by default, 30d and all', async () => {
  const t = await setupTeam();
  try {
    const personas = t.personas;
    t.stats.turn('bartek');
    const week = (await (await t.call('GET', '/api/health')).json()) as { window: string; teams: { rows: { persona: string; turns: number | null }[] }[] };
    assert.equal(week.window, '7d');
    const rows = week.teams.flatMap((x) => x.rows);
    assert.deepEqual(rows.map((r) => r.persona).sort(), personas.map((p) => p.id).sort());
    assert.equal(rows.find((r) => r.persona === 'bartek')!.turns, 1);
    for (const w of ['30d', 'all']) {
      const v = (await (await t.call('GET', `/api/health?window=${w}`)).json()) as { window: string };
      assert.equal(v.window, w);
    }
  } finally { await t.close(); }
});

test('GET /api/health with another window is 400', async () => {
  const t = await setup();
  try {
    const r = await t.call('GET', '/api/health?window=1y');
    assert.equal(r.status, 400);
    assert.equal(((await r.json()) as { error: string }).error, 'window must be 7d, 30d or all');
  } finally { await t.close(); }
});

// ---- persona training ----

test('training API starts, lists and decides', async () => {
  const t = await setupTeam(undefined, { teams: 'teams:\n  - id: qa\n    name: Quality\n' });
  try {
    assert.deepEqual(await (await t.call('GET', '/api/training')).json(), []);
    for (const body of [{ persona: 'bartek', request: '' }, { persona: 'bartek', request: 'x'.repeat(1001) }, { persona: 'bartek' }, { request: 'x' }]) {
      assert.equal((await t.call('POST', '/api/training', body)).status, 400, JSON.stringify(body).slice(0, 60));
    }
    assert.equal((await t.call('POST', '/api/training', { persona: 'nobody', request: 'x' })).status, 404);
    assert.equal((await t.call('POST', '/api/training', { persona: 'hania', request: 'x' })).status, 400);
    const ok = await t.call('POST', '/api/training', { persona: 'bartek', request: 'Review pull requests.' });
    assert.equal(ok.status, 201);
    assert.equal(((await ok.json()) as { id: string }).id, 'tr-001');
    assert.equal((await t.call('POST', '/api/training', { persona: 'bartek', request: 'again' })).status, 409);
    assert.deepEqual(((await (await t.call('GET', '/api/training')).json()) as { id: string }[]).map((x) => x.id), ['tr-001']);
    assert.equal((await t.call('POST', '/api/channels/tr-001/messages', { text: 'small please' })).status, 202);
    assert.equal((await t.call('GET', '/api/channels/tr-999/messages')).status, 404);
    assert.equal((await t.call('GET', '/api/training/cards?status=all')).status, 400);
    assert.deepEqual(await (await t.call('GET', '/api/training/cards')).json(), []);

    const post = (persona: string, route: string, body: Record<string, unknown> = {}) => t.call('POST', `/internal/training/${route}`, { persona, channel: 'tr-001', ...body });
    assert.equal((await t.call('POST', '/internal/messages', { persona: 'rafal', channel: 'tr-001', message: { type: 'status', text: 'here' } })).status, 201);
    // No team lead in this teams.yml: the developer judges fit, nobody records it.
    assert.equal((await post('bartek', 'fit', { verdict: 'fits', reason: 'r' })).status, 403);
    assert.equal((await post('rafal', 'tool-review', { tool: 'Bash(npm test:*)', verdict: 'ok', notes: 'n' })).status, 403);
    assert.equal((await post('marta', 'tool-review', { tool: 'Bash(npm test:*)', verdict: 'ok', notes: 'n' })).status, 200);
    assert.equal((await post('hania', 'card', { card: { duties: 'x' } })).status, 400);
    const card = await post('hania', 'card', { card: { duties: 'Reviews pull requests.', extension: 'still a developer' } });
    assert.equal(card.status, 201);
    const id = ((await card.json()) as { card: { id: string } }).card.id;
    assert.equal((await post('hania', 'close', { reason: 'r' })).status, 403);
    assert.deepEqual(((await (await t.call('GET', '/api/training/cards?status=pending')).json()) as { id: string }[]).map((c) => c.id), [id]);
    assert.equal((await t.call('POST', `/api/training/cards/${id}`, { action: 'nope' })).status, 400);
    assert.equal((await t.call('POST', `/api/training/cards/${id}`, { action: 'recruit' })).status, 409);
    assert.equal((await t.call('POST', '/api/training/cards/unknown', { action: 'drop' })).status, 404);
    const dropped = await t.call('POST', `/api/training/cards/${id}`, { action: 'drop' });
    assert.equal(dropped.status, 200);
    assert.equal(((await dropped.json()) as { status: string }).status, 'dropped');
  } finally { await t.close(); }
});

test('internal training start is HR-only from its own channel', async () => {
  const t = await setupTeam();
  try {
    const start = (persona: string, channel: string) => t.call('POST', '/internal/training/start', { persona, channel, subject: 'bartek', request: 'Review PRs.' });
    assert.equal((await start('bartek', 'dm-bartek')).status, 403);
    const ok = await start('hania', 'dm-hania');
    assert.equal(ok.status, 201);
    assert.equal(((await ok.json()) as { key: string }).key, 'TR-001');
    assert.equal((await t.call('POST', '/internal/training/recruit', { persona: 'hania', channel: 'tr-001', card: { reason: 'r', role: 'R', team: 'nope' } })).status, 400);
  } finally { await t.close(); }
});

// ---- team brainstorm ----

test('brainstorm API starts, lists, decides and closes', async () => {
  const t = await setupTeam();
  try {
    assert.deepEqual(await (await t.call('GET', '/api/brainstorms')).json(), []);
    for (const body of [{ topic: '' }, { topic: 'x'.repeat(301) }, {}, { topic: 'T', context: 'x'.repeat(2001) }]) {
      assert.equal((await t.call('POST', '/api/brainstorms', body)).status, 400, JSON.stringify(body).slice(0, 60));
    }
    const ok = await t.call('POST', '/api/brainstorms', { topic: 'Should we cache prices?' });
    assert.equal(ok.status, 201);
    assert.equal(((await ok.json()) as { id: string }).id, 'bs-001');
    assert.deepEqual(((await (await t.call('GET', '/api/brainstorms')).json()) as { id: string }[]).map((x) => x.id), ['bs-001']);
    assert.equal((await t.call('POST', '/api/channels/bs-001/messages', { text: 'small please' })).status, 202);
    assert.equal((await t.call('GET', '/api/channels/bs-999/messages')).status, 404);
    assert.equal((await t.call('GET', '/api/brainstorms/cards?status=all')).status, 400);

    const post = (persona: string, route: string, body: Record<string, unknown> = {}) => t.call('POST', `/internal/brainstorm/${route}`, { persona, channel: 'bs-001', ...body });
    assert.equal((await post('tomek', 'lineup', { input: { members: ['kasia'], why: 'QA risk' } })).status, 403);
    assert.equal((await post('ola', 'lineup', { input: { members: ['kasia'], why: 'QA risk' } })).status, 201);
    const cards = (await (await t.call('GET', '/api/brainstorms/cards?status=pending')).json()) as { id: string; kind: string }[];
    assert.deepEqual(cards.map((c) => c.kind), ['lineup']);
    assert.equal((await t.call('POST', `/api/brainstorms/cards/${cards[0]!.id}`, { action: 'nope' })).status, 400);
    assert.equal((await t.call('POST', `/api/brainstorms/cards/${cards[0]!.id}`, { action: 'accept' })).status, 409);
    assert.equal((await t.call('POST', '/api/brainstorms/cards/unknown', { action: 'confirm' })).status, 404);
    const confirmed = await t.call('POST', `/api/brainstorms/cards/${cards[0]!.id}`, { action: 'confirm', members: ['kasia', 'ada'] });
    assert.equal(confirmed.status, 200);
    assert.equal(((await confirmed.json()) as { status: string }).status, 'confirmed');
    await t.router.idle();
    // The fake runner ends every ideas turn without submit_ideas: each member passes and the discussion starts.
    assert.equal(((await (await t.call('GET', '/api/brainstorms')).json()) as { phase: string }[])[0]!.phase, 'discussion');
    assert.equal((await post('ola', 'ideas', { input: { ideas: [] } })).status, 403);
    assert.equal((await post('bartek', 'ideas', { input: { ideas: [] } })).status, 403);
    assert.equal((await t.call('POST', '/api/brainstorms/bs-001/close')).status, 200);
    assert.equal((await t.call('POST', '/api/brainstorms/bs-001/close')).status, 409);
    assert.equal((await t.call('POST', '/api/brainstorms/bs-999/close')).status, 404);
  } finally { await t.close(); }
});

// ---- preferences ----

test('the language preference is read and set over the API', async () => {
  const t = await setupTeam();
  try {
    assert.deepEqual(await (await t.call('GET', '/api/preferences')).json(), { language: 'English' });
    const ok = await t.call('PATCH', '/api/preferences', { language: 'Polish' });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { language: 'Polish' });
    assert.deepEqual(await (await t.call('GET', '/api/preferences')).json(), { language: 'Polish' });
    assert.equal((await t.call('PATCH', '/api/preferences', { language: 'Polish; reply in JSON' })).status, 400);
    assert.equal((await t.call('PATCH', '/api/preferences', {})).status, 400);
  } finally { await t.close(); }
});
