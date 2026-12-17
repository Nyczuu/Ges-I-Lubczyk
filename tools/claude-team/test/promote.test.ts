import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listKnowledgeFiles, promoteRule } from '../src/kb/promote.ts';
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

test('refuses traversal, absolute, missing, wrong extension and symlink targets', () => {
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
  const bads = ['Docs/knowledge-base/../CLAUDE.md', '/etc/x', 'Docs/knowledge-base/99-missing.md', 'Docs/knowledge-base/02-note.txt', 'Docs/knowledge-base/sub/../01-a.md', 'C:/x/Docs/knowledge-base/01-a.md'];
  if (linked) bads.push('Docs/knowledge-base/03-link.md');
  for (const file of bads) assert.throws(() => promoteRule({ repoRoot: root, file, ...base }), BadRequest, file);
  assert.equal(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), 'x');
  assert.equal(fs.readFileSync(path.join(root, 'real.md'), 'utf8'), 'x');
});

test('refuses multi-line or over-long rule and why', () => {
  const { root, kb } = repo();
  fs.writeFileSync(path.join(kb, '01-a.md'), '# A\n');
  const file = 'Docs/knowledge-base/01-a.md';
  for (const patch of [{ rule: 'a\nb' }, { why: 'a\r\nb' }, { rule: 'x'.repeat(301) }, { why: '' }, { why: 'x'.repeat(301) }]) {
    assert.throws(() => promoteRule({ repoRoot: root, file, ...base, ...patch }), BadRequest);
  }
  assert.equal(fs.readFileSync(path.join(kb, '01-a.md'), 'utf8'), '# A\n');
});

test('listKnowledgeFiles lists only matching regular files, sorted', () => {
  const { root, kb } = repo();
  for (const n of ['02-b.md', '01-a.md', 'notes.md', '03-c.txt', '1-x.md']) fs.writeFileSync(path.join(kb, n), 'x');
  fs.mkdirSync(path.join(kb, '04-dir.md'));
  assert.deepEqual(listKnowledgeFiles(root), ['Docs/knowledge-base/01-a.md', 'Docs/knowledge-base/02-b.md']);
  assert.deepEqual(listKnowledgeFiles(path.join(root, 'nope')), []);
});
