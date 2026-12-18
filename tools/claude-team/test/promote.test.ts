import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listKnowledgeFiles, promoteRule, promotedLine } from '../src/kb/promote.ts';
import { BadRequest } from '../src/team/ticket-router.ts';

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-'));
  const kb = path.join(root, 'Docs', 'knowledge-base');
  fs.mkdirSync(kb, { recursive: true });
  return { root, kb };
}
const base = { rule: 'Use X', why: 'Y fails', persona: 'Marta', at: '2026-12-17T10:00:00.000Z' };
const LINE = "- Use X (because Y fails; promoted from Marta's agreement, 2026-12-17)";

test('creates ## Team rules at the end when missing', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(kb, '01-a.md'), '# A\n\nText\n');
  assert.deepEqual(promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base }), { file: 'Docs/knowledge-base/01-a.md' });
  assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), `# A\n\nText\n\n## Team rules\n\n${LINE}\n`);
});

test('appends inside an existing section, before the next ## section', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(kb, '01-a.md'), '# A\n\n## Team rules\n\n- old\n\n## Other\n\nz\n');
  promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base });
  assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), `# A\n\n## Team rules\n\n- old\n${LINE}\n\n## Other\n\nz\n`);
});

test('keeps CRLF', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(kb, '01-a.md'), '# A\r\n\r\n## Team rules\r\n\r\n- old\r\n');
  promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base });
  const after = fs.readFileSync(path.join(kb, '01-a.md'), 'utf8');
  assert.equal(after, `# A\r\n\r\n## Team rules\r\n\r\n- old\r\n${LINE}\r\n`);
  assert.equal(/[^\r]\n/.test(after), false);
});

test('refuses traversal, absolute, missing, wrong extension and symlink targets with a reason', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), 'x');
  fs.writeFileSync(path.join(kb, '02-note.txt'), 'x');
  fs.writeFileSync(path.join(root, 'real.md'), 'x');
  let linked = true;
  try {
    fs.symlinkSync(path.join(root, 'real.md'), path.join(kb, '03-link.md'));
  } catch {
    linked = false; // Windows without symlink privilege
  }
  const shape = /must be a Docs\/knowledge-base\/NN-name\.md path/;
  const bads: [string, RegExp][] = [
    ['Docs/knowledge-base/../CLAUDE.md', shape], ['/etc/x', shape], ['Docs/knowledge-base/02-note.txt', shape],
    ['Docs/knowledge-base/sub/../01-a.md', shape], ['C:/x/Docs/knowledge-base/01-a.md', shape],
    ['Docs/knowledge-base/99-missing.md', /does not exist/],
  ];
  if (linked) bads.push(['Docs/knowledge-base/03-link.md', /is not a regular file/]);
  for (const [file, re] of bads) assert.throws(() => promoteRule({ repoRoot: root, file, ...base }), (e: unknown) => e instanceof BadRequest && re.test(e.message), file);
  assert.equal(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), 'x');
  assert.equal(fs.readFileSync(path.join(root, 'real.md'), 'utf8'), 'x');
});

test('refuses a linked Docs directory that resolves outside the repo', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-out-'));
  fs.mkdirSync(path.join(outside, 'knowledge-base'));
  fs.writeFileSync(path.join(outside, 'knowledge-base', '01-a.md'), '# A\n');
  try {
    fs.symlinkSync(outside, path.join(root, 'Docs'), 'junction');
  } catch {
    return;
  }
  assert.throws(() => promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base }), (e: unknown) => e instanceof BadRequest && /resolves outside the repository/.test(e.message));
  assert.equal(fs.readFileSync(path.join(outside, 'knowledge-base', '01-a.md'), 'utf8'), '# A\n');
});

test('refuses multi-line, over-long, fence-starting or comment-carrying rule and why', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(kb, '01-a.md'), '# A\n');
  const file = 'Docs/knowledge-base/01-a.md';
  const cases: [Record<string, string>, RegExp][] = [
    [{ rule: 'a\nb' }, /rule must be a single line/], [{ why: 'a\r\nb' }, /why must be a single line/],
    [{ rule: 'x'.repeat(301) }, /rule is over 300/], [{ why: '' }, /why must not be empty/], [{ why: 'x'.repeat(301) }, /why is over 300/],
    [{ rule: '```js' }, /code fence or contain an HTML comment/], [{ why: '~~~' }, /code fence or contain an HTML comment/], [{ rule: 'a <!-- b' }, /code fence or contain an HTML comment/],
  ];
  for (const [patch, re] of cases) assert.throws(() => promoteRule({ repoRoot: root, file, ...base, ...patch }), (e: unknown) => e instanceof BadRequest && re.test(e.message));
  assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), '# A\n');
});

test('a fenced "## Team rules" is not the section; the real heading is created', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(kb, '01-a.md'), '# A\n\n```md\n## Team rules\n```\n');
  promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base });
  assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), `# A\n\n\`\`\`md\n## Team rules\n\`\`\`\n\n## Team rules\n\n${LINE}\n`);
});

test('a # or ## line inside a fence (``` or ~~~) does not end the section', () => {
  for (const f of ['```', '~~~']) {
    const { root, kb } = repo();
    fs.writeFileSync(path.join(kb, '01-a.md'), `## Team rules\n\n- old\n\n${f}sh\n# comment\n## not a heading\n${f}\n\n## Other\n`);
    promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base });
    assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), `## Team rules\n\n- old\n\n${f}sh\n# comment\n## not a heading\n${f}\n${LINE}\n\n## Other\n`);
  }
});

test('an empty section followed directly by the next ## keeps a blank line before it', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(kb, '01-a.md'), '# A\n\n## Team rules\n## Other\nz\n');
  promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base });
  assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), `# A\n\n## Team rules\n\n${LINE}\n\n## Other\nz\n`);
});

test('listKnowledgeFiles lists only matching regular files, sorted', () => {
  const { root, kb } = repo();
  for (const n of ['02-b.md', '01-a.md', 'notes.md', '03-c.txt', '1-x.md']) fs.writeFileSync(path.join(kb, n), 'x');
  fs.mkdirSync(path.join(kb, '04-dir.md'));
  assert.deepEqual(listKnowledgeFiles(root), ['Docs/knowledge-base/01-a.md', 'Docs/knowledge-base/02-b.md']);
  assert.deepEqual(listKnowledgeFiles(path.join(root, 'nope')), []);
});

test('promotedLine is the line promoteRule appends', () => {
  assert.equal(promotedLine({ rule: 'Use X', why: 'Y fails', persona: 'Marta', at: '2026-12-17T10:00:00.000Z' }), LINE);
  assert.equal(promotedLine({ rule: 'Use X', why: 'Y fails', persona: 'Marta', at: 'nope' }), undefined);
});

test('a file whose code fence never closes is refused and left unchanged', () => {
  for (const f of ['```', '~~~~']) {
    const { root, kb } = repo();
    const body = `# A\n\n## Team rules\n\n${f}sh\ncode\n`;
    fs.writeFileSync(path.join(kb, '01-a.md'), body);
    assert.throws(() => promoteRule({ repoRoot: root, file: 'Docs/knowledge-base/01-a.md', ...base }),
      (e: unknown) => e instanceof BadRequest && e.message === 'Docs/knowledge-base/01-a.md has an unclosed code fence');
    assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), body);
  }
});
