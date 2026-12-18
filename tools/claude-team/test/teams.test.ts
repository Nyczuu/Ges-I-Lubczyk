import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTeams, TEAM_ID, SPECIALTY_MAX } from '../src/teams.ts';

function dirWith(content?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'teams-'));
  if (content !== undefined) writeFileSync(join(dir, 'teams.yml'), content);
  return dir;
}

const SIX = `teams:
  - id: product
    name: Product
    lead: piotr
  - id: engineering
    name: Engineering
    lead: tomek
  - id: ai
    name: AI
    lead: marta
  - id: qa
    name: QA
    lead: kasia
  - id: hr
    name: HR
    lead: hania
  - id: analytics
    name: Analytics
`;

test('loadTeams reads teams.yml', () => {
  const r = loadTeams(dirWith(SIX));
  assert.equal(r.warning, undefined);
  assert.deepEqual(r.teams, [
    { id: 'product', name: 'Product', lead: 'piotr' },
    { id: 'engineering', name: 'Engineering', lead: 'tomek' },
    { id: 'ai', name: 'AI', lead: 'marta' },
    { id: 'qa', name: 'QA', lead: 'kasia' },
    { id: 'hr', name: 'HR', lead: 'hania' },
    { id: 'analytics', name: 'Analytics' },
  ]);
  assert.ok(!('lead' in r.teams[5]));
});

test('loadTeams treats a missing file as no teams, without a warning', () => {
  assert.deepEqual(loadTeams(dirWith()), { teams: [] });
});

test('exports the limits', () => {
  assert.ok(TEAM_ID.test('engineering-2'));
  assert.ok(!TEAM_ID.test('Bad_Id'));
  assert.equal(SPECIALTY_MAX, 120);
});

test('loadTeams never throws', () => {
  const invalid = loadTeams(dirWith('teams: [unclosed'));
  assert.equal(typeof invalid.warning, 'string');
  assert.deepEqual(invalid.teams, []);

  const noList = loadTeams(dirWith('groups:\n  - id: a\n    name: A\n'));
  assert.equal(typeof noList.warning, 'string');
  assert.deepEqual(noList.teams, []);

  const notList = loadTeams(dirWith('teams: nope\n'));
  assert.equal(typeof notList.warning, 'string');
  assert.deepEqual(notList.teams, []);

  const badId = loadTeams(dirWith('teams:\n  - id: Bad_Id\n    name: Bad\n  - id: ok\n    name: Ok\n'));
  assert.equal(typeof badId.warning, 'string');
  assert.deepEqual(badId.teams, [{ id: 'ok', name: 'Ok' }]);

  const longName = loadTeams(dirWith(`teams:\n  - id: long\n    name: ${'x'.repeat(41)}\n  - id: ok\n    name: Ok\n`));
  assert.equal(typeof longName.warning, 'string');
  assert.deepEqual(longName.teams, [{ id: 'ok', name: 'Ok' }]);

  const dup = loadTeams(dirWith('teams:\n  - id: a\n    name: First\n  - id: a\n    name: Second\n'));
  assert.equal(typeof dup.warning, 'string');
  assert.deepEqual(dup.teams, [{ id: 'a', name: 'First' }]);
});

test('loadTeams never rewrites the file', () => {
  const dir = dirWith('teams:\n  - id: Bad_Id\n    name: Bad\n');
  const file = join(dir, 'teams.yml');
  const before = readFileSync(file);
  loadTeams(dir);
  assert.ok(readFileSync(file).equals(before));
});
