import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { notePath, noteSlug, optionText, renderNote, writeNote } from '../src/brainstorm/note.ts';
import { Conflict } from '../src/team/ticket-router.ts';
import type { BrainstormCard, BrainstormSession } from '../src/types.ts';

const names = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);
const session = (over: Partial<BrainstormSession> = {}): BrainstormSession => ({
  id: 'bs-001', key: 'BS-001', topic: 'Should GIL-012 cache prices?', origin: 'question', proposedBy: 'bartek', source: 'gil-012',
  outcome: { kind: 'answer', ticket: 'gil-012', question: 'q1', asker: 'bartek' },
  lead: 'ola', techLead: 'tomek', members: ['ola', 'tomek', 'kasia'], suggested: [], phase: 'proposed',
  ideas: { ola: [{ title: 'Cache', text: 'Per store.' }], tomek: [], kasia: 'passed' }, turnsUsed: 5, turnCap: 18,
  at: '2026-12-20T10:00:00.000Z', ...over,
});
const card = (over: Partial<BrainstormCard> = {}): BrainstormCard => ({
  id: 'c1', kind: 'outcome', channel: 'bs-001', session: 'bs-001', summary: 'Whether to cache.',
  options: [
    { title: 'Cache', description: 'Cache per store.', pros: 'fast', cons: 'stale', supporters: ['ola'] },
    { title: 'No cache', description: 'Read every time.', pros: 'fresh', cons: 'slow', supporters: ['tomek'] },
  ],
  recommended: 0, recommendWhy: 'reads dominate', consensus: false, dissent: 'Tomek prefers fresh reads', status: 'pending',
  at: '2026-12-20T11:00:00.000Z', ...over,
});

test('noteSlug kebab-cases, trims and caps at 40 characters', () => {
  assert.equal(noteSlug('How should HR & AI see their work?'), 'how-should-hr-ai-see-their-work');
  assert.equal(noteSlug('???'), 'topic');
  assert.equal(noteSlug('Zażółć'), 'za');
  const long = noteSlug('a'.repeat(39) + ' b' + 'c'.repeat(60));
  assert.ok(long.length <= 40);
  assert.ok(!long.endsWith('-'));
  assert.equal(notePath(session()), 'Docs/Brainstorms/BS-001-should-gil-012-cache-prices.md');
});

test('renderNote for an accepted answer card', () => {
  const md = renderNote(session(), card(), { action: 'accepted', option: 0, at: '2026-12-20T12:00:00.000Z', names, ticketKey: 'GIL-012' });
  assert.match(md, /^# BS-001: Should GIL-012 cache prices\?/);
  assert.match(md, /from a question by Bartek in GIL-012/);
  assert.match(md, /### Kasia\n\npassed/);
  assert.match(md, /Supporters: Ola/);
  assert.match(md, /Consensus: no — Tomek prefers fresh reads/);
  assert.match(md, /Accepted: Cache \(2026-12-20\)/);
});

test('renderNote for a dropped card', () => {
  const md = renderNote(session({ origin: 'developer', outcome: { kind: 'ticket' } }), card({ consensus: true, dissent: undefined }),
    { action: 'dropped', at: '2026-12-20T12:00:00.000Z', names });
  assert.match(md, /started by the developer/);
  assert.match(md, /Consensus: yes/);
  assert.match(md, /Dropped \(2026-12-20\)/);
});

test('optionText carries the option in full and the dissent without consensus', () => {
  assert.equal(optionText(card(), 0), 'Cache: Cache per store. Pros: fast Cons: stale No consensus: Tomek prefers fresh reads');
  assert.equal(optionText(card({ consensus: true, dissent: undefined }), 1), 'No cache: Read every time. Pros: fresh Cons: slow');
});

test('writeNote creates the folder and refuses to overwrite', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-note-'));
  writeNote(root, 'Docs/Brainstorms/BS-001-x.md', '# x\n');
  assert.equal(fs.readFileSync(path.join(root, 'Docs/Brainstorms/BS-001-x.md'), 'utf8'), '# x\n');
  assert.throws(() => writeNote(root, 'Docs/Brainstorms/BS-001-x.md', '# y\n'), Conflict);
});
