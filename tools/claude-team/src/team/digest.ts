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
): string {
  const lines = tickets
    .filter((t) => t.members.includes(personaId) && t.id !== currentChannel)
    .map((t) => {
      const last = lastTeamMessage(logOf(t.id));
      const tail = last
        ? `last ${last.type ?? 'status'} by ${displayName(last.author)}: ${last.text.slice(0, 100)}`
        : 'no messages yet';
      return `- ${t.key} ${t.title} (${t.status}): ${tail}`;
    });
  return lines.length > 0 ? lines.join('\n') : '- none';
}
