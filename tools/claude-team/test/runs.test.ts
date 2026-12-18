import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RunStore } from '../src/state/runs.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/runs', import.meta.url));

test("lists a ticket's runs newest first with summed cost", () => {
  const runs = new RunStore(FIXTURES).list('GIL-010');
  assert.deepEqual(runs.map((r) => r.runId), ['run-new', 'run-old']);
  assert.equal(runs[0]!.costUsd, 2.75);
  assert.equal(runs[0]!.agents, 3);
  assert.equal(runs[0]!.result, null);
  assert.equal(runs[0]!.endedAt, null);
  assert.equal(runs[1]!.costUsd, 1.5);
  assert.equal(runs[1]!.result, 'refined');
  assert.deepEqual(new RunStore(FIXTURES).list('GIL-011'), []);
});

test('a malformed run file is skipped', () => {
  const store = new RunStore(FIXTURES);
  assert.ok(!store.list('GIL-010').some((r) => r.runId === 'broken'));
  assert.equal(store.get('broken'), undefined);
});

test('missing runs folder lists nothing', () => {
  const store = new RunStore(path.join(os.tmpdir(), 'no-such-runs-folder-xyz'));
  assert.deepEqual(store.list('GIL-010'), []);
  assert.equal(store.get('run-new'), undefined);
});

test('get returns units and agents', () => {
  const d = new RunStore(FIXTURES).get('run-new')!;
  assert.equal(d.orchestratorCostUsd, 2);
  assert.deepEqual(d.units, [
    { id: 'u1', status: 'reviewing', round: 2, reviews: 1, flagged: true },
    { id: 'u2', status: 'implementing', round: 0, reviews: 0, flagged: false },
  ]);
  assert.deepEqual(d.agentList.map((a) => a.role), ['unit-implementer', 'reviewer', 'agent']);
  assert.deepEqual(d.agentList[0], {
    role: 'unit-implementer', model: 'sonnet', description: 'Implement unit u1', durationMs: 120000, turns: 12,
    costUsd: 0.5, tokens: { input: 100, cacheRead: 200, cacheWrite: 50, output: 30 },
  });
  assert.deepEqual(d.agentList[1]!.tokens, { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
  assert.equal(d.agentList[1]!.model, null);
  assert.equal(d.agentList[2]!.costUsd, 0);
});

test('run ids with path characters are refused', () => {
  const store = new RunStore(FIXTURES);
  for (const id of ['../x', 'a/b', 'a\\b', '..', 'a..b', '', 'x'.repeat(121)]) assert.equal(store.get(id), undefined, id);
});

test('walks nested folders, skips symlinks and caps depth', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-'));
  const write = (dir: string, id: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ runId: id, ticket: 'GIL-020', startedAt: '2026-12-01T00:00:00Z' }));
  };
  write(path.join(root, 'a', 'GIL-020.runs'), 'nested');
  write(path.join(root, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'GIL-020.runs'), 'too-deep');
  const store = new RunStore(root);
  assert.deepEqual(store.list('GIL-020').map((r) => r.runId), ['nested']);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-out-'));
  write(path.join(outside, 'GIL-020.runs'), 'linked');
  let linked = false;
  try {
    fs.symlinkSync(outside, path.join(root, 'link'), 'dir');
    linked = true;
  } catch { /* symlinks may be unavailable on this platform */ }
  if (linked) {
    assert.equal(store.get('linked'), undefined);
    assert.deepEqual(store.list('GIL-020').map((r) => r.runId), ['nested']);
  }
});

test('a running run reads the way the observer page shows it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nmh-'));
  const root = path.join(home, 'runs');
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const NOW = Date.parse('2026-12-18T12:00:00Z');
  const write = (id: string, ageMs: number, extra: Record<string, unknown> = {}) => {
    const dir = path.join(root, 'GIL-030.runs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.json`);
    fs.writeFileSync(file, JSON.stringify({ runId: id, ticket: 'GIL-030', startedAt: '2026-12-18T08:00:00Z', status: 'running', ...extra }));
    const t = new Date(NOW - ageMs);
    fs.utimesSync(file, t, t);
  };
  const presence = (sessionId: string, state: string, ageMs: number) => fs.writeFileSync(
    path.join(sessions, `${sessionId}.json`),
    JSON.stringify({ schema: 1, sessionId, state, updatedAt: new Date(NOW - ageMs).toISOString() }),
  );
  write('fresh', 10_000);
  write('gate', 4 * 60_000);
  write('stale', 13 * 3_600_000);
  write('short-stale', 2 * 3_600_000, { staleAfterMs: 3_600_000 });
  write('alive', 4 * 60_000, { sessionIds: ['old', 's-alive'] });
  presence('s-alive', 'running', 20_000);
  write('ended', 10_000, { sessionIds: ['s-ended'] });
  presence('s-ended', 'ended', 5_000);
  write('silent', 10_000, { sessionIds: ['s-silent'] });
  presence('s-silent', 'running', 120_000);
  write('done', 13 * 3_600_000, { status: 'completed', endedAt: '2026-12-18T09:00:00Z', sessionIds: ['s-ended'] });
  write('odd-id', 10_000, { sessionIds: ['../x'] });

  const store = new RunStore(root, () => NOW);
  const status = Object.fromEntries(store.list('GIL-030').map((r) => [r.runId, r.status]));
  assert.deepEqual(status, {
    fresh: 'running',
    gate: 'waiting at gate',
    stale: 'abandoned',
    'short-stale': 'abandoned',
    alive: 'running',
    ended: 'ended without closing',
    silent: 'ended without closing',
    done: 'completed',
    'odd-id': 'running',
  });
  assert.equal(store.get('ended')!.status, 'ended without closing');
});
