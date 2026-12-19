import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendPersonaDuties, appendPersonaTools, appendPersonaUse, applyCompactFocus, applyPersonaEdit, applyPersonaSections, UnsupportedLayout, validatePersonaEdit } from '../src/personas-edit.ts';
import { parsePersona } from '../src/personas.ts';
import { ChangeLog } from '../src/state/changes.ts';
import type { Change } from '../src/types.ts';

const FIXTURE = `---
id: zed
name: Zed
role: Developer
# keep this comment
model: sonnet
effort: medium
tools: ["Read", 'Grep', Edit]
uses:
  - unit-implementer
traits:
  plan: per-unit
  selfReview: checklist
  tests: gates
  asksWhen: blocked
  turnsPerTask: 40 # trailing note
  maxActiveTickets: 5
compact_focus:
  keep:
    - decisions
  drop:
    - raw tool output
---

## Character

Short and direct.

## Duties

Writes code.
`;

function setup(eol: '\n' | '\r\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedit-'));
  const file = path.join(dir, 'zed.md');
  const text = FIXTURE.replace(/\n/g, eol);
  fs.writeFileSync(file, text);
  return { dir, file, text, p: parsePersona(text, 'zed.md') };
}

for (const eol of ['\n', '\r\n'] as const) {
  test(`edit keeps comments, other keys and the body (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
    const { file, text, p } = setup(eol);
    applyPersonaEdit(file, p, { effort: 'low' });
    const after = fs.readFileSync(file, 'utf8');
    const a = text.split(eol);
    const b = after.split(eol);
    assert.equal(b.length, a.length);
    const diff = a.map((line, i) => [line, b[i]]).filter(([x, y]) => x !== y);
    assert.deepEqual(diff, [['effort: medium', 'effort: low']]);
    assert.equal(after.includes('\r\n'), eol === '\r\n');
  });
}

test('edit updates the in-memory persona and returns changes', () => {
  const { file, p } = setup('\n');
  const changes = applyPersonaEdit(file, p, { traits: { turnsPerTask: 30 } });
  assert.equal(changes.length, 1);
  const { at, ...rest } = changes[0]!;
  assert.deepEqual(rest, { persona: 'zed', field: 'traits.turnsPerTask', from: '40', to: '30', by: 'you' });
  assert.ok(!Number.isNaN(Date.parse(at)));
  assert.equal(p.traits.turnsPerTask, 30);
  assert.equal(parsePersona(fs.readFileSync(file, 'utf8'), 'zed.md').traits.turnsPerTask, 30);
});

test('edit changes model, effort and several traits, one change each', () => {
  const { file, p } = setup('\r\n');
  const changes = applyPersonaEdit(file, p, { model: 'opus', effort: 'max', traits: { plan: 'none', asksWhen: 'blocked' } });
  assert.deepEqual(changes.map((c) => c.field), ['model', 'effort', 'traits.plan']);
  assert.equal(p.model, 'opus');
  assert.equal(p.traits.plan, 'none');
});

test('unchanged values write nothing', async () => {
  const { file, p } = setup('\n');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(file, old, old);
  const before = fs.statSync(file).mtimeMs;
  assert.deepEqual(applyPersonaEdit(file, p, { effort: 'medium' }), []);
  assert.equal(fs.statSync(file).mtimeMs, before);
});

test('validatePersonaEdit enforces the value table', () => {
  const { p } = setup('\n');
  const err = (e: unknown) => { const r = validatePersonaEdit(p, e); return r.ok ? null : r.error; };
  assert.equal(err({}), 'nothing to change');
  assert.equal(err({ traits: {} }), 'nothing to change');
  assert.equal(err({ traits: { speed: 1 } }), 'unknown field: traits.speed');
  assert.equal(err({ speed: 1 }), 'unknown field: speed');
  assert.ok(err({ effort: 'ultra' }));
  assert.ok(err({ model: 'gpt' }));
  assert.ok(err({ traits: { turnsPerTask: 0 } }));
  assert.ok(err({ traits: { turnsPerTask: 501 } }));
  assert.ok(err({ traits: { turnsPerTask: 1.5 } }));
  assert.ok(err({ traits: { maxActiveTickets: 21 } }));
  assert.ok(err({ traits: { plan: 'sometimes' } }));
  assert.ok(err('x'));
  assert.ok(err([]));
  for (const ok of [{ model: 'haiku' }, { model: 'sonnet' }, { model: 'opus' }, { model: 'sonnet' }, { effort: 'xhigh' }, { traits: { turnsPerTask: 500, maxActiveTickets: 1 } }]) {
    assert.equal(validatePersonaEdit(p, ok).ok, true, JSON.stringify(ok));
  }
  const odd = { ...p, model: 'claude-special' };
  assert.equal(validatePersonaEdit(odd, { model: 'claude-special' }).ok, true);
});

test('change log lists newest first', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chlog-'));
  const log = new ChangeLog(dir);
  assert.deepEqual(log.list('zed'), []);
  const c = (field: string, at: string): Change => ({ persona: 'zed', field, from: 'a', to: 'b', by: 'you', at });
  log.append([c('effort', '2026-01-01T00:00:00.000Z')]);
  log.append([c('model', '2026-01-02T00:00:00.000Z'), c('traits.plan', '2026-01-02T00:00:00.000Z')]);
  assert.deepEqual(log.list('zed').map((x) => x.field), ['traits.plan', 'model', 'effort']);
  assert.deepEqual(log.list('other'), []);
});

test('a column-0 comment inside the traits block does not end the block', () => {
  const text = FIXTURE.replace('  tests: gates\n', '# a note at column 0\n  tests: gates\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedit-'));
  const file = path.join(dir, 'zed.md');
  fs.writeFileSync(file, text);
  const p = parsePersona(text, 'zed.md');
  applyPersonaEdit(file, p, { traits: { asksWhen: 'any-ambiguity' } });
  assert.equal(parsePersona(fs.readFileSync(file, 'utf8'), 'zed.md').traits.asksWhen, 'any-ambiguity');
});

test('prototype keys are unknown fields, not crashes', () => {
  const { p } = setup('\n');
  for (const k of ['constructor', '__proto__', 'toString']) {
    const r = validatePersonaEdit(p, JSON.parse(`{"traits":{"${k}":"x"}}`));
    assert.deepEqual(r, { ok: false, error: `unknown field: traits.${k}` });
  }
});

test('a layout the editor cannot edit throws UnsupportedLayout and writes nothing', () => {
  const text = FIXTURE.replace(/traits:\n(  .*\n)+/, 'traits: { plan: per-unit, selfReview: checklist, tests: gates, asksWhen: blocked, turnsPerTask: 40, maxActiveTickets: 5 }\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedit-'));
  const file = path.join(dir, 'zed.md');
  fs.writeFileSync(file, text);
  const p = parsePersona(text, 'zed.md');
  assert.throws(() => applyPersonaEdit(file, p, { traits: { plan: 'none' } }), (e: unknown) => e instanceof UnsupportedLayout && /cannot edit traits\.plan: the persona file uses a layout this editor does not support/.test(e.message));
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('a failed rename removes the temporary file', (t) => {
  const { dir, file, text, p } = setup('\n');
  t.mock.method(fs, 'renameSync', () => { throw new Error('boom'); });
  assert.throws(() => applyPersonaEdit(file, p, { effort: 'low' }), /boom/);
  t.mock.restoreAll();
  assert.deepEqual(fs.readdirSync(dir), ['zed.md']);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

for (const eol of ['\n', '\r\n'] as const) {
  test(`section writer replaces Duties and keeps frontmatter and line endings (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
    const { file, text, p } = setup(eol);
    const fmEnd = text.indexOf('---', 3) + 3;
    const changes = applyPersonaSections(file, p, { duties: 'Reviews code.\nAsks first.', character: p.character }, 'feedback FB-001');
    assert.equal(changes.length, 1);
    assert.equal(changes[0]!.field, 'duties');
    assert.equal(changes[0]!.from, 'Writes code.');
    assert.equal(changes[0]!.to, 'Reviews code.\nAsks first.');
    assert.equal(changes[0]!.by, 'feedback FB-001');
    const after = fs.readFileSync(file, 'utf8');
    assert.equal(after.slice(0, fmEnd), text.slice(0, fmEnd));
    assert.equal(after.split(eol).join('\n').includes('\r'), false);
    assert.equal(after.replace(/\r\n/g, '\n').includes('\n'), true);
    if (eol === '\r\n') assert.equal(/[^\r]\n/.test(after), false);
    else assert.equal(after.includes('\r'), false);
    const re = parsePersona(after, 'zed.md');
    assert.equal(re.duties.replace(/\r\n/g, '\n'), 'Reviews code.\nAsks first.');
    assert.equal(re.character, 'Short and direct.');
    assert.equal(p.duties.replace(/\r\n/g, '\n'), 'Reviews code.\nAsks first.');
    assert.deepEqual(applyPersonaSections(file, p, { duties: 'Reviews code.\nAsks first.' }, 'you'), []);
  });
}

test('section writer refuses headings and oversized text and writes nothing', () => {
  const { file, text, p } = setup('\n');
  const bads = [
    { duties: 'ok\n# Title' }, { character: 'fine\n## Sneaky' }, { duties: '   ' }, { character: '' },
    { character: 'x'.repeat(601) }, { duties: 'y'.repeat(1501) }, { character: 'good', duties: '# bad' },
  ];
  for (const s of bads) assert.throws(() => applyPersonaSections(file, p, s, 'you'), UnsupportedLayout);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.equal(p.character, 'Short and direct.');
  assert.equal(applyPersonaSections(file, p, { character: 'x'.repeat(600), duties: 'y'.repeat(1500) }, 'you').length, 2);
});

test('applyPersonaEdit records who made the change', () => {
  const a = setup('\n');
  assert.equal(applyPersonaEdit(a.file, a.p, { effort: 'low' })[0]!.by, 'you');
  const b = setup('\n');
  assert.equal(applyPersonaEdit(b.file, b.p, { effort: 'low' }, 'feedback FB-002')[0]!.by, 'feedback FB-002');
});

for (const eol of ['\n', '\r\n'] as const) {
  test(`section writer handles '---', trailing whitespace and fenced indented headings (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
    const { file, text, p } = setup(eol);
    const fmEnd = text.indexOf('---', 3) + 3;
    const duties = 'Rules:\n---\nkeep  \n```\n    ## x\n```';
    const character = 'Calm.   \n\n\n';
    const changes = applyPersonaSections(file, p, { duties, character }, 'you');
    assert.equal(changes.length, 2);
    const after = fs.readFileSync(file, 'utf8');
    assert.equal(after.slice(0, fmEnd), text.slice(0, fmEnd));
    const re = parsePersona(after, 'zed.md');
    assert.equal(re.duties.replace(/\r\n/g, '\n'), duties);
    assert.equal(re.character.replace(/\r\n/g, '\n'), 'Calm.');
    assert.equal(after.endsWith(eol), true);
  });
}

for (const eol of ['\n', '\r\n'] as const) {
  test(`appendPersonaUse adds a quoted last uses item and is idempotent (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
    const { file } = setup(eol);
    assert.deepEqual(appendPersonaUse(file, 'caveman:caveman'), { changed: true });
    const after = fs.readFileSync(file, 'utf8');
    assert.ok(after.includes(`  - unit-implementer${eol}  - "caveman:caveman"${eol}traits:`));
    if (eol === '\r\n') assert.equal(/[^\r]\n/.test(after), false);
    assert.deepEqual(parsePersona(after, 'zed.md').uses, ['unit-implementer', 'caveman:caveman']);
    assert.deepEqual(appendPersonaUse(file, 'caveman:caveman'), { changed: false });
    assert.equal(fs.readFileSync(file, 'utf8'), after);
  });
}

test('appendPersonaUse leaves a plain name unquoted', () => {
  const { file } = setup('\n');
  appendPersonaUse(file, 'my-skill');
  assert.ok(fs.readFileSync(file, 'utf8').includes('\n  - my-skill\n'));
});

test('appendPersonaUse refuses a flow-style or missing uses list and leaves the file alone', () => {
  const { dir } = setup('\n');
  const flow = path.join(dir, 'flow.md');
  fs.writeFileSync(flow, FIXTURE.replace('uses:\n  - unit-implementer', 'uses: [a, b]'));
  const before = fs.readFileSync(flow, 'utf8');
  assert.throws(() => appendPersonaUse(flow, 'x'), UnsupportedLayout);
  const none = path.join(dir, 'none.md');
  fs.writeFileSync(none, FIXTURE.replace('uses:\n  - unit-implementer\n', ''));
  assert.throws(() => appendPersonaUse(none, 'x'), UnsupportedLayout);
  assert.equal(fs.readFileSync(flow, 'utf8'), before);
});

test('appendPersonaUse round-trips entries with YAML-significant characters and bare scalars', () => {
  for (const entry of ['*-check skills', 'a # b', 'true', '123', '? x', '`x`', '- x', 'p:q']) {
    const { file } = setup('\n');
    assert.deepEqual(appendPersonaUse(file, entry), { changed: true }, entry);
    assert.deepEqual(parsePersona(fs.readFileSync(file, 'utf8'), 'zed.md').uses, ['unit-implementer', entry], entry);
  }
});

test('appendPersonaUse appends after a quoted last item when uses is not the last key', () => {
  const { dir } = setup('\n');
  fs.mkdirSync(path.join(dir, 'q'));
  const f = path.join(dir, 'q', 'zed.md');
  fs.writeFileSync(f, FIXTURE.replace('  - unit-implementer\n', '  - unit-implementer\n  - "a:b"\n'));
  appendPersonaUse(f, 'c:d');
  const after = fs.readFileSync(f, 'utf8');
  assert.ok(after.includes('  - "a:b"\n  - "c:d"\ntraits:'));
  assert.deepEqual(parsePersona(after, 'zed.md').uses, ['unit-implementer', 'a:b', 'c:d']);
});

for (const eol of ['\n', '\r\n'] as const) {
  test(`applyCompactFocus replaces the block, round-trips and is idempotent (${eol === '\n' ? 'LF' : 'CRLF'})`, () => {
    const { file } = setup(eol);
    const focus = { keep: ['decisions', 'open questions'], drop: ['raw tool output', 'true'] };
    assert.deepEqual(applyCompactFocus(file, focus), { changed: true });
    const after = fs.readFileSync(file, 'utf8');
    assert.deepEqual(parsePersona(after, 'zed.md').compactFocus, focus);
    assert.ok(after.includes(`  keep:${eol}    - decisions${eol}    - "open questions"${eol}  drop:`));
    assert.ok(after.includes(`${eol}---${eol}${eol}## Character`));
    if (eol === '\r\n') assert.equal(/[^\r]\n/.test(after), false);
    assert.deepEqual(applyCompactFocus(file, focus), { changed: false });
    assert.equal(fs.readFileSync(file, 'utf8'), after);
  });
}

test('applyCompactFocus refuses a flow-style or missing block and leaves the file alone', () => {
  const { dir } = setup('\n');
  const flow = path.join(dir, 'flow.md');
  fs.writeFileSync(flow, FIXTURE.replace(/compact_focus:[\s\S]*?\n---/, 'compact_focus: { keep: [a], drop: [b] }\n---'));
  const before = fs.readFileSync(flow, 'utf8');
  assert.throws(() => applyCompactFocus(flow, { keep: ['x'], drop: [] }), UnsupportedLayout);
  assert.equal(fs.readFileSync(flow, 'utf8'), before);
  const none = path.join(dir, 'none.md');
  fs.writeFileSync(none, FIXTURE.replace(/compact_focus:[\s\S]*?\n---/, '---'));
  assert.throws(() => applyCompactFocus(none, { keep: ['x'], drop: [] }), UnsupportedLayout);
});

test('applyCompactFocus replaces only its block when another key follows', () => {
  const { dir } = setup('\n');
  fs.mkdirSync(path.join(dir, 'after'));
  const f = path.join(dir, 'after', 'zed.md');
  const block = 'compact_focus:\n  keep:\n    - decisions\n  drop:\n    - raw tool output\n';
  const text = FIXTURE.replace(block, '').replace('traits:\n', `${block}traits:\n`);
  fs.writeFileSync(f, text);
  assert.deepEqual(applyCompactFocus(f, { keep: ['a'], drop: ['b'] }), { changed: true });
  const after = fs.readFileSync(f, 'utf8');
  assert.ok(after.includes('compact_focus:\n  keep:\n    - a\n  drop:\n    - b\ntraits:\n  plan: per-unit'));
  assert.deepEqual(parsePersona(after, 'zed.md').compactFocus, { keep: ['a'], drop: ['b'] });
  assert.equal(after.slice(0, after.indexOf('compact_focus:')), text.slice(0, text.indexOf('compact_focus:')));
});

const QA = [{ id: 'qa', name: 'Quality' }, { id: 'dev', name: 'Dev' }];

test('edit sets team and specialty, inserted after the role line', () => {
  for (const eol of ['\n', '\r\n'] as const) {
    const { file, text, p } = setup(eol);
    const spec = 'Perf: hot paths #1 "fast"';
    const changes = applyPersonaEdit(file, p, { team: 'qa', specialty: spec });
    const after = fs.readFileSync(file, 'utf8');
    const a = text.split(eol);
    const b = after.split(eol);
    const role = a.indexOf('role: Developer');
    assert.deepEqual(b.slice(role + 1, role + 3), ['team: qa', `specialty: ${JSON.stringify(spec)}`]);
    assert.deepEqual([...b.slice(0, role + 1), ...b.slice(role + 3)], a);
    const re = parsePersona(after, 'zed.md');
    assert.equal(re.team, 'qa');
    assert.equal(re.specialty, spec);
    assert.equal(p.team, 'qa');
    assert.equal(p.specialty, spec);
    assert.deepEqual(changes.map((c) => [c.field, c.from, c.to]), [['team', '', 'qa'], ['specialty', '', spec]]);
  }
});

test('edit replaces an existing team line and keeps CRLF', () => {
  const { file, p } = setup('\r\n');
  applyPersonaEdit(file, p, { team: 'qa', specialty: 'Old #1' });
  const changes = applyPersonaEdit(file, p, { team: 'dev', specialty: 'New one' });
  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /\r\nteam: dev\r\nspecialty: New one\r\n/);
  assert.equal((after.match(/^team:/gm) ?? []).length, 1);
  assert.equal(after.replace(/\r\n/g, '').includes('\n'), false);
  assert.deepEqual(changes.map((c) => [c.field, c.from, c.to]), [['team', 'qa', 'dev'], ['specialty', 'Old #1', 'New one']]);
});

test('validate refuses a team outside the given teams, a bad specialty and unknown fields', () => {
  const { p } = setup('\n');
  const msg = (e: unknown, teams?: typeof QA) => { const r = validatePersonaEdit(p, e, teams); return r.ok ? 'ok' : r.error; };
  assert.equal(msg({ team: 'ops' }, QA), 'team must be one of qa, dev');
  assert.equal(msg({ team: 'qa' }, QA), 'ok');
  assert.equal(msg({ team: '' }, QA), 'team must be one of qa, dev');
  assert.equal(msg({ team: 'qa' }), 'team must be one of ');
  assert.match(msg({ specialty: 'x'.repeat(121) }), /specialty must be a single line/);
  assert.match(msg({ specialty: 'a\nb' }), /specialty must be a single line/);
  assert.match(msg({ specialty: '' }), /specialty must be a single line/);
  assert.equal(msg({ specialty: 'x'.repeat(120) }), 'ok');
  assert.equal(msg({ role: 'Boss' }, QA), 'unknown field: role');
});

const TOOLS_FIXTURE = `---
id: zed
name: Zed
role: Developer
model: sonnet
effort: medium
tools: [Read, "Bash(dotnet test:*)"]
uses:
  - unit-implementer
traits:
  plan: per-unit
  selfReview: checklist
  tests: gates
  asksWhen: blocked
  turnsPerTask: 40
  maxActiveTickets: 5
compact_focus:
  keep:
    - decisions
  drop:
    - raw tool output
---

## Character

Short and direct.

## Duties

Writes code.
`;

function setupText(text: string, eol: '\n' | '\r\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedit-'));
  const file = path.join(dir, 'zed.md');
  const t = text.replace(/\n/g, eol);
  fs.writeFileSync(file, t);
  return { file, text: t, p: parsePersona(t, 'zed.md') };
}

test('appendPersonaTools round-trips patterns and keeps CRLF', () => {
  const { file, text, p } = setupText(TOOLS_FIXTURE, '\r\n');
  const changes = appendPersonaTools(file, p, ['Bash(git diff:*)', 'Read', 'Write(Docs/Specs/**)'], 'training TR-001');
  const after = fs.readFileSync(file, 'utf8');
  assert.deepEqual(parsePersona(after, 'zed.md').tools, ['Read', 'Bash(dotnet test:*)', 'Bash(git diff:*)', 'Write(Docs/Specs/**)']);
  assert.deepEqual(p.tools, ['Read', 'Bash(dotnet test:*)', 'Bash(git diff:*)', 'Write(Docs/Specs/**)']);
  const a = text.split('\r\n');
  const b = after.split('\r\n');
  assert.equal(b.length, a.length);
  const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
  assert.equal(diff.length, 1);
  assert.equal(diff[0]![0], 'tools: [Read, "Bash(dotnet test:*)"]');
  assert.equal(changes.length, 1);
  const { at: _at, ...rest } = changes[0]!;
  assert.deepEqual(rest, { persona: 'zed', field: 'tools', from: 'Read, Bash(dotnet test:*)', to: 'Read, Bash(dotnet test:*), Bash(git diff:*), Write(Docs/Specs/**)', by: 'training TR-001' });
});

test('appendPersonaTools with only held tools changes nothing', () => {
  const { file, text, p } = setupText(TOOLS_FIXTURE, '\n');
  assert.deepEqual(appendPersonaTools(file, p, ['Read'], 'x'), []);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('appendPersonaTools refuses a block-list tools layout', () => {
  const { file, p } = setupText(TOOLS_FIXTURE.replace('tools: [Read, "Bash(dotnet test:*)"]', 'tools:\n  - Read'), '\n');
  assert.throws(() => appendPersonaTools(file, p, ['Grep'], 'x'), UnsupportedLayout);
});

test('appendPersonaDuties keeps the rest of the file byte for byte', () => {
  const { file, text, p } = setupText(TOOLS_FIXTURE, '\r\n');
  const changes = appendPersonaDuties(file, p, 'Also reviews.', 'training TR-001');
  const after = fs.readFileSync(file, 'utf8');
  assert.equal(after, text.replace('Writes code.', 'Writes code.\r\n\r\nAlso reviews.'));
  assert.equal(p.duties.replace(/\r\n/g, '\n'), 'Writes code.\n\nAlso reviews.');
  assert.deepEqual(changes.map((c) => [c.field, c.by]), [['duties', 'training TR-001']]);
});

test('appendPersonaDuties inserts before the handoff contract', () => {
  const { file, p } = setupText(TOOLS_FIXTURE.replace('Writes code.\n', 'Writes code.\n\nHandoff contract: to the PM.\n'), '\n');
  appendPersonaDuties(file, p, 'Also reviews.', 'x');
  assert.match(fs.readFileSync(file, 'utf8'), /Writes code\.\n\nAlso reviews\.\n\nHandoff contract: to the PM\.\n$/);
});
