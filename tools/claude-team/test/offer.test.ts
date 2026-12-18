import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { draftToPersona, renderPersonaFile, validateCandidates } from '../src/hr/offer.ts';
import { validateToolRequest } from '../src/state/approvals.ts';
import { parsePersona } from '../src/personas.ts';
import type { PersonaDraft, SkillEntry, Team } from '../src/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(root, '..', '..');
const catalog: SkillEntry[] = [
  { name: 'testing-standards-check', kind: 'skill', source: 'repo', description: 'x' },
  { name: 'test-engineer', kind: 'agent', source: 'plugin:nm@mkt', description: 'y' },
  { name: 'nm:review', kind: 'skill', source: 'plugin:nm@mkt', description: 'z' },
];

function draft(over: Partial<PersonaDraft> = {}): PersonaDraft {
  return {
    id: 'qa-two', name: 'Zosia', role: 'QA', model: 'sonnet', effort: 'medium', team: 'qa',
    tools: ['Read', 'Grep', 'Skill', 'Write(Docs/Specs/**)'],
    uses: ['testing-standards-check', 'not-installed-thing'],
    traits: { plan: 'none', selfReview: 'checklist', tests: 'edge-cases', asksWhen: 'blocked', turnsPerTask: 30, maxActiveTickets: 5 },
    compactFocus: { keep: ['critical paths'], drop: ['raw tool output'] },
    character: 'Thinks in failure modes.',
    duties: 'Reviews tests. Handoff contract: to PM, the verdict.',
    ...over,
  };
}
const cand = (d: PersonaDraft, over: Record<string, unknown> = {}) => ({
  draft: d, pitch: 'differs',
  reasons: Object.fromEntries(d.uses.map((u) => [u, 'needed'])),
  ...over,
});
const teams: Team[] = [{ id: 'qa', name: 'Quality' }, { id: 'dev', name: 'Development' }];
const ctx = { existingIds: ['kasia'], repoRoot, catalog, teams };
const two = () => [
  cand(draft()),
  cand(draft({ id: 'qa-three', name: 'Basia', uses: ['test-engineer'] })),
];
const errs = (input: unknown): string[] => {
  const r = validateCandidates(input, ctx);
  assert.equal(r.ok, false);
  return r.ok ? [] : r.errors;
};

test('a valid group of two passes, with a warning for an uninstalled skill', () => {
  const r = validateCandidates({ candidates: two() }, ctx);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.candidates[0]!.skills, [
    { name: 'testing-standards-check', source: 'repo', installed: true },
    { name: 'not-installed-thing', source: null, installed: false },
  ]);
  assert.deepEqual(r.candidates[0]!.warnings, ['uses "not-installed-thing" is not installed; install it or drop it']);
  assert.deepEqual(r.candidates[1]!.skills, [{ name: 'test-engineer', source: 'plugin:nm@mkt', installed: true }]);
  assert.deepEqual(r.candidates[1]!.warnings, []);
});

test('uses accepts existing paths and catalog wildcards', () => {
  const d = draft({ uses: ['Docs/ai-harness/00-system-instructions.md', 'nm:*', 'zzz:*'] });
  const r = validateCandidates({ candidates: [cand(d), cand(draft({ id: 'qa-three', name: 'Basia', uses: ['test-engineer'] }))] }, ctx);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.candidates[0]!.skills.map((s) => [s.source, s.installed]), [['repo', true], ['plugin:nm@mkt', true], [null, false]]);
  assert.deepEqual(r.candidates[0]!.warnings, ['uses "zzz:*" is not installed; install it or drop it']);
});

test('warns on long duties and a missing handoff contract', () => {
  const r = validateCandidates({ candidates: [cand(draft({ duties: 'x'.repeat(900) })), two()[1]] }, ctx);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.ok(r.candidates[0]!.warnings.includes('duties are long; point at the harness instead of restating it'));
  assert.ok(r.candidates[0]!.warnings.includes('duties have no handoff contract'));
});

test('warns on unscoped Edit, Write and NotebookEdit unless the role is Developer', () => {
  const tools = ['Read', 'Edit', 'Write', 'NotebookEdit', 'Edit(Docs/**)'];
  const qa = validateCandidates({ candidates: [cand(draft({ tools })), two()[1]] }, ctx);
  assert.equal(qa.ok, true);
  if (!qa.ok) return;
  for (const t of ['Edit', 'Write', 'NotebookEdit']) {
    assert.ok(qa.candidates[0]!.warnings.includes(`${t} without a path pattern can change any file; scope it, e.g. Edit(Docs/**)`), t);
  }
  assert.equal(qa.candidates[0]!.warnings.filter((w) => w.includes('without a path pattern')).length, 3);
  const devs = [cand(draft({ role: 'Developer', tools })), cand(draft({ id: 'qa-three', name: 'Basia', role: 'Developer', uses: ['test-engineer'] }))];
  const dev = validateCandidates({ candidates: devs }, ctx);
  assert.equal(dev.ok, true);
  if (!dev.ok) return;
  assert.ok(!dev.candidates[0]!.warnings.some((w) => w.includes('without a path pattern')));
});

test('group errors: taken id, duplicate id, duplicate name', () => {
  assert.ok(errs({ candidates: [cand(draft({ id: 'kasia' })), two()[1]] }).some((e) => e.startsWith('candidate 1 (kasia): ')));
  const dup = errs({ candidates: [cand(draft()), cand(draft({ uses: ['test-engineer'] }))] });
  assert.ok(dup.some((e) => e.startsWith('group: ') && e.includes('qa-two')));
  assert.ok(dup.some((e) => e.startsWith('group: ') && e.includes('Zosia')));
});

test('every error is collected and prefixed with its candidate', () => {
  const bad1 = cand(draft({ effort: 'huge' as never }));
  const d2 = draft({ id: 'qa-three', name: 'Basia', uses: ['test-engineer'] });
  const bad2 = cand(d2, { reasons: {} });
  const e = errs({ candidates: [bad1, bad2] });
  assert.ok(e.some((x) => x.startsWith('candidate 1 (qa-two): ') && x.includes('effort')));
  assert.ok(e.some((x) => x === 'candidate 2 (qa-three): no reason for uses "test-engineer"'));
  const noId = errs({ candidates: [cand(draft({ id: 'BAD ID' })), two()[1]] });
  assert.ok(noId.some((x) => x.startsWith('candidate 1 (?): ')));
});

test('group size and role must match', () => {
  assert.ok(errs({ candidates: [two()[0]] }).some((e) => e.startsWith('group: ')));
  const four = [...two(), cand(draft({ id: 'a-a', name: 'A', uses: ['a'] })), cand(draft({ id: 'b-b', name: 'B', uses: ['b'] }))];
  assert.ok(errs({ candidates: four }).some((e) => e.startsWith('group: ')));
  const roles = [two()[0], cand(draft({ id: 'qa-three', name: 'Basia', role: 'Dev', uses: ['test-engineer'] }))];
  assert.ok(errs({ candidates: roles }).some((e) => e.startsWith('group: ') && e.includes('role')));
});

test('candidates with the same skills are rejected', () => {
  const e = errs({ candidates: [cand(draft()), cand(draft({ id: 'qa-three', name: 'Basia' }))] });
  assert.ok(e.includes('group: candidates 1 and 2 have the same skills'));
});

test('draft fields: traits, unknown fields, text rules', () => {
  const t = draft();
  const e = errs({ candidates: [cand({ ...t, traits: { ...t.traits, bogus: 1, turnsPerTask: 900 } as never, extra: 1 } as never), two()[1]] });
  assert.ok(e.some((x) => x.includes('unknown trait: bogus')));
  assert.ok(e.some((x) => x.includes('turnsPerTask')));
  assert.ok(e.some((x) => x.includes('unknown field: extra')));
  const e2 = errs({ candidates: [cand(draft({ character: 'a\n# heading', name: 'two\nlines' })), two()[1]] });
  assert.ok(e2.some((x) => x.includes('character')));
  assert.ok(e2.some((x) => x.includes('name')));
  assert.ok(errs('nope').length > 0);
});

test('candidate tools follow the hiring allowlist', () => {
  const ok = draft({ id: 'qa-ok', tools: ['Skill', 'Agent', 'Read', 'Write(Docs/Specs/**)'] });
  assert.equal(validateCandidates({ candidates: [cand(ok), two()[1]] }, ctx).ok, true);
  for (const tool of ['Bash', 'WebFetch', 'Bash(git push:*)', 'mcp__team__open_ticket', 'PowerShell']) {
    const e = errs({ candidates: [cand(draft({ tools: ['Read', tool] })), two()[1]] });
    assert.ok(e.some((x) => x.startsWith('candidate 1 (qa-two): tool ' + tool + ': ')), tool);
  }
  for (const tool of ['Read(//etc/**)', 'Edit(~/.ssh/**)', 'Write(C:/Users/**)', 'Edit(../**)', 'NotebookEdit(\\x)', 'Read(src/../../x)']) {
    const e = errs({ candidates: [cand(draft({ tools: ['Read', tool] })), two()[1]] });
    assert.ok(e.includes('candidate 1 (qa-two): tool ' + tool + ': file patterns must be repo-relative'), tool);
  }
});

test('validateToolRequest without hiring is unchanged', () => {
  assert.ok(validateToolRequest('Skill'));
  assert.ok(validateToolRequest('TodoWrite'));
  assert.equal(validateToolRequest('Skill', { hiring: true }), null);
  assert.equal(validateToolRequest('TodoWrite', { hiring: true }), null);
  assert.ok(validateToolRequest('Bash', { hiring: true }));
});

test('rendered file round-trips special text', () => {
  const d = draft({
    character: 'Says: "no" # often',
    duties: '- leads with a dash. Ünïcode. Handoff contract: to PM, x.',
    uses: ['a: b', 'c"d\\e'],
    tools: ['Read', 'Bash(git diff:*)', 'Write(Docs/"x"/**)'],
    name: 'Zoë: "Z"',
  });
  const text = renderPersonaFile(d);
  assert.ok(!text.includes('\r'));
  assert.deepEqual(parsePersona(text, d.id + '.md'), draftToPersona(d, d.id + '.md'));
});

test('rendered layout matches an existing persona', () => {
  const text = readFileSync(join(root, 'personas', 'kasia.md'), 'utf8').replace(/\r\n/g, '\n');
  const p = parsePersona(text, 'kasia.md');
  const { file: _f, team, ...rest } = p;
  assert.ok(team !== undefined, 'kasia.md names its team');
  // team and specialty sit right after role, where setLine and the hand-written files put them.
  assert.equal(renderPersonaFile({ ...rest, team }), text);
  const withSpecialty = renderPersonaFile({ ...rest, team, specialty: 'Contract tests' });
  assert.ok(withSpecialty.startsWith('---\nid: kasia\nname: Kasia\nrole: QA\nteam: qa\nspecialty: Contract tests\nmodel: sonnet\neffort: medium\ntools: ['));
});

const market = [
  { name: 'playwright', marketplace: 'mkt-a', description: 'd', installed: false },
  { name: 'dual', marketplace: 'mkt-a', description: 'd', installed: false },
  { name: 'dual', marketplace: 'mkt-b', description: 'd', installed: false },
  { name: 'have', marketplace: 'mkt-a', description: 'd', installed: true },
];

test('a not-installed catalog plugin gets an install command', () => {
  const d = draft({ uses: ['playwright:browse', 'playwright', 'dual', 'have', 'unknown-thing'] });
  const r = validateCandidates({ candidates: [cand(d), two()[1]] }, { ...ctx, marketplace: market });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const [a, b, c, e, f] = r.candidates[0]!.skills;
  assert.deepEqual(a, { name: 'playwright:browse', source: null, installed: false, install: 'claude plugin install playwright@mkt-a' });
  assert.equal(b!.install, 'claude plugin install playwright@mkt-a');
  assert.equal(c!.install, undefined);
  assert.equal(e!.install, undefined);
  assert.deepEqual(f, { name: 'unknown-thing', source: null, installed: false });
  assert.deepEqual(r.candidates[0]!.warnings, [
    'uses "playwright:browse" is not installed; the developer installs it with the command shown',
    'uses "playwright" is not installed; the developer installs it with the command shown',
    'uses "dual" is not installed; it exists in mkt-a, mkt-b, so no install command is given',
    'uses "have" is not installed; install it or drop it',
    'uses "unknown-thing" is not installed; install it or drop it',
  ]);
});

test('WebSearch and WebFetch in a draft are for the R&D role only', () => {
  const e = errs({ candidates: [cand(draft({ tools: ['Read', 'WebSearch(x)'] })), two()[1]] });
  assert.ok(e.includes('candidate 1 (qa-two): tool WebSearch(x): WebSearch and WebFetch are for the R&D role only'));
  const rnd = [cand(draft({ role: 'R&D', tools: ['WebSearch', 'WebFetch'] })), cand(draft({ id: 'rnd-two', name: 'Basia', role: 'R&D', uses: ['test-engineer'] }))];
  assert.equal(validateCandidates({ candidates: rnd }, ctx).ok, true);
});

test('a draft with WebSearch or WebFetch may hold no other tool', () => {
  const e = errs({ candidates: [cand(draft({ role: 'R&D', tools: ['Read', 'WebSearch', 'WebFetch'] })), cand(draft({ id: 'rnd-two', name: 'Basia', role: 'R&D', uses: ['test-engineer'] }))] });
  assert.ok(e.includes('candidate 1 (qa-two): tools: a persona with WebSearch or WebFetch may hold no other tool'), e.join('\n'));
  assert.equal(e.length, 1, e.join('\n'));
});

test('an R&D draft gets only the bare web tools; every other tool is still validated', () => {
  const mk = (tools: string[]) => [cand(draft({ role: 'R&D', tools })), cand(draft({ id: 'rnd-two', name: 'Basia', role: 'R&D', uses: ['test-engineer'] }))];
  for (const tool of ['WebFetch(domain:x)', ' WebSearch', 'Bash', 'Bash(git push:*)']) {
    const e = errs({ candidates: mk(['Read', tool]) });
    assert.ok(e.some((x) => x.startsWith(`candidate 1 (qa-two): tool ${tool}: `)), tool);
  }
});

test('a draft needs a team that exists', () => {
  const { team: _t, ...noTeam } = draft();
  const missing = errs({ candidates: [cand(noTeam as PersonaDraft), two()[1]] });
  assert.ok(missing.includes('candidate 1 (qa-two): team must be one of qa, dev'), missing.join('\n'));
  const unknown = errs({ candidates: [cand(draft({ team: 'ghosts' })), two()[1]] });
  assert.ok(unknown.includes('candidate 1 (qa-two): team must be one of qa, dev'), unknown.join('\n'));
  const none = validateCandidates({ candidates: two() }, { ...ctx, teams: [] });
  assert.equal(none.ok, false);
  if (!none.ok) assert.ok(none.errors.some((e) => e.includes('team must be one of') && e.includes('no teams defined')), none.errors.join('\n'));
});

test('specialty is optional, single line, at most 120', () => {
  assert.equal(validateCandidates({ candidates: [cand(draft({ specialty: 'Payment flows' })), two()[1]] }, ctx).ok, true);
  assert.equal(validateCandidates({ candidates: [cand(draft({ specialty: 'x'.repeat(120) })), two()[1]] }, ctx).ok, true);
  const long = errs({ candidates: [cand(draft({ specialty: 'x'.repeat(121) })), two()[1]] });
  assert.ok(long.includes('candidate 1 (qa-two): specialty must be at most 120 characters'), long.join('\n'));
  const multi = errs({ candidates: [cand(draft({ specialty: 'a\nb' })), two()[1]] });
  assert.ok(multi.includes('candidate 1 (qa-two): specialty must be a single line'), multi.join('\n'));
  const blank = errs({ candidates: [cand(draft({ specialty: '  ' })), two()[1]] });
  assert.ok(blank.includes('candidate 1 (qa-two): specialty must be a non-empty string'), blank.join('\n'));
});

test('two candidates of one role may differ only by specialty and uses', () => {
  const group = [
    cand(draft({ specialty: 'Payment flows' })),
    cand(draft({ id: 'qa-three', name: 'Basia', specialty: 'Onboarding', uses: ['test-engineer'] })),
  ];
  assert.equal(validateCandidates({ candidates: group }, ctx).ok, true);
  const same = errs({ candidates: [cand(draft({ specialty: 'A' })), cand(draft({ id: 'qa-three', name: 'Basia', specialty: 'B' }))] });
  assert.ok(same.includes('group: candidates 1 and 2 have the same skills'), same.join('\n'));
});

test('renderPersonaFile quotes a team id that YAML would read as a non-string', () => {
  for (const team of ['123', 'no', 'null', '0x1', 'on']) {
    const p = parsePersona(renderPersonaFile(draft({ team })), 'qa-two.md');
    assert.equal(p.team, team);
  }
});

test('renderPersonaFile writes team and specialty', () => {
  const d = draft({ specialty: 'Flows: "checkout" & refunds' });
  const text = renderPersonaFile(d);
  assert.ok(/\nrole: [^\n]*\nteam: qa\nspecialty: [^\n]*\nmodel: /.test(text), text);
  const p = parsePersona(text, 'qa-two.md');
  assert.equal(p.team, 'qa');
  assert.equal(p.specialty, 'Flows: "checkout" & refunds');
  assert.deepEqual(p, draftToPersona(d, 'qa-two.md'));
  const plain = parsePersona(renderPersonaFile(draft()), 'qa-two.md');
  assert.equal(plain.team, 'qa');
  assert.equal(plain.specialty, undefined);
  assert.ok(!renderPersonaFile(draft()).includes('specialty'));
});
