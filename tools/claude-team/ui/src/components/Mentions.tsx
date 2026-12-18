import type { PersonaView } from '../state.ts';
import { splitMentions } from '../mentions.ts';

/** A persona's message text with each known `@id` as a button that opens that persona's chat. Text stays text nodes. */
export function Mentions({ text, personas, onOpen }: { text: string; personas: PersonaView[]; onOpen: (id: string) => void }) {
  const parts = splitMentions(text, (id) => personas.some((p) => p.id === id));
  return (
    <>
      {parts.map((part, i) => 'id' in part
        ? <button key={i} type="button" class="mention" onClick={() => onOpen(part.id)}>@{personas.find((p) => p.id === part.id)?.name ?? part.id}</button>
        : part.text)}
    </>
  );
}
