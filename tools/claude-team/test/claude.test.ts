import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArgs, interviewTools, teamTools } from '../src/claude/args.ts';
import { parseLine } from '../src/claude/stream.ts';
import type { RunEvent } from '../src/claude/stream.ts';
import { runTurn } from '../src/claude/runner.ts';
import type { Persona } from '../src/types.ts';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const FAKE = fixture('fake-claude.mjs');

const persona: Persona = {
  id: 'bartek', name: 'Bartek', role: 'developer', model: 'sonnet', effort: 'high',
  tools: ['Read', 'Grep', 'Bash(dotnet build:*)'], uses: [],
  traits: { plan: 'per-unit', selfReview: 'checklist', tests: 'gates', asksWhen: 'blocked', turnsPerTask: 20, maxActiveTickets: 5 },
  compactFocus: { keep: [], drop: [] }, character: 'c', duties: 'd', file: 'bartek.md',
};

const base = { persona, sessionId: 'sid-1', promptFile: 'p.md', mcpConfigFile: 'm.json' };

function run(stream: string, extra: { maxTurns?: number; bin?: string; exit?: string; argvOut?: string; noStream?: boolean; timeoutMs?: number; hang?: boolean } = {}) {
  const events: RunEvent[] = [];
  if (extra.noStream) delete process.env.FAKE_STREAM; else process.env.FAKE_STREAM = fixture(stream);
  process.env.FAKE_EXIT = extra.exit ?? '0';
  if (extra.hang) process.env.FAKE_HANG = '1'; else delete process.env.FAKE_HANG;
  if (extra.argvOut) process.env.FAKE_ARGV_OUT = extra.argvOut; else delete process.env.FAKE_ARGV_OUT;
  const p = runTurn({
    bin: extra.bin ?? process.execPath, args: [FAKE], cwd: process.cwd(), input: 'hello',
    maxTurns: extra.maxTurns ?? 20, timeoutMs: extra.timeoutMs, onEvent: (e) => events.push(e),
  });
  return p.then((r) => ({ r, events }));
}

test('interviewTools keeps read and web tools only', () => {
  assert.deepEqual(
    interviewTools(['Read', 'Edit(src/**)', 'Bash(npm test:*)', 'Grep', 'Glob', 'Skill', 'Write', 'WebFetch']),
    ['Read', 'Grep', 'Glob', 'Skill', 'WebFetch'],
  );
  assert.deepEqual(interviewTools(['Read(src/**)', 'Read', 'NotebookEdit']), ['Read']);
});

test('buildArgs with team false leaves out team tools', () => {
  const without = buildArgs({ ...base, started: false, team: false });
  assert.equal(without.some((a) => a.startsWith('mcp__team__')), false);
  const withTeam = buildArgs({ ...base, started: false });
  assert.ok(withTeam.includes('mcp__team__post_message'));
});

test('first turn uses session-id, later resume', () => {
  const first = buildArgs({ ...base, started: false });
  assert.ok(first.includes('--session-id'));
  assert.ok(!first.includes('--resume'));
  assert.equal(first[first.indexOf('--session-id') + 1], 'sid-1');
  const later = buildArgs({ ...base, started: true });
  assert.ok(later.includes('--resume'));
  assert.ok(!later.includes('--session-id'));
  const i = first.indexOf('--allowedTools');
  assert.deepEqual(first.slice(i + 1), [
    'Read', 'Grep', 'Bash(dotnet build:*)',
    'mcp__team__propose_agreement', 'mcp__team__post_message', 'mcp__team__read_channel', 'mcp__team__request_approval', 'mcp__team__record_fit',
    'mcp__team__propose_brainstorm', 'mcp__team__submit_ideas', 'mcp__team__note_direct_task',
  ]);
  // --tools limits the built-in tools to the persona's own (patterns stripped, de-duplicated) plus TodoWrite.
  assert.equal(first[first.indexOf('--tools') + 1], 'Read,Grep,Bash,TodoWrite');
  assert.ok(first.indexOf('--tools') < i);
  assert.equal(first[0], '-p');
  assert.deepEqual(first.slice(1, 4), ['--output-format', 'stream-json', '--verbose']);
  assert.ok(first.join(' ').includes('--model sonnet --effort high --permission-mode dontAsk'));
  assert.ok(first.join(' ').includes('--mcp-config m.json --strict-mcp-config'));
  assert.ok(first.join(' ').includes('--append-system-prompt-file p.md'));
});

test('parses fixture stream', () => {
  const events = readFileSync(fixture('stream-ok.jsonl'), 'utf8').split('\n').flatMap(parseLine);
  const activities = events.filter((e) => e.kind === 'activity');
  assert.equal(activities.length, 1);
  assert.match((activities[0] as { text: string }).text, /^Read /);
  assert.equal(events[0].kind, 'init');
  const last = events.at(-1);
  assert.deepEqual(last, { kind: 'result', ok: true, text: 'Hi, I am Bartek.', costUsd: 0.01 });
});

test('parses context usage', () => {
  const line = JSON.stringify({ type: 'assistant', message: { content: [], usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 5 } } });
  assert.deepEqual(parseLine(line), [{ kind: 'usage', contextTokens: 1015 }, { kind: 'assistant-turn' }]);
});

test('parseLine ignores garbage and other system lines', () => {
  assert.deepEqual(parseLine('not json'), []);
  assert.deepEqual(parseLine(''), []);
  assert.deepEqual(parseLine('{"type":"system","subtype":"hook"}'), []);
});

test('runner returns result text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ct-'));
  const argvOut = join(dir, 'argv.json');
  const { r } = await run('stream-ok.jsonl', { argvOut });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Hi, I am Bartek.');
  assert.equal(r.sessionCreated, true);
  assert.equal(r.contextTokens, 12324);
  assert.deepEqual(JSON.parse(readFileSync(argvOut, 'utf8')), []);
});

test('parseLine reads permission denials from the result', () => {
  const line = JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, result: 'x',
    permission_denials: [
      { tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'cd src && npm test', description: 'd' } },
      { tool_name: 'Write', tool_use_id: 't2', tool_input: { file_path: 'a.ts', content: 'y' } },
      { tool_use_id: 'bad' },
    ],
  });
  assert.deepEqual(parseLine(line), [{
    kind: 'result', ok: true, text: 'x',
    denials: [
      { tool: 'Bash', input: 'cd src && npm test' },
      { tool: 'Write', input: '{"file_path":"a.ts","content":"y"}' },
    ],
  }]);
});

test('runner returns permission denials', async () => {
  const { r } = await run('stream-denied.jsonl');
  assert.equal(r.ok, true);
  assert.deepEqual(r.denials, [{ tool: 'Bash', input: 'cd src && npm test' }]);
});

test('runner reports error result', async () => {
  const { r } = await run('stream-error.jsonl');
  assert.equal(r.ok, false);
  assert.match(r.text, /usage limit/);
});

test('runner stops at turn cap', async () => {
  const { r } = await run('stream-turns.jsonl', { maxTurns: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.text, 'Stopped: turn cap of 1 reached.');
});

test('runner reports non-zero exit without result', async () => {
  process.env.FAKE_STDERR = 'boom: bad flag';
  const { r } = await run('stream-none.jsonl', { exit: '3', noStream: true });
  delete process.env.FAKE_STDERR;
  assert.equal(r.ok, false);
  assert.match(r.text, /boom: bad flag/);
  assert.equal(r.sessionCreated, false);
});

test('runner survives missing binary', async () => {
  const { r } = await run('stream-ok.jsonl', { bin: 'definitely-not-claude' });
  assert.equal(r.ok, false);
  assert.match(r.text, /Cannot start claude/);
  assert.equal(r.sessionCreated, false);
});

test('assistant lines sharing a message id count as one turn', async () => {
  const turns = readFileSync(fixture('stream-blocks.jsonl'), 'utf8').split('\n').flatMap(parseLine)
    .filter((e) => e.kind === 'assistant-turn');
  assert.equal(turns.length, 3);
  const ok = await run('stream-blocks.jsonl', { maxTurns: 2 });
  assert.equal(ok.r.ok, true);
  assert.equal(ok.r.text, 'Done.');
  const capped = await run('stream-blocks.jsonl', { maxTurns: 1 });
  assert.equal(capped.r.text, 'Stopped: turn cap of 1 reached.');
});

test('result without text reports its subtype', () => {
  const line = JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: false });
  assert.deepEqual(parseLine(line), [{ kind: 'result', ok: false, text: 'claude ended with error_max_turns' }]);
});

test('runner kills a hung turn after the timeout and resolves once', async () => {
  const started = Date.now();
  const { r } = await run('stream-ok.jsonl', { hang: true, timeoutMs: 300 });
  delete process.env.FAKE_HANG;
  assert.equal(r.ok, false);
  assert.equal(r.text, 'Stopped: turn timed out after 1 min.');
  assert.ok(Date.now() - started < 5000);
});

test('a throwing onEvent consumer does not crash the runner', async () => {
  process.env.FAKE_STREAM = fixture('stream-ok.jsonl');
  process.env.FAKE_EXIT = '0';
  delete process.env.FAKE_HANG;
  delete process.env.FAKE_ARGV_OUT;
  const seen: string[] = [];
  const r = await runTurn({
    bin: process.execPath, args: [FAKE], cwd: process.cwd(), input: 'hello', maxTurns: 20,
    onEvent: (e) => { seen.push(e.kind); if (e.kind === 'init') throw new Error('EBUSY: rename locked'); },
  });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Hi, I am Bartek.');
  assert.equal(r.sessionCreated, true);
  assert.ok(seen.includes('result'));
});

test('PM gets open_ticket, others do not', () => {
  const common = [
    'mcp__team__propose_agreement', 'mcp__team__post_message', 'mcp__team__read_channel', 'mcp__team__request_approval', 'mcp__team__record_fit',
    'mcp__team__propose_brainstorm', 'mcp__team__submit_ideas',
  ];
  assert.deepEqual(teamTools({ ...persona, role: 'PM' }), [...common, 'mcp__team__open_ticket', 'mcp__team__retitle_ticket', 'mcp__team__open_draft_pr']);
  assert.deepEqual(teamTools({ ...persona, role: 'PO' }), [...common, 'mcp__team__note_direct_task', 'mcp__team__set_lineup', 'mcp__team__propose_outcome', 'mcp__team__close_brainstorm']);
  assert.deepEqual(teamTools(persona), [...common, 'mcp__team__note_direct_task']);
});

test('built-in tools come from the persona tools, never the team MCP tools', () => {
  const p: Persona = { ...persona, tools: ['Read', 'Bash(git diff:*)', 'Bash(git log:*)', 'Edit(Docs/Specs/**)', 'Agent', 'TodoWrite', 'Edit'] };
  const args = buildArgs({ ...base, persona: p, started: false });
  assert.equal(args.filter((a) => a === '--tools').length, 1);
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Bash,Edit,Agent,TodoWrite');
  assert.ok(!args[args.indexOf('--tools') + 1].includes('mcp__'));
});

test('ola and tomek may dispatch agents', async () => {
  const { loadPersonas } = await import('../src/personas.ts');
  const all = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
  for (const id of ['ola', 'tomek']) assert.ok(all.find((p) => p.id === id)!.tools.includes('Agent'), id);
});

test('team tools by role', () => {
  assert.ok(teamTools({ ...persona, role: 'PM' }).includes('mcp__team__open_draft_pr'));
  assert.ok(!teamTools({ ...persona, role: 'Developer' }).includes('mcp__team__open_draft_pr'));
  assert.ok(!teamTools({ ...persona, role: 'QA' }).includes('mcp__team__open_draft_pr'));
  assert.ok(teamTools({ ...persona, role: 'Developer' }).includes('mcp__team__declare_files'));
  assert.ok(!teamTools({ ...persona, role: 'PM' }).includes('mcp__team__declare_files'));
  assert.ok(!teamTools({ ...persona, role: 'QA' }).includes('mcp__team__declare_files'));
  assert.ok(!teamTools({ ...persona, role: 'PM' }).includes('mcp__team__note_direct_task'));
  for (const role of ['PO', 'TechLead', 'Architect', 'Developer', 'QA']) assert.ok(teamTools({ ...persona, role }).includes('mcp__team__note_direct_task'));
  for (const role of ['PM', 'Developer', 'QA']) assert.ok(teamTools({ ...persona, role }).includes('mcp__team__request_approval'));
  assert.ok(teamTools({ ...persona, role: 'HR' }).includes('mcp__team__list_skills'));
  assert.ok(teamTools({ ...persona, role: 'HR' }).includes('mcp__team__make_candidates'));
  for (const role of ['PM', 'Developer', 'QA']) assert.ok(!teamTools({ ...persona, role }).includes('mcp__team__make_candidates'));
  for (const tool of ['propose_change', 'close_feedback']) {
    assert.ok(teamTools({ ...persona, role: 'HR' }).includes(`mcp__team__${tool}`));
    for (const role of ['PM', 'PO', 'TechLead', 'Architect', 'Developer', 'QA']) assert.ok(!teamTools({ ...persona, role }).includes(`mcp__team__${tool}`));
  }
});

test('extraTools join --allowedTools and their stripped names join --tools', () => {
  const base = { persona, sessionId: 's', started: false, promptFile: 'p', mcpConfigFile: 'm' };
  const args = buildArgs({ ...base, extraTools: ['Bash(npm test:*)', 'WebFetch'] });
  assert.ok(args.slice(args.indexOf('--allowedTools') + 1).includes('Bash(npm test:*)'));
  const tools = args[args.indexOf('--tools') + 1].split(',');
  assert.ok(tools.includes('WebFetch'));
  assert.ok(tools.includes('Bash'));
  assert.equal(new Set(tools).size, tools.length);
  assert.deepEqual(buildArgs(base), buildArgs({ ...base, extraTools: [] }));
});

test('scouting tools by role', () => {
  const t = (tool: string) => `mcp__team__${tool}`;
  const HR_ONLY = ['propose_skills', 'close_scouting', 'start_scouting', 'make_candidates', 'propose_change', 'close_feedback'];
  const RND = ['search_marketplaces', 'search_github', 'search_marketplace_repos'];
  const AIE = ['fetch_source', 'record_review', 'list_skills'];
  const rnd = teamTools({ ...persona, role: 'R&D' });
  for (const tool of RND) assert.ok(rnd.includes(t(tool)), tool);
  for (const tool of [...HR_ONLY, 'fetch_source', 'record_review', 'list_skills']) assert.ok(!rnd.includes(t(tool)), tool);
  const aie = teamTools({ ...persona, role: 'AI Engineer' });
  for (const tool of AIE) assert.ok(aie.includes(t(tool)), tool);
  for (const tool of [...HR_ONLY, ...RND]) assert.ok(!aie.includes(t(tool)), tool);
  const hr = teamTools({ ...persona, role: 'HR' });
  for (const tool of ['propose_skills', 'close_scouting', 'start_scouting']) assert.ok(hr.includes(t(tool)), tool);
  for (const tool of [...RND, 'fetch_source', 'record_review']) assert.ok(!hr.includes(t(tool)), tool);
  // Exact role names only.
  for (const role of ['rnd', 'R&D Lead', 'AI engineer', 'Developer']) {
    for (const tool of [...RND, 'fetch_source', 'record_review']) assert.ok(!teamTools({ ...persona, role }).includes(t(tool)), `${role} ${tool}`);
  }
  assert.equal(new Set(aie).size, aie.length);
});

test('memory and tuning tools go to the AI Engineer only, by exact role', () => {
  const t = (tool: string) => `mcp__team__${tool}`;
  const AIE = ['read_stats', 'list_agreements', 'propose_memory', 'propose_tuning'];
  const aie = teamTools({ ...persona, role: 'AI Engineer' });
  // Marta keeps her scouting tools alongside the new ones.
  for (const tool of [...AIE, 'fetch_source', 'record_review', 'list_skills']) assert.ok(aie.includes(t(tool)), tool);
  assert.equal(new Set(aie).size, aie.length);
  for (const role of ['HR', 'R&D', 'PM', 'Developer', 'QA', 'AI engineer', 'AI Engineer Lead']) {
    for (const tool of AIE) assert.ok(!teamTools({ ...persona, role }).includes(t(tool)), `${role} ${tool}`);
  }
});

test('add-dir lists read-only folders before the variadic allowedTools', () => {
  const none = buildArgs({ ...base, started: false });
  assert.ok(!none.includes('--add-dir'));
  const args = buildArgs({ ...base, started: false, addDirs: ['/w/gil-001', '/w/gil-002'] });
  const i = args.indexOf('--add-dir');
  assert.deepEqual(args.slice(i + 1, i + 3), ['/w/gil-001', '/w/gil-002']);
  assert.ok(i < args.indexOf('--allowedTools'));
  assert.equal(args[i + 3]!.startsWith('--'), true);
});

test('gap tools go to HR only, by exact role', () => {
  const t = (tool: string) => `mcp__team__${tool}`;
  const hr = teamTools({ ...persona, role: 'HR' });
  for (const tool of ['propose_gap', 'close_gap']) assert.ok(hr.includes(t(tool)), tool);
  assert.equal(new Set(hr).size, hr.length);
  for (const role of ['PM', 'PO', 'TechLead', 'Architect', 'Developer', 'QA', 'R&D', 'AI Engineer', 'hr', 'HR Lead']) {
    for (const tool of ['propose_gap', 'close_gap']) assert.ok(!teamTools({ ...persona, role }).includes(t(tool)), `${role} ${tool}`);
  }
});

test('directory tools go to HR only, by exact role', () => {
  const t = (tool: string) => `mcp__team__${tool}`;
  const hr = teamTools({ ...persona, role: 'HR' });
  for (const tool of ['read_directory', 'read_profile']) assert.ok(hr.includes(t(tool)), tool);
  assert.equal(new Set(hr).size, hr.length);
  for (const role of ['PM', 'PO', 'TechLead', 'Architect', 'Developer', 'QA', 'R&D', 'AI Engineer', 'hr']) {
    for (const tool of ['read_directory', 'read_profile']) assert.ok(!teamTools({ ...persona, role }).includes(t(tool)), `${role} ${tool}`);
  }
});

test('forward_message goes to HR only, by exact role', () => {
  const tool = 'mcp__team__forward_message';
  assert.ok(teamTools({ ...persona, role: 'HR' }).includes(tool));
  for (const role of ['PM', 'PO', 'TechLead', 'Architect', 'Developer', 'QA', 'R&D', 'AI Engineer', 'hr']) {
    assert.ok(!teamTools({ ...persona, role }).includes(tool), role);
  }
});

test("the run result carries the result event's total cost", async () => {
  const { r } = await run('stream-ok.jsonl', {});
  assert.equal(r.costUsd, 0.01);
});

test('Ola may commit her specs and nothing else', async () => {
  const { loadPersonas } = await import('../src/personas.ts');
  const all = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
  const ola = all.find((p) => p.id === 'ola')!;
  assert.ok(ola.tools.includes('Bash(git add Docs/Specs/:*)'));
  assert.ok(ola.tools.includes('Bash(git commit Docs/Specs/:*)'));
  assert.ok(!ola.tools.some((t) => t === 'Bash(git add:*)' || t === 'Bash(git commit:*)' || t === 'Bash'));
  assert.match(ola.duties, /git commit Docs\/Specs\/<KEY>-<slug>\/ -m/);
});