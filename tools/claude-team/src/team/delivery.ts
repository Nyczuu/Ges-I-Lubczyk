import type { RouterDeps } from '../router.ts';
import type { Message, Persona, Ticket } from '../types.ts';
import { renderForInput } from './messages.ts';
import { isOpenQuestionToYou } from './questions.ts';
import type { DeskHost } from './ticket-router.ts';

/** The open question to the developer that `replyTo` points at, when `accepts` allows its author; else undefined. */
export function openQuestionFor(log: Message[], replyTo: string | undefined, accepts: (author: string) => boolean): Message | undefined {
  const ref = replyTo ? log.find((m) => m.id === replyTo) : undefined;
  return ref && isOpenQuestionToYou(ref, log) && accepts(ref.author) ? ref : undefined;
}

/**
 * Stores a validated persona message, records a question in the persona's stats, and carries it on, for ticket,
 * feedback and scouting channels alike: wakes the persona it is addressed to (`join` may first return an updated
 * ticket, e.g. with that persona added), and for a question to the developer posts the escalation line and calls
 * `mirror`. Returns the stored message and the ticket used.
 */
export function deliverTeamMessage(host: DeskHost, o: {
  ticket: Ticket;
  author: Persona;
  log: Message[];
  message: Omit<Message, 'id' | 'at'>;
  join?: (target: Persona) => Ticket;
  mirror: (ticket: Ticket, asker: string, text: string) => void;
}): { message: Message; ticket: Ticket } {
  const d: RouterDeps = host.deps;
  const name = (id: string) => d.personas.find((p) => p.id === id)?.name ?? id;
  const message = host.post(o.message);
  if (message.type === 'question') {
    d.stats.noteQuestion(o.author.id, o.ticket.id, message.text, o.ticket.key);
    // An escalation was rewritten to `you` by validation, so it is counted here once. Asks are kept per ticket only.
    if (message.to === 'you' && d.tickets.get(o.ticket.id)) d.stats.ask(o.author.id, o.ticket.key);
  }
  let ticket = o.ticket;
  const target = message.to && message.to !== 'you' ? d.personas.find((p) => p.id === message.to) : undefined;
  if (target) {
    if (o.join) ticket = o.join(target);
    const question = message.replyTo ? o.log.find((m) => m.id === message.replyTo) : undefined;
    host.enqueue(target, ticket.id, renderForInput(message, { personas: d.personas, ticket, question }));
  }
  if (message.type === 'question' && message.to === 'you') {
    if (message.escalatedFrom) {
      host.post({
        channel: ticket.id, author: 'system', kind: 'system',
        text: `Escalated to you after two rounds between ${o.author.name} and ${name(message.escalatedFrom)}.`,
      });
    }
    o.mirror(ticket, o.author.name, message.text);
  }
  return { message, ticket };
}
