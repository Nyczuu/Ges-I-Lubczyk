import { test } from 'node:test';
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
import { statePaths } from '../src/state/paths.ts';
import { createServer } from '../src/http/server.ts';
import type { Router } from '../src/router.ts';
import type { TeamEvent } from '../src/types.ts';

const personas = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
const TOKEN = 'tok-123';
const INTERNAL = 'int-456';

async function setup(uiDir: string | null = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'http-'));
  const p = statePaths(root);
  const log = new ChannelLog(p.channelsDir);
  const agreements = new AgreementStore(p.memoryDir);
  const emitter = new EventEmitter();
  const sent: [string, string][] = [];
  const noted: { status: string; rule: string }[] = [];
  const router = {
    send: (channel: string, text: string) => {
      sent.push([channel, text]);
      return log.append({ channel, author: 'you', kind: 'text', text });
    },
    noteAgreement: (a: { status: string; rule: string }) => { noted.push({ status: a.status, rule: a.rule }); },
  } as unknown as Router;
  const server: http.Server = createServer({ token: TOKEN, internalToken: INTERNAL, personas, log, agreements, router, uiDir, emitter });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + url, {
      method,
      headers: { 'x-team-token': url.startsWith('/internal/') ? INTERNAL : TOKEN, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { server, port, base, call, sent, noted, log, emitter, agreements, close: () => { server.closeAllConnections(); return new Promise<void>((r) => server.close(() => r())); } };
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
