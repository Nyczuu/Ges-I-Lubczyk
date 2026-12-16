import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

function need(name: string): string {
  const v = process.env[name];
  if (!v) {
    process.stderr.write(`team MCP server: missing required env var ${name}\n`);
    process.exit(1);
  }
  return v;
}

const api = need('TEAM_API');
const token = need('TEAM_TOKEN');
const persona = need('TEAM_PERSONA');
const channel = need('TEAM_CHANNEL');

// Single line: these values are interpolated into the persona's system prompt.
const field = z.string().min(1).max(300).refine((s) => !/[\r\n]/.test(s), 'must be a single line');

const server = new McpServer({ name: 'team', version: '0.1.0' });

server.registerTool(
  'propose_agreement',
  {
    description: 'Propose a working agreement (a rule) for the developer to accept or reject.',
    inputSchema: { rule: field, why: field },
  },
  async ({ rule, why }) => {
    try {
      const res = await fetch(`${api}/internal/agreements`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-team-token': token },
        body: JSON.stringify({ persona, channel, rule, why }),
      });
      if (!res.ok) {
        return { isError: true, content: [{ type: 'text' as const, text: `Backend rejected the proposal: HTTP ${res.status}` }] };
      }
      return { content: [{ type: 'text' as const, text: 'Proposed; the developer will accept or reject it.' }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text' as const, text: `Could not reach the backend: ${(e as Error).message}` }] };
    }
  },
);

await server.connect(new StdioServerTransport());
