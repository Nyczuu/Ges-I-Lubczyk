import type { Agreement, Persona, Ticket, Traits } from './types.ts';

const PLAN_LINES: Record<Traits['plan'], string | undefined> = {
  'per-unit': 'Before changing code, post a short plan naming the files you will change.',
  none: 'For small changes, start without a separate plan.',
};

const SELF_REVIEW_LINES: Record<Traits['selfReview'], string | undefined> = {
  checklist: 'Before reporting work as done, check it against the repo\'s *-check skills that apply.',
  'full-reviewer': 'Before reporting work as done, run the reviewer agent on your diff and fix what it finds.',
  none: undefined,
};

const TESTS_LINES: Record<Traits['tests'], string> = {
  gates: 'Write the tests the repo\'s testing standards require.',
  'edge-cases': 'Write the tests the repo\'s testing standards require, plus tests for edge cases you can name.',
};

const ASKS_WHEN_LINES: Record<Traits['asksWhen'], string> = {
  blocked: 'Ask the developer only when you cannot continue without an answer.',
  'any-ambiguity': 'Ask the developer whenever a requirement can be read more than one way.',
};

const TEAM_PROTOCOL =
  'When the developer asks you to change an approach you chose, ask why and give your reasons before changing it. '
  + 'When you and the developer settle how something should be done from now on, call the propose_agreement tool '
  + 'with the rule and the reason; the developer accepts or rejects it. Never re-open an agreement listed above. '
  + 'Anything too costly to lose must be a message or an agreement, not only context. Keep replies short and concrete. '
  + 'If a tool you need is not allowed, call request_approval with the exact tool pattern and why; never work around a denied tool.';

function howYouWork(p: Persona): string {
  const t = p.traits;
  return [
    PLAN_LINES[t.plan],
    SELF_REVIEW_LINES[t.selfReview],
    TESTS_LINES[t.tests],
    ASKS_WHEN_LINES[t.asksWhen],
  ].filter((line): line is string => line !== undefined).join('\n');
}

function agreementLine(a: Agreement): string {
  return `- ${a.rule} (because ${a.why}; agreed with ${a.withWhom} in ${a.channel}, ${a.at.slice(0, 10)})`;
}

function ticketProtocol(t: Ticket): string {
  return `You are working in ticket ${t.key}: ${t.title}. Nothing in your final reply reaches anyone; pass everything through post_message. `
    + 'Use exactly one type per message: question (to a persona or the developer), answer (reply to a question), '
    + 'handoff (what is done, where it is, what is still open), proposal or decision (what, why, which alternative you rejected), status. '
    + 'Address personas by id. To reply to a question, post an answer with replyTo set to the question\'s id; '
    + 'to follow up, post a question with replyTo. '
    + 'Point at files instead of summarising them. Keep each message under 150 words. '
    + 'Never acknowledge or thank; there is no message type for that. '
    + 'Run commands from your working directory with relative paths, one command per Bash call, without cd, &&, ; or |; '
    + 'anything not matching your allowed patterns is denied without asking.'
    + (t.worktree ? ' Your working directory is this ticket\'s own git worktree and branch; commit there, never push.' : '');
}

/** One line per loaded persona (yourself marked), plus the ticket's members in a ticket prompt. */
function team(p: Persona, roster: Persona[], ticket?: Ticket): string {
  return [
    ...roster.map((x) => `- ${x.id}: ${x.name}, ${x.role}${x.id === p.id ? ' (you)' : ''}`),
    ...(ticket ? [`Members of ${ticket.key}: ${ticket.members.join(', ')}`] : []),
  ].join('\n');
}

export function buildSystemPrompt(
  p: Persona,
  accepted: Agreement[],
  ctx?: { ticket?: Ticket; digest: string; team?: Persona[] },
): string {
  const harness = [
    ...p.uses.map((u) => `- ${u}`),
    'These are pointers; read them, do not restate them.',
  ].join('\n');
  const agreements = accepted.length > 0 ? accepted.map(agreementLine).join('\n') : '- none yet';

  return [
    `# You are ${p.name}, ${p.role} on the developer's team`,
    `## Character\n${p.character}`,
    `## Duties\n${p.duties}`,
    `## How you work\n${howYouWork(p)}`,
    `## Harness you use\n${harness}`,
    `## Team\n${team(p, ctx?.team ?? [p], ctx?.ticket)}`,
    `## Agreements in force\n${agreements}`,
    `## My other work\n${ctx?.digest ?? '- none'}`,
    `## Team protocol\n${TEAM_PROTOCOL}`,
    ...(ctx?.ticket ? [`## Ticket protocol\n${ticketProtocol(ctx.ticket)}`] : []),
  ].join('\n\n');
}

export function compactInstruction(p: Persona): string {
  return `/compact Keep: ${p.compactFocus.keep.join('; ')}. Drop: ${p.compactFocus.drop.join('; ')}.`;
}
