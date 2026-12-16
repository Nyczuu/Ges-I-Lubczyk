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
import { statePaths } from '../src/state/paths.ts';
import { Router } from '../src/router.ts';
import type { RunOptions, RunResult } from '../src/claude/runner.ts';
import type { TeamEvent } from '../src/types.ts';

const personas = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Fake = (o: RunOptions, n: number) => Promise<Partial<RunResult>> | Partial<RunResult>;

function setup(fake: Fake, opts: { compactAt?: number } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'router-'));
  const p = statePaths(root);
  fs.mkdirSync(p.runDir, { recursive: true });
  const log = new ChannelLog(p.channelsDir);
  const sessions = new SessionMap(p.sessionsFile);
  const agreements = new AgreementStore(p.memoryDir);
  const events: TeamEvent[] = [];
  const calls: RunOptions[] = [];
  const run = async (o: RunOptions): Promise<RunResult> => {
    calls.push(o);
    const r = await fake(o, calls.length);
    return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0, ...r };
  };
  const router = new Router({
    personas, log, sessions, agreements,
    runDir: p.runDir, notesFile: p.notesFile, repoRoot: root,
    mcpConfig: (persona, channel) => path.join(p.runDir, `${persona}-${channel}.mcp.json`),
    run, bin: 'claude', contextWindow: 200000, compactAt: opts.compactAt ?? 0.7, turnTimeoutMs: 60000,
    emit: (e) => events.push(e),
  });
  return { router, log, sessions, agreements, events, calls, p };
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
    personas, log: first.log, sessions: first.sessions, agreements: first.agreements,
    runDir: first.p.runDir, notesFile: first.p.notesFile, repoRoot: first.p.runDir,
    mcpConfig: () => 'x.json',
    run: async (o) => { calls.push(o); return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }; },
    bin: 'claude', contextWindow: 200000, compactAt: 0.7, turnTimeoutMs: 60000, emit: () => {},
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
    personas, log: first.log, sessions: new SessionMap(first.p.sessionsFile), agreements: first.agreements,
    runDir: first.p.runDir, notesFile: first.p.notesFile, repoRoot: first.p.runDir,
    mcpConfig: () => 'x.json',
    run: async (o) => { calls.push(o); return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }; },
    bin: 'claude', contextWindow: 200000, compactAt: 0.7, turnTimeoutMs: 60000, emit: () => {},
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
