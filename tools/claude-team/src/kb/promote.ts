import fs from 'node:fs';
import path from 'node:path';
import { writeTextAtomic } from '../state/atomic.ts';
import { BadRequest } from '../team/ticket-router.ts';
import { promotedLine } from './promote-line.ts';

export { promotedLine };

const KB_DIR = 'Docs/knowledge-base';
const TARGET = /^Docs\/knowledge-base\/[0-9]{2}-[a-z0-9-]+\.md$/;
const NAME = /^[0-9]{2}-[a-z0-9-]+\.md$/;
const MAX_LINE = 300;
const HEADING = '## Team rules';

/** `<root>/Docs/knowledge-base` and `file` (repo-relative) when it is a regular, non-symlink file under it. */
function checkTarget(repoRoot: string, file: string): string {
  if (typeof file !== 'string' || !TARGET.test(file)) throw new BadRequest('file must be a Docs/knowledge-base/NN-name.md path');
  const kb = path.resolve(repoRoot, KB_DIR);
  const full = path.resolve(repoRoot, file);
  if (path.dirname(full) !== kb) throw new BadRequest('file must be directly under Docs/knowledge-base');
  let kbStat: fs.Stats;
  let stat: fs.Stats;
  try {
    kbStat = fs.lstatSync(kb);
    stat = fs.lstatSync(full);
  } catch {
    throw new BadRequest(`${file} does not exist`);
  }
  if (!kbStat.isDirectory()) throw new BadRequest('Docs/knowledge-base is not a directory');
  let realKb: string;
  let realRoot: string;
  try {
    realKb = fs.realpathSync(kb);
    realRoot = fs.realpathSync(repoRoot);
  } catch {
    throw new BadRequest('Docs/knowledge-base cannot be resolved');
  }
  if (realKb !== path.join(realRoot, KB_DIR)) throw new BadRequest('Docs/knowledge-base resolves outside the repository');
  if (stat.isSymbolicLink() || !stat.isFile()) throw new BadRequest(`${file} is not a regular file`);
  return full;
}

function singleLine(label: string, v: unknown): string {
  if (typeof v !== 'string') throw new BadRequest(`${label} must be a string`);
  const t = v.trim();
  if (t === '') throw new BadRequest(`${label} must not be empty`);
  if (/[\r\n]/.test(t)) throw new BadRequest(`${label} must be a single line`);
  if (/^(```|~~~)/.test(t) || t.includes('<!--')) throw new BadRequest(`${label} must not start a code fence or contain an HTML comment`);
  if (t.length > MAX_LINE) throw new BadRequest(`${label} is over ${MAX_LINE} characters`);
  return t;
}

/** The knowledge-base files a rule may be promoted into (repo-relative, sorted). */
export function listKnowledgeFiles(repoRoot: string): string[] {
  const kb = path.join(repoRoot, KB_DIR);
  let names: string[];
  try {
    if (!fs.lstatSync(kb).isDirectory()) return [];
    names = fs.readdirSync(kb);
  } catch {
    return [];
  }
  return names
    .filter((n) => NAME.test(n))
    .filter((n) => {
      try {
        return fs.lstatSync(path.join(kb, n)).isFile();
      } catch {
        return false;
      }
    })
    .map((n) => `${KB_DIR}/${n}`)
    .sort();
}

/**
 * Appends a rule line under `## Team rules` in a knowledge-base file, creating the heading at the end
 * of the file when missing. The file's line ending is kept. Anything but a regular `.md` file directly
 * under Docs/knowledge-base is refused with BadRequest.
 */
export function promoteRule(o: { repoRoot: string; file: string; rule: string; why: string; persona: string; at: string }): { file: string } {
  const full = checkTarget(o.repoRoot, o.file);
  const rule = singleLine('rule', o.rule);
  const why = singleLine('why', o.why);
  const persona = singleLine('persona', o.persona);
  const line = promotedLine({ rule, why, persona, at: o.at });
  if (!line) throw new BadRequest('at must start with a YYYY-MM-DD date');

  const text = fs.readFileSync(full, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  // Headings only count outside a fenced code block (``` or ~~~).
  const heading: boolean[] = [];
  let fence: string | null = null;
  for (const l of lines) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(l)?.[1];
    if (fence === null) {
      if (f) fence = f;
      heading.push(fence === null && /^#{1,2} /.test(l));
    } else {
      if (f && f[0] === fence[0] && f.length >= fence.length && /^ {0,3}[`~]+[ \t]*$/.test(l)) fence = null;
      heading.push(false);
    }
  }
  // An appended line would land inside the open block, so the file is refused rather than guessed at.
  if (fence !== null) throw new BadRequest(`${o.file} has an unclosed code fence`);
  const at = lines.findIndex((l, i) => heading[i] && /^## Team rules[ \t]*$/.test(l));
  if (at < 0) {
    while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
    if (lines.length > 0) lines.push('');
    lines.push(HEADING, '', line);
  } else {
    let end = lines.length;
    for (let i = at + 1; i < lines.length; i++) if (heading[i]) { end = i; break; }
    let last = end;
    while (last > at + 1 && lines[last - 1]!.trim() === '') last--;
    if (last === at + 1) lines.splice(last, end - last, '', line, ...(end < lines.length ? [''] : []));
    else lines.splice(last, 0, line);
  }
  writeTextAtomic(full, lines.join(eol) + eol);
  return { file: o.file };
}
