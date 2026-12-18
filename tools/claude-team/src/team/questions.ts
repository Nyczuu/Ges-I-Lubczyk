// The one definition of "an open question to the developer". Used by the ticket router, the HTTP API and the UI
// (ui/src/state.ts imports it), so the Needs you list, the waiting dot and answer routing always agree.
import type { Message } from '../types.ts';

/** A typed question addressed to the developer. */
export function isQuestionToYou(m: Message): boolean {
  return m.kind === 'team' && m.type === 'question' && m.to === 'you';
}

/** The system's turn-cap question; answered only through the cap API. 2a cap cards have no `card` field. */
export function isCapCard(m: Message): boolean {
  return isQuestionToYou(m) && m.author === 'system' && (m.card === 'cap' || m.card === undefined);
}

/** `reply` closes `q`: it points at it and is the developer's reply, an answer, or the system's line on a system card. */
export function closesQuestion(reply: Message, q: Message): boolean {
  return reply.replyTo === q.id
    && (reply.author === 'you' || reply.type === 'answer' || (reply.author === 'system' && q.author === 'system'));
}

/** A question to the developer that nothing in `log` closes. */
export function isOpenQuestionToYou(q: Message, log: Message[]): boolean {
  return isQuestionToYou(q) && !log.some((m) => closesQuestion(m, q));
}
