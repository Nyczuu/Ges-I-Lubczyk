export interface McpConfigOptions {
  api: string;
  token: string;
  persona: string;
  channel: string;
  serverPath: string;
  /** The persona's MCP tools (teamTools); the server registers only these. */
  tools: string[];
}

/** MCP config handing a persona session the `team` stdio server. */
export function mcpConfigFor(o: McpConfigOptions): object {
  return {
    mcpServers: {
      team: {
        command: process.execPath,
        args: [o.serverPath],
        env: {
          TEAM_API: o.api, TEAM_TOKEN: o.token, TEAM_PERSONA: o.persona, TEAM_CHANNEL: o.channel,
          TEAM_TOOLS: o.tools.map((t) => t.replace(/^mcp__team__/, '')).join(','),
        },
      },
    },
  };
}
