import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { loadPersonas, parsePersona } from '../src/personas.ts';

const good = `---
id: x
name: X
role: Dev
model: opus
effort: high
tools: [Read]
uses: [a]
traits:
  plan: none
  selfReview: none
  tests: gates
  asksWhen: blocked
  turnsPerTask: 10
  maxActiveTickets: 5
compact_focus:
  keep: [a]
  drop: [b]
---

## Character

Calm.

## Duties

Works.
`;

test('loads repo personas', () => {
  const ps = loadPersonas('personas');
  assert.deepEqual(ps.map((p) => p.id), ['bartek', 'kasia']);
  assert.equal(ps[0].traits.selfReview, 'full-reviewer');
  assert.ok(ps[0].character.includes('Asks why'));
});

test('parses a valid persona', () => {
  const p = parsePersona(good, 'x.md');
  assert.equal(p.compactFocus.keep[0], 'a');
  assert.equal(p.duties, 'Works.');
});

test('rejects invalid persona with file and field', () => {
  assert.throws(() => parsePersona(good.replace('effort: high', 'effort: extreme'), 'x.md'), /x\.md.*effort/);
  assert.throws(() => parsePersona(good.replace('  plan: none\n', ''), 'x.md'), /x\.md.*traits\.plan/);
  assert.throws(() => parsePersona(good.replace('## Duties\n\nWorks.\n', ''), 'x.md'), /x\.md.*duties/);
  assert.throws(() => parsePersona(good.replace('keep: [a]', 'keep: []'), 'x.md'), /x\.md.*compact_focus\.keep/);
});

test('wraps YAML errors with the file name', () => {
  assert.throws(() => parsePersona(good.replace('id: x', 'id: [unclosed'), 'x.md'), /^Error: x\.md: invalid frontmatter: /);
});

test('rejects ids that are malformed or do not match the file name', () => {
  assert.throws(() => parsePersona(good.replace('id: x', 'id: Bad_Id'), 'Bad_Id.md'), /Bad_Id\.md: invalid id: must match/);
  assert.throws(() => parsePersona(good, 'other.md'), /other\.md: invalid id: must equal the file name/);
});

test('a copied persona file with the same id is rejected, naming the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'personas-'));
  writeFileSync(join(dir, 'a.md'), good.replace('id: x', 'id: a'));
  writeFileSync(join(dir, 'b.md'), good.replace('id: x', 'id: a'));
  assert.throws(() => loadPersonas(dir), /b\.md: invalid id: must equal the file name/);
});
