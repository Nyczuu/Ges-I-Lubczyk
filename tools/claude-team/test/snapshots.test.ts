import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SnapshotStore } from '../src/state/snapshots.ts';
import type { RepoHit } from '../src/types.ts';

const store = () => new SnapshotStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'snap-')), 'snapshots.json'));
const hit = (repo: string, stars: number): RepoHit => ({ repo, description: '', stars, pushedAt: '2026-11-30T00:00:00Z', url: `https://github.com/${repo}`, archived: false });

test('a single snapshot has no growth', () => {
  const s = store();
  s.record([hit('a/b', 100)], '2026-12-01T00:00:00Z');
  assert.equal(s.growth('a/b', '2026-12-01T00:00:00Z'), undefined);
});

test('growth compares the newest snapshot with the oldest one at least a day older', () => {
  const s = store();
  s.record([hit('a/b', 100), hit('c/d', 5)], '2026-12-01T00:00:00Z');
  s.record([hit('a/b', 130)], '2026-12-04T00:00:00Z');
  assert.deepEqual(s.growth('a/b'), { stars: 30, days: 3 });
  assert.equal(s.growth('c/d'), undefined);
  assert.equal(s.growth('nope/x'), undefined);
});

test('two snapshots two hours apart give no growth', () => {
  const s = store();
  s.record([hit('a/b', 100)], '2026-12-01T00:00:00Z');
  s.record([hit('a/b', 140)], '2026-12-01T02:00:00Z');
  assert.equal(s.growth('a/b'), undefined);
});
