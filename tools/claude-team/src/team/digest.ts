import type { Message, Ticket } from '../types.ts';

function displayName(personaId: string): string {
  return personaId.charAt(0).toUpperCase() + personaId.slice(1);
}

function lastTeamMessage(log: Message[]): Message | undefined {
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i].kind === 'team') return log[i];
  }
  return undefined;
}

/** "My other work": one line per ticket the persona is in, other than the channel it is working in now. */
export function buildDigest(
  personaId: string,
  currentChannel: string,
  tickets: Ticket[],
  logOf: (channel: string) => Message[],
  nameOf: (personaId: string) => string = displayName,
): string {
  const lines = tickets
    .filter((t) => t.members.includes(personaId) && t.id !== currentChannel)
    .map((t) => {
      const last = lastTeamMessage(logOf(t.id));
      const tail = last
        // Collapsed to one line: a snippet must not be able to start a heading in the system prompt.
        ? `last ${last.type ?? 'status'} by ${nameOf(last.author)}: ${last.text.replace(/\s+/g, ' ').trim().slice(0, 100)}`
        : 'no messages yet';
      const files = t.files?.length ? `; files: ${t.files.slice(0, 5).join(', ')}` : '';
      return `- ${t.key} ${t.title} (${t.status}): ${tail}${files}`;
    });
  return lines.length > 0 ? lines.join('\n') : '- none';
}
