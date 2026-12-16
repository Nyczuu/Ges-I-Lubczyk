import type { Agreement, Persona, Traits } from './types.ts';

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
  + 'Anything too costly to lose must be a message or an agreement, not only context. Keep replies short and concrete.';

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

export function buildSystemPrompt(p: Persona, accepted: Agreement[]): string {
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
    `## Agreements in force\n${agreements}`,
    `## Team protocol\n${TEAM_PROTOCOL}`,
  ].join('\n\n');
}

export function compactInstruction(p: Persona): string {
  return `/compact Keep: ${p.compactFocus.keep.join('; ')}. Drop: ${p.compactFocus.drop.join('; ')}.`;
}
