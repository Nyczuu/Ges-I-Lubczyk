import type { Persona } from '../types.ts';

export interface ArgsInput {
  persona: Persona;
  sessionId: string;
  started: boolean;
  promptFile: string;
  mcpConfigFile: string;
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
    '--allowedTools', ...o.persona.tools, 'mcp__team__propose_agreement',
  ];
}
