export type MentionPart = { text: string } | { id: string };

// `@id` not preceded by a word character or another `@`, and not followed by a word character or `-`.
const MENTION = /(?<![\w@])@([a-z0-9][a-z0-9-]*)(?![\w-])/gi;

/** Splits a persona's message into text and `@id` parts; only ids `known` accepts become mentions. */
export function splitMentions(text: string, known: (id: string) => boolean): MentionPart[] {
  const parts: MentionPart[] = [];
  let from = 0;
  for (const m of text.matchAll(MENTION)) {
    const id = m[1]!.toLowerCase();
    if (!known(id)) continue;
    if (m.index > from) parts.push({ text: text.slice(from, m.index) });
    parts.push({ id });
    from = m.index + m[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}
