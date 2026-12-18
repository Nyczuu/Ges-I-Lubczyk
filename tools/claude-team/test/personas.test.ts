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

test('loads all nine personas', () => {
  const ps = loadPersonas('personas');
  assert.deepEqual(ps.map((p) => p.id), ['ada', 'bartek', 'hania', 'kasia', 'marta', 'ola', 'piotr', 'rafal', 'tomek']);
  const bartek = ps.find((p) => p.id === 'bartek')!;
  assert.equal(bartek.traits.selfReview, 'full-reviewer');
  assert.ok(bartek.character.includes('Asks why'));
  const roles = Object.fromEntries(ps.map((p) => [p.id, p.role]));
  assert.deepEqual(roles, { ada: 'Architect', bartek: 'Developer', hania: 'HR', kasia: 'QA', marta: 'AI Engineer', ola: 'PO', piotr: 'PM', rafal: 'R&D', tomek: 'TechLead' });
});

test('handoff contracts end the duties of piotr, ola, tomek, bartek and kasia', () => {
  const ps = loadPersonas('personas');
  const duties = (id: string) => ps.find((p) => p.id === id)!.duties;
  assert.match(duties('piotr'), /Handoff contract: to PO, the goal in the developer's words and links to related tickets\.$/);
  assert.match(duties('ola'), /Handoff contract: to TechLead, the spec at Status Ready, or Draft after two intake rounds \(`ref` = the spec file\), plus the open questions and assumed decisions in `open`\.$/);
  assert.ok(duties('ola').includes('Runs at most two `spec-intake` rounds per ticket.'));
  assert.ok(duties('ola').includes('`Assumed (verify later): <decision>, following <source>`'));
  assert.match(duties('tomek'), /Handoff contract: to PM, the refined spec \(`ref`\) plus the decisions taken\.$/);
  assert.match(duties('ada'), /never edits files\.$/);
  assert.match(duties('bartek'), /Handoff contract: to QA, the commits \(`ref` = the branch or commit range\) plus the tests run\.$/);
  assert.match(duties('kasia'), /Handoff contract: to PM, what was checked and the verdict\.$/);
  assert.ok(duties('piotr').includes('open_draft_pr'));
  assert.ok(duties('piotr').includes('When the TechLead hands back a refined ticket, posts the status `Ready for the spec gate.` and stops.'));
  assert.ok(duties('bartek').includes('declare_files'));
  assert.ok(duties('bartek').includes('note_direct_task'));
  assert.ok(duties('piotr').includes('When handing off to the PO before any artefact exists, `ref` is the ticket channel id (for example `gil-006`).'));
});

test('hania the HR persona ends with the handoff contract and names make_candidates and list_skills', () => {
  const ps = loadPersonas('personas');
  const hania = ps.find((p) => p.id === 'hania')!;
  assert.match(hania.duties, /Handoff contract: to the developer, one card of 2-3 candidates per request, revised until one is hired or the card is discarded\.$/);
  assert.ok(hania.duties.includes('make_candidates'));
  assert.ok(hania.duties.includes('list_skills'));
  assert.ok(hania.duties.includes('feedback sessions'));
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

test('WebSearch and WebFetch are for the R&D role only', () => {
  const qa = good.replace('role: Dev', 'role: QA').replace('tools: [Read]', 'tools: [Read, WebSearch]');
  assert.throws(() => parsePersona(qa, 'x.md'), /^Error: x\.md: invalid tools: WebSearch and WebFetch are for the R&D role only$/);
  const pattern = good.replace('tools: [Read]', 'tools: [Read, "WebFetch(domain:github.com)"]');
  assert.throws(() => parsePersona(pattern, 'x.md'), /invalid tools: WebSearch and WebFetch are for the R&D role only/);
  const rnd = good.replace('role: Dev', 'role: R&D').replace('tools: [Read]', 'tools: [WebSearch, WebFetch]');
  assert.deepEqual(parsePersona(rnd, 'x.md').tools, ['WebSearch', 'WebFetch']);
});

test('a persona with WebSearch or WebFetch may hold no other tool', () => {
  for (const tools of ['[Read, WebSearch, WebFetch]', '[WebFetch, Grep]', '["Bash(npm test:*)", WebSearch]']) {
    const rnd = good.replace('role: Dev', 'role: R&D').replace('tools: [Read]', `tools: ${tools}`);
    assert.throws(() => parsePersona(rnd, 'x.md'), /^Error: x\.md: invalid tools: a persona with WebSearch or WebFetch may hold no other tool$/, tools);
  }
  const one = good.replace('role: Dev', 'role: R&D').replace('tools: [Read]', 'tools: [WebSearch]');
  assert.deepEqual(parsePersona(one, 'x.md').tools, ['WebSearch']);
});

test('rafal and marta parse with the scouting setup', () => {
  const ps = loadPersonas('personas');
  const rafal = ps.find((p) => p.id === 'rafal')!;
  assert.deepEqual([rafal.name, rafal.role, rafal.model, rafal.effort], ['Rafał', 'R&D', 'sonnet', 'medium']);
  assert.deepEqual(rafal.tools, ['WebSearch', 'WebFetch']);
  assert.deepEqual(rafal.uses, ['Docs/superpowers/specs/2026-12-16-claude-team-messenger-design.md']);
  // He holds no file tool, so his text claims no file reading.
  assert.ok(!/\.claude\/(skills|agents)/.test(rafal.duties), rafal.duties);
  assert.ok(rafal.duties.includes('Leaves fit and overlap checks to the AI Engineer and works only from search results and web pages.'));
  assert.deepEqual(rafal.traits, { plan: 'none', selfReview: 'none', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 20, maxActiveTickets: 3 });
  assert.ok(rafal.duties.includes('Never installs anything'));
  const marta = ps.find((p) => p.id === 'marta')!;
  assert.deepEqual([marta.name, marta.role, marta.model, marta.effort], ['Marta', 'AI Engineer', 'opus', 'high']);
  assert.deepEqual(marta.tools, ['Read', 'Grep', 'Glob', 'Skill']);
  assert.deepEqual(marta.uses, ['CLAUDE.md', 'Docs/ai-harness/00-system-instructions.md', '.claude/skills', '.claude/agents', '.github/scripts/lint-ai-harness.py', 'Docs/knowledge-base/00-index.md']);
  assert.deepEqual(marta.traits, { plan: 'none', selfReview: 'checklist', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 30, maxActiveTickets: 3 });
  assert.ok(marta.duties.includes('never runs'));
  assert.ok(marta.duties.endsWith('Marta keeps memory and settings in shape: on request she reviews a persona\'s agreements and the team\'s stats, and proposes memory and tuning cards for the developer to decide.'));
  const hania = ps.find((p) => p.id === 'hania')!;
  assert.ok(hania.duties.includes('Hania runs skill scouting sessions: she asks R&D for candidates and the AI Engineer for checks, and posts one suggestion card per persona.'));
});

test('whitespace and case variants of the web tools are refused outside R&D', () => {
  for (const tool of [' WebFetch', 'WebFetch (domain:x)', 'webSEARCH', '"  WebSearch  "']) {
    const qa = good.replace('role: Dev', 'role: QA').replace('tools: [Read]', `tools: [Read, ${JSON.stringify(tool.replace(/^"|"$/g, ''))}]`);
    assert.throws(() => parsePersona(qa, 'x.md'), /invalid tools: WebSearch and WebFetch are for the R&D role only/, tool);
  }
});

test('team and specialty are optional', () => {
  const withBoth = parsePersona(good.replace('model: opus', 'team: engineering\nspecialty: ".NET backend: DDD"\nmodel: opus'), 'x.md');
  assert.equal(withBoth.team, 'engineering');
  assert.equal(withBoth.specialty, '.NET backend: DDD');

  const without = parsePersona(good, 'x.md');
  assert.equal(without.team, undefined);
  assert.equal(without.specialty, undefined);

  const long = good.replace('model: opus', `specialty: ${'x'.repeat(121)}\nmodel: opus`);
  assert.throws(() => parsePersona(long, 'x.md'), /x\.md: invalid specialty/);
  const multi = good.replace('model: opus', 'specialty: "a\\nb"\nmodel: opus');
  assert.throws(() => parsePersona(multi, 'x.md'), /x\.md: invalid specialty/);
  const badTeam = good.replace('model: opus', 'team: Bad_Id\nmodel: opus');
  assert.throws(() => parsePersona(badTeam, 'x.md'), /x\.md: invalid team/);
});

test('a team id missing from teams.yml still loads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'personas-'));
  writeFileSync(join(dir, 'x.md'), good.replace('model: opus', 'team: ghost-team\nmodel: opus'));
  assert.equal(loadPersonas(dir)[0].team, 'ghost-team');
});
