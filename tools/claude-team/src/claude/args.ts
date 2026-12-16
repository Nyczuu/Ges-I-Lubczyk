import type { Persona } from '../types.ts';

export interface ArgsInput {
  persona: Persona;
  sessionId: string;
  started: boolean;
  promptFile: string;
  mcpConfigFile: string;
}

/** MCP tools every persona gets; the PM additionally opens tickets. */
export function teamTools(p: Persona): string[] {
  return [
    'mcp__team__propose_agreement',
    'mcp__team__post_message',
    'mcp__team__read_channel',
    ...(p.role === 'PM' ? ['mcp__team__open_ticket'] : []),
  ];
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
    '--mcp-config', o.mcpConfigFile, '--strict-mcp-config',
    // Each tool is its own argv entry: tools contain spaces, e.g. "Bash(dotnet build:*)".
    '--allowedTools', ...o.persona.tools, ...teamTools(o.persona),
  ];
}
