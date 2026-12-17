import type { Message, Stage, Ticket } from '../types.ts';

export const STAGES: readonly Stage[] = ['spec', 'refine', 'plan', 'build', 'review', 'draft pr'];

/** Role of the persona the newest team handoff in `log` targets. */
function newestHandoffRole(log: Message[], roleOf: (personaId: string) => string | undefined): string | undefined {
  for (let i = log.length - 1; i >= 0; i--) {
    const m = log[i]!;
    if (m.kind === 'team' && m.type === 'handoff') return m.to ? roleOf(m.to) : undefined;
  }
  return undefined;
}

/** The board column a ticket sits in; the first matching rule wins. Pure: the UI imports it. */
export function ticketStage(t: Ticket, log: Message[], roleOf: (personaId: string) => string | undefined): Stage {
  if (t.pr) return 'draft pr';
  const role = newestHandoffRole(log, roleOf);
  if (t.gate === 'approved') {
    if (role === 'QA') return 'review';
    return t.files && t.files.length > 0 ? 'build' : 'plan';
  }
  if (t.status === 'ready-for-gate' || role === 'TechLead' || role === 'Architect') return 'refine';
  return 'spec';
}
