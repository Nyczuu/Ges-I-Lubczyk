/**
 * The line a promote appends under `## Team rules`, or undefined when `at` does not start with a YYYY-MM-DD date.
 * Pure (no Node imports), so the UI shows the same line the backend writes; `promoteRule` validates the parts first.
 */
export function promotedLine(o: { rule: string; why: string; persona: string; at: string }): string | undefined {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(typeof o.at === 'string' ? o.at : '')?.[0];
  return day ? `- ${o.rule} (because ${o.why}; promoted from ${o.persona}'s agreement, ${day})` : undefined;
}
