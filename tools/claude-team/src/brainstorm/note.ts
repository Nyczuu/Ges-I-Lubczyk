import fs from 'node:fs';
import path from 'node:path';
import { writeTextAtomic } from '../state/atomic.ts';
import { Conflict } from '../team/ticket-router.ts';
import type { BrainstormCard, BrainstormSession } from '../types.ts';

const NOTE_DIR = 'Docs/Brainstorms';
const SLUG_MAX = 40;

/** The topic as a file-name slug: lower case, runs of other characters as `-`, at most 40 characters; `topic` when empty. */
export function noteSlug(topic: string): string {
  const trim = (s: string) => s.replace(/^-+|-+$/g, '');
  const slug = trim(trim(topic.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, SLUG_MAX));
  return slug === '' ? 'topic' : slug;
}

/** The session's note, repo-relative. */
export function notePath(s: BrainstormSession): string {
  return `${NOTE_DIR}/${s.key}-${noteSlug(s.topic)}.md`;
}

/** One option in full, for the PM's brief and the answer to a question; the dissent rides along without consensus. */
export function optionText(card: BrainstormCard, i: number): string {
  const o = card.options?.[i];
  if (!o) throw new Error(`no option ${i}`);
  const base = `${o.title}: ${o.description} Pros: ${o.pros} Cons: ${o.cons}`;
  return card.consensus === false && card.dissent ? `${base} No consensus: ${card.dissent}` : base;
}

/** The note the backend writes when the developer decides an outcome card. */
export function renderNote(
  s: BrainstormSession, card: BrainstormCard,
  d: { action: 'accepted' | 'dropped'; option?: number; at: string; names: (id: string) => string; ticketKey?: string },
): string {
  const day = d.at.slice(0, 10);
  const origin = s.origin === 'developer'
    ? 'started by the developer'
    : s.outcome.kind === 'answer'
      ? `from a question by ${d.names(s.outcome.asker)} in ${d.ticketKey ?? s.outcome.ticket}`
      : `proposed by ${d.names(s.proposedBy ?? 'unknown')}`;
  const out: string[] = [`# ${s.key}: ${s.topic}`, '', `${s.at.slice(0, 10)} · ${origin}`, ''];
  if (s.context) out.push('## Context', '', s.context, '');
  out.push('## Members', '', ...s.members.map((m) => `- ${d.names(m)}${m === s.lead ? ' (lead)' : ''}`), '');
  out.push('## Ideas', '');
  for (const m of s.members) {
    const ideas = s.ideas[m];
    out.push(`### ${d.names(m)}`, '');
    if (ideas === 'passed' || ideas === undefined) out.push('passed', '');
    else if (ideas.length === 0) out.push('no ideas', '');
    else out.push(...ideas.map((i) => `- **${i.title}**: ${i.text}`), '');
  }
  out.push('## Options', '');
  (card.options ?? []).forEach((o, i) => {
    out.push(`### ${i + 1}. ${o.title}`, '', o.description, '', `Pros: ${o.pros}`, '', `Cons: ${o.cons}`, '',
      `Supporters: ${o.supporters.length > 0 ? o.supporters.map(d.names).join(', ') : 'none'}`, '');
  });
  const rec = card.options?.[card.recommended ?? -1];
  out.push('## Recommendation', '', `${rec?.title ?? 'none'}: ${card.recommendWhy ?? ''}`, '',
    card.consensus === false ? `Consensus: no — ${card.dissent ?? ''}` : 'Consensus: yes', '');
  const chosen = d.option !== undefined ? card.options?.[d.option]?.title : undefined;
  out.push('## Decision', '', d.action === 'accepted' ? `Accepted: ${chosen ?? 'unknown'} (${day})` : `Dropped (${day})`, '');
  return out.join('\n');
}

/** Writes a note under the repo root; refuses to overwrite an existing note. Throws `Conflict`. */
export function writeNote(repoRoot: string, rel: string, text: string): void {
  const full = path.resolve(repoRoot, rel);
  if (fs.existsSync(full)) throw new Conflict(`${rel} already exists`);
  writeTextAtomic(full, text);
}
