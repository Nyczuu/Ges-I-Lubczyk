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
