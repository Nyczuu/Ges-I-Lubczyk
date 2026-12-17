import type { Persona } from '../types.ts';

export interface ArgsInput {
  persona: Persona;
  sessionId: string;
  started: boolean;
  promptFile: string;
  mcpConfigFile: string;
  /** Tools the developer approved for this persona in this channel. */
  extraTools?: string[];
}

/** MCP tools every persona gets; the PM additionally opens tickets and its draft PR, and the Developer declares files, and HR searches skills, posts candidates and runs feedback sessions (proposes a change or closes). */
export function teamTools(p: Persona): string[] {
  return [
    'mcp__team__propose_agreement',
    'mcp__team__post_message',
    'mcp__team__read_channel',
    'mcp__team__request_approval',
    ...(p.role === 'PM' ? ['mcp__team__open_ticket', 'mcp__team__open_draft_pr'] : ['mcp__team__note_direct_task']),
    ...(p.role === 'Developer' ? ['mcp__team__declare_files'] : []),
    ...(p.role === 'HR' ? ['mcp__team__list_skills', 'mcp__team__make_candidates', 'mcp__team__propose_change', 'mcp__team__close_feedback'] : []),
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
    // Each tool is its own argv entry: tools contain spaces, e.g. "Bash(dotnet build:*)".
    '--allowedTools', ...o.persona.tools, ...(o.extraTools ?? []), ...teamTools(o.persona),
  ];
}
