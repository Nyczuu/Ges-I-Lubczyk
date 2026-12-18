// `@ola`, `@Ola,` or `@ola:` at the start; the id is matched case-insensitively.
const MENTION = /^@([a-z0-9][a-z0-9-]*)[,:]?(?:\s+|$)/i;

/** A leading `@<id>` naming a known persona: its lower-cased id and the text after it; undefined otherwise. */
export function splitMention(text: string, known: (id: string) => boolean): { id: string; body: string } | undefined {
  const m = MENTION.exec(text);
  const id = m?.[1]!.toLowerCase();
  if (!m || !id || !known(id)) return undefined;
  return { id, body: text.slice(m[0].length) };
}
