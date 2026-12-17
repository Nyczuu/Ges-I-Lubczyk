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

// TEAM_TIMEOUT_MS only exists so tests can shrink the default without waiting 10 s.
const TIMEOUT_MS = Number(process.env.TEAM_TIMEOUT_MS) || 10_000;
// The backend runs git status, push and `gh pr create` (up to 120 s each) before answering.
const PR_TIMEOUT_MS = 480_000;
const MESSAGE_TYPES = ['question', 'answer', 'handoff', 'proposal', 'decision', 'status'] as const;
const short = z.string().min(1).max(300);

type ToolResult = { isError?: true; content: { type: 'text'; text: string }[] };
const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ isError: true, content: [{ type: 'text', text: t }] });

// Calls the backend; returns the parsed body on 2xx, or a tool error carrying the backend's `error` text.
async function callBackend(path: string, init: { method: 'GET' | 'POST'; body?: unknown; timeoutMs?: number }): Promise<{ ok: true; status: number; json: any } | { ok: false; result: ToolResult }> {
  try {
    const res = await fetch(`${api}${path}`, {
      method: init.method,
      headers: { 'content-type': 'application/json', 'x-team-token': token },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
    });
    let json: any;
    try { json = await res.json(); } catch { json = undefined; }
    if (!res.ok) {
      const msg = typeof json?.error === 'string' ? json.error : `Backend rejected the request: HTTP ${res.status}`;
      return { ok: false, result: fail(msg) };
    }
    return { ok: true, status: res.status, json };
  } catch (e) {
    return { ok: false, result: fail(`Could not reach the backend: ${(e as Error).message}`) };
  }
}

const server = new McpServer({ name: 'team', version: '0.1.0' });

// TEAM_TOOLS: the short names this persona may call (from teamTools); unset offers every tool (tests).
const toolList = process.env.TEAM_TOOLS;
const offeredTools = toolList === undefined ? undefined : new Set(toolList.split(',').map((t) => t.trim()).filter((t) => t !== ''));
const offered = (name: string): boolean => offeredTools === undefined || offeredTools.has(name);

if (offered('propose_agreement')) server.registerTool(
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
        signal: AbortSignal.timeout(TIMEOUT_MS),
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

if (offered('post_message')) server.registerTool(
  'post_message',
  {
    description: 'Post a typed message into a ticket channel (default: the current one; pass `channel` when you are in a direct channel, e.g. right after open_ticket). The only way to pass anything to another persona or the developer.',
    inputSchema: {
      channel: short.optional(),
      type: z.enum(MESSAGE_TYPES),
      to: short.describe("Persona id, or 'you' for a question to the developer. Required for question and handoff; optional for proposal and decision (delivers them to that persona).").optional(),
      text: z.string().min(1).max(4000),
      blocking: z.boolean().optional(),
      options: z.array(short).max(4).optional(),
      replyTo: short.optional(),
      ref: short.optional(),
      open: short.optional(),
      why: short.optional(),
      rejected: short.optional(),
    },
  },
  async ({ channel: ch, ...message }) => {
    const r = await callBackend('/internal/messages', { method: 'POST', body: { persona, channel: ch ?? channel, message } });
    if (!r.ok) return r.result;
    // The id lets the persona point a later answer or follow-up (`replyTo`) at this message.
    const id = String(r.json?.message?.id ?? '');
    return text(r.json?.escalated === true ? `Escalated to the developer after two rounds (${id}).` : `Posted ${id}.`);
  },
);

const authorName = (a: string): string => (a === 'you' ? 'Developer' : a.charAt(0).toUpperCase() + a.slice(1));
const hhmm = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

if (offered('read_channel')) server.registerTool(
  'read_channel',
  {
    description: 'Read recent messages of a channel (default: the current one), oldest first. Each line starts with the message id, for replyTo.',
    inputSchema: { channel: short.optional(), limit: z.number().int().min(1).max(100).optional() },
  },
  async ({ channel: ch, limit }) => {
    const target = ch ?? channel;
    const qs = `persona=${encodeURIComponent(persona)}&limit=${limit ?? 30}`;
    const r = await callBackend(`/internal/channels/${encodeURIComponent(target)}?${qs}`, { method: 'GET' });
    if (!r.ok) return r.result;
    if (!Array.isArray(r.json)) return fail('Backend returned an unexpected response.');
    const lines = r.json.map(
      (m: any) => `${m.id} ${hhmm(m.at)} ${authorName(String(m.author))} ${m.type ?? m.kind}: ${String(m.text).replace(/\s*[\r\n]+\s*/g, ' ')}`,
    );
    return text(lines.join('\n'));
  },
);

if (offered('open_ticket')) server.registerTool(
  'open_ticket',
  {
    description: 'Open a new ticket and its channel (PM only; the backend enforces this).',
    inputSchema: { title: field.max(120) },
  },
  async ({ title }) => {
    const r = await callBackend('/internal/tickets', { method: 'POST', body: { persona, title } });
    if (!r.ok) return r.result;
    return text(`Opened ${r.json?.key} (channel ${r.json?.id}).`);
  },
);

if (offered('declare_files')) server.registerTool(
  'declare_files',
  {
    description: 'Declare the files or directories (a trailing / means a directory) you will change in this ticket, before changing any. The backend holds the ticket when another running ticket touches the same files.',
    inputSchema: { files: z.array(z.string().min(1).max(300)).min(1).max(200) },
  },
  async ({ files }) => {
    const r = await callBackend('/internal/files', { method: 'POST', body: { persona, channel, files } });
    if (!r.ok) return r.result;
    if (r.json?.held === true) {
      const first = Array.isArray(r.json.overlap) ? r.json.overlap[0] : undefined;
      const on = Array.isArray(first?.files) ? first.files.join(', ') : '';
      return text(`Held: ${r.json.key ?? channel} overlaps ${first?.ticket ?? 'another ticket'} on ${on}. The developer decides; stop here.`);
    }
    return text(`Declared ${files.length} files.`);
  },
);

if (offered('open_draft_pr')) server.registerTool(
  'open_draft_pr',
  {
    description: 'Open the draft pull request for this ticket (PM only, after the spec gate). The backend pushes the branch and creates the PR; give a short description of the change.',
    inputSchema: { body: z.string().min(1).max(2000) },
  },
  async ({ body }) => {
    const r = await callBackend('/internal/pr', { method: 'POST', body: { persona, channel, body }, timeoutMs: PR_TIMEOUT_MS });
    if (!r.ok) return r.result;
    return text(`Draft PR opened: ${r.json?.url}`);
  },
);

if (offered('request_approval')) server.registerTool(
  'request_approval',
  {
    description: 'Ask the developer to allow a tool you need but are not allowed to use. Give the exact tool pattern (e.g. Bash(npm test:*)) and why. The grant applies to this channel once approved.',
    inputSchema: { tool: z.string().min(1).max(220), why: field },
  },
  async ({ tool, why }) => {
    const r = await callBackend('/internal/approvals', { method: 'POST', body: { persona, channel, tool, why } });
    if (!r.ok) return r.result;
    return text(`Asked the developer for ${tool}; wait for the answer.`);
  },
);

if (offered('note_direct_task')) server.registerTool(
  'note_direct_task',
  {
    description: 'When the developer gives you a task directly in your own channel and you accept it, note it to the PM so the team stays informed. Give a one-line summary. Not for the PM.',
    inputSchema: { summary: field },
  },
  async ({ summary }) => {
    const r = await callBackend('/internal/direct-tasks', { method: 'POST', body: { persona, channel, summary } });
    if (!r.ok) return r.result;
    return text(r.json?.noted === false ? 'No PM to note it to.' : 'Noted to the PM.');
  },
);

await server.connect(new StdioServerTransport());
