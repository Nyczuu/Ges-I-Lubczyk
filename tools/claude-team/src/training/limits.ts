import type { Persona, TrainingUsage } from '../types.ts';

export type { TrainingUsage } from '../types.ts';

/** Hard limits a training card must stay inside; past them the answer is recruitment. `duties` is SECTION_LIMITS.duties (not imported: personas-edit imports this file). */
export const TRAINING_LIMITS = { duties: 1500, uses: 10, toolsAdded: 3, tools: 16 } as const;

/** What a training changes: the whole `Duties` text as it would be written, and the uses and tools to add. */
export interface TrainingChange { duties: string; uses: string[]; tools: string[] }

const HANDOFF = /(^|\n[ \t]*\n)(?=Handoff contract:)/;

/**
 * The `Duties` text the file would hold: `addition` as its own paragraph before the first paragraph starting
 * `Handoff contract:`, else at the end. The existing text is kept as it is (line endings read as LF).
 */
export function dutiesWithAddition(duties: string, addition: string): string {
  const d = duties.replace(/\r\n/g, '\n').trim();
  const a = addition.replace(/\r\n/g, '\n').trim();
  if (d === '') return a;
  const m = HANDOFF.exec(d);
  if (!m) return `${d}\n\n${a}`;
  const at = m.index + m[1]!.length;
  return `${d.slice(0, at)}${a}\n\n${d.slice(at)}`;
}

const added = (held: string[], wanted: string[]) => [...new Set(wanted)].filter((x) => !held.includes(x));

/** Counts after the change; uses and tools the persona already holds are not counted twice. */
export function trainingUsage(p: Persona, change: TrainingChange): TrainingUsage {
  const toolsAdded = added(p.tools, change.tools).length;
  return {
    duties: change.duties.replace(/\r\n/g, '\n').trim().length,
    uses: p.uses.length + added(p.uses, change.uses).length,
    tools: p.tools.length + toolsAdded,
    toolsAdded,
  };
}

/** The first limit the change would exceed, as a refusal that says `recruit instead`; null when inside all. */
export function limitError(p: Persona, change: TrainingChange): string | null {
  const u = trainingUsage(p, change);
  const L = TRAINING_LIMITS;
  if (u.duties > L.duties) return `duties would be ${u.duties} of ${L.duties} characters; recruit instead`;
  if (u.uses > L.uses) return `uses would be ${u.uses} of ${L.uses}; recruit instead`;
  if (u.toolsAdded > L.toolsAdded) return `tools added would be ${u.toolsAdded} of ${L.toolsAdded}; recruit instead`;
  if (u.tools > L.tools) return `tools would be ${u.tools} of ${L.tools}; recruit instead`;
  return null;
}
