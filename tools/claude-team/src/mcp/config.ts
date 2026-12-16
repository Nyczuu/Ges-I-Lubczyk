export interface McpConfigOptions {
  api: string;
  token: string;
  persona: string;
  channel: string;
  serverPath: string;
}

/** MCP config handing a persona session the `team` stdio server. */
export function mcpConfigFor(o: McpConfigOptions): object {
  return {
    mcpServers: {
      team: {
        command: process.execPath,
        args: [o.serverPath],
        env: { TEAM_API: o.api, TEAM_TOKEN: o.token, TEAM_PERSONA: o.persona, TEAM_CHANNEL: o.channel },
      },
    },
  };
}
