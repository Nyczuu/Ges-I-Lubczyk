import type { Persona } from '../types.ts';

export interface ArgsInput {
  persona: Persona;
  sessionId: string;
  started: boolean;
  promptFile: string;
  mcpConfigFile: string;
  /** Tools the developer approved for this persona in this channel. */
  extraTools?: string[];
  /** Folders the turn may read besides its working directory: a DM turn's own ticket worktrees. */
  addDirs?: string[];
  /** False for a recruitment candidate: no team MCP tools are allowed. Default true. */
  team?: boolean;
}

/** The read-only tools a candidate keeps in a recruitment interview. */
const INTERVIEW_TOOLS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob', 'Skill', 'WebSearch', 'WebFetch']);

/** A draft's tools for an interview: read and web tools only, pattern stripped, de-duplicated. */
export function interviewTools(tools: string[]): string[] {
  const names = tools.map((t) => t.replace(/\(.*\)$/s, '').trim()).filter((t) => INTERVIEW_TOOLS.has(t));
  return [...new Set(names)];
}

/**
 * MCP tools every persona gets; the PM additionally opens tickets and its draft PR, and the Developer declares files,
 * and HR searches skills, posts candidates, runs feedback sessions (proposes a change or closes), skill scouting
 * (starts, proposes suggestions or closes), training (starts, proposes a training or recruit card or closes) and gap reviews (proposes a gap card or closes a gap). In scouting, R&D
 * searches the marketplaces and GitHub, and the AI Engineer fetches and reviews sources and searches the installed
 * skills for overlap; the AI Engineer also reads the stats and a persona's agreements and proposes memory-cleanup and
 * tuning cards, and reviews the tools a training card adds. Every persona may record a fit verdict as a trained persona's
 * team lead, propose a brainstorm and submit ideas in one; the PO leads brainstorms (line-up, outcome card, close).
 * The backend checks every role again.
 */
export function teamTools(p: Persona): string[] {
  return [
    'mcp__team__propose_agreement',
    'mcp__team__post_message',
    'mcp__team__read_channel',
    'mcp__team__request_approval',
    'mcp__team__record_fit',
    'mcp__team__propose_brainstorm',
    'mcp__team__submit_ideas',
    ...(p.role === 'PM' ? ['mcp__team__open_ticket', 'mcp__team__retitle_ticket', 'mcp__team__open_draft_pr'] : ['mcp__team__note_direct_task']),
    ...(p.role === 'PO' ? ['mcp__team__set_lineup', 'mcp__team__propose_outcome', 'mcp__team__close_brainstorm'] : []),
    ...(p.role === 'Developer' ? ['mcp__team__declare_files'] : []),
    ...(p.role === 'HR' ? [
      'mcp__team__list_skills', 'mcp__team__make_candidates', 'mcp__team__propose_change', 'mcp__team__close_feedback',
      'mcp__team__propose_skills', 'mcp__team__close_scouting', 'mcp__team__start_scouting',
      'mcp__team__start_training', 'mcp__team__propose_training', 'mcp__team__recommend_recruit', 'mcp__team__close_training',
      'mcp__team__propose_gap', 'mcp__team__close_gap', 'mcp__team__read_directory', 'mcp__team__read_profile', 'mcp__team__forward_message',
    ] : []),
    ...(p.role === 'R&D' ? ['mcp__team__search_marketplaces', 'mcp__team__search_github', 'mcp__team__search_marketplace_repos'] : []),
    ...(p.role === 'AI Engineer' ? [
      'mcp__team__fetch_source', 'mcp__team__record_review', 'mcp__team__review_tool', 'mcp__team__list_skills',
      'mcp__team__read_stats', 'mcp__team__list_agreements', 'mcp__team__propose_memory', 'mcp__team__propose_tuning',
    ] : []),
  ];
}

/**
 * The built-in tools a persona's run can see at all (`--tools`): its tool names with any `(pattern)` stripped,
 * de-duplicated, plus TodoWrite. `--allowedTools` only pre-approves; this is what makes the list a real limit.
 * MCP tools are not built-ins and stay in `--allowedTools` only.
 */
export function builtinTools(p: Persona, extra: string[] = []): string[] {
  const names = [...p.tools, ...extra].map((t) => t.replace(/\(.*\)$/s, '').trim()).filter((t) => !t.startsWith('mcp__'));
  return [...new Set([...names, 'TodoWrite'])];
}

/** CLI args for one headless turn. The message itself goes to stdin, never argv. */
export function buildArgs(o: ArgsInput): string[] {
  return [
    '-p',
    '--output-format', 'stream-json', '--verbose',
    ...(o.started ? ['--resume', o.sessionId] : ['--session-id', o.sessionId]),
    '--append-system-prompt-file', o.promptFile,
    '--model', o.persona.model, '--effort', o.persona.effort,
    '--permission-mode', 'dontAsk',
    '--tools', builtinTools(o.persona, o.extraTools).join(','),
    '--mcp-config', o.mcpConfigFile, '--strict-mcp-config',
    // Variadic, so it must come before another flag, never after the variadic --allowedTools list.
    ...(o.addDirs?.length ? ['--add-dir', ...o.addDirs] : []),
    // Each tool is its own argv entry: tools contain spaces, e.g. "Bash(dotnet build:*)".
    '--allowedTools', ...o.persona.tools, ...(o.extraTools ?? []), ...(o.team === false ? [] : teamTools(o.persona)),
  ];
}
