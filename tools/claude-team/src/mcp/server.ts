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
// The backend runs `gh` searches and shallow clones (with their own limits) before answering.
const SCOUT_TIMEOUT_MS = 180_000;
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

if (offered('retitle_ticket')) server.registerTool(
  'retitle_ticket',
  {
    description: 'Rename the current ticket (PM only, from the ticket channel). Call it when the developer changes the ticket\'s scope, so the title states the new goal.',
    inputSchema: { title: field.max(120) },
  },
  async ({ title }) => {
    const r = await callBackend('/internal/ticket-title', { method: 'POST', body: { persona, channel, title } });
    if (!r.ok) return r.result;
    return text(`Renamed ${r.json?.key}: ${r.json?.title}`);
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

if (offered('list_skills')) server.registerTool(
  'list_skills',
  {
    description: 'Search the skills and agents a hired persona may name in `uses` (this repo\'s and every installed plugin\'s). Terms are matched against name and description. Returns one line per entry.',
    inputSchema: { query: z.string().max(200).describe('Space-separated terms; omit to list the first entries.').optional() },
  },
  async ({ query }) => {
    const r = await callBackend(`/internal/skills?persona=${encodeURIComponent(persona)}&q=${encodeURIComponent(query ?? '')}`, { method: 'GET' });
    if (!r.ok) return r.result;
    if (!Array.isArray(r.json)) return fail('Backend returned an unexpected response.');
    const lines = r.json.map((e: any) => `${e.name} (${e.kind}, ${e.source}): ${e.description}`);
    return text(lines.length > 0 ? lines.join('\n') : 'No skills match.');
  },
);

// Permissive on purpose: the backend validates and its error text is what the persona needs to fix the group.
const candidateShape = z.object({
  draft: z.object({}).passthrough().describe('Persona: id (a-z0-9-), name, role, model (haiku|sonnet|opus), effort (low|medium|high|xhigh|max), team (required: a team id from teams.yml), specialty (optional: one line, at most 120 characters), tools[], uses[] (skills/agents/docs by name or path), traits {plan none|per-unit, selfReview none|checklist|full-reviewer, tests gates|edge-cases, asksWhen blocked|any-ambiguity, turnsPerTask 1-500, maxActiveTickets 1-20}, compactFocus {keep[], drop[]}, character, duties.'),
  pitch: z.string().describe('One line: how this candidate differs from the others.'),
  reasons: z.record(z.string(), z.string()).describe('One short reason per `uses` entry, keyed by the entry.'),
});

if (offered('make_candidates')) server.registerTool(
  'make_candidates',
  {
    description: 'Post 2-3 candidate personas for one role as one card in your channel. They differ in skills and traits. The developer interviews them and hires one, asks you for changes, or discards. When revising a candidate the developer interviewed, keep its id, so the interview continues with it; give a new id to a new candidate.',
    inputSchema: {
      candidates: z.array(candidateShape).describe('2-3 candidates, same role, different id, name and skill set.'),
      brief: z.string().min(1).max(2000).describe('Why the team is hiring this role: the problem it solves, what success looks like and the facts the developer gave you, from the whole conversation, not only the last message. Every candidate reads it before its interview.'),
    },
  },
  async ({ candidates, brief }) => {
    const r = await callBackend('/internal/offers', { method: 'POST', body: { persona, channel, candidates, brief } });
    if (!r.ok) return r.result;
    const group = r.json?.group;
    const lines = [`Posted ${candidates.length} candidates (group ${String(group?.id ?? '')}); the developer will hire one, ask for changes, or discard.`];
    if (Array.isArray(group?.candidates)) {
      group.candidates.forEach((c: any, i: number) => {
        for (const w of Array.isArray(c?.warnings) ? c.warnings : []) lines.push(`Candidate ${i + 1} (${String(c?.draft?.id ?? '?')}): ${String(w)}`);
      });
    }
    return text(lines.join('\n'));
  },
);

// Permissive on purpose: the backend validates against the persona's file and its error text is what HR needs to fix the card.
if (offered('propose_change')) server.registerTool(
  'propose_change',
  {
    description: 'End a feedback session with one change card for the developer: a knob edit, new Character or Duties text, or one agreement, with the situation, behaviour and impact that justify it. A new card replaces the previous one.',
    inputSchema: {
      edit: z.object({}).passthrough().describe('Knobs: { model?, effort?, traits?: { plan, selfReview, tests, asksWhen, turnsPerTask, maxActiveTickets } } with only the values that change.').optional(),
      character: z.string().max(4000).describe('Full replacement text of the Character section.').optional(),
      duties: z.string().max(4000).describe('Full replacement text of the Duties section.').optional(),
      agreement: z.object({ rule: z.string(), why: z.string() }).passthrough().describe('One working agreement: rule and why (single lines, at most 300 characters).').optional(),
      situation: z.string().describe('SBI: the concrete situation (single line, at most 300 characters).'),
      behaviour: z.string().describe('SBI: what the persona did (single line, at most 300 characters).'),
      impact: z.string().describe('SBI: what it caused (single line, at most 300 characters).'),
    },
  },
  async (proposal) => {
    const r = await callBackend('/internal/proposals', { method: 'POST', body: { persona, channel, proposal } });
    if (!r.ok) return r.result;
    return text('Posted the change card.');
  },
);

if (offered('close_feedback')) server.registerTool(
  'close_feedback',
  {
    description: 'End a feedback session without a change, when the feedback maps to no knob, section or agreement. Say why in one line; the developer sees it.',
    inputSchema: { reason: field },
  },
  async ({ reason }) => {
    const r = await callBackend('/internal/feedback-close', { method: 'POST', body: { persona, channel, reason } });
    if (!r.ok) return r.result;
    return text('Closed without a change.');
  },
);

// ---- gap review: HR ----

// Permissive on purpose: the backend validates the card and its error text is what HR needs to fix it.
if (offered('propose_gap')) server.registerTool(
  'propose_gap',
  {
    description: 'Answer one gap from a [gap review] with a card for the developer: hire a new persona, or retrain an existing one (new specialty and uses). A new card for the same gap replaces the previous one.',
    inputSchema: {
      gap: short.describe('The gap id, e.g. G-001.'),
      proposal: z.enum(['hire', 'retrain']),
      role: z.string().describe('The role (single line, at most 30 characters). For retrain, the persona\'s current role.'),
      team: z.string().describe('hire: the new persona\'s team id from teams.yml (required). retrain: omit; the persona keeps its team.').optional(),
      specialty: z.string().describe('One line, at most 120 characters.').optional(),
      persona: z.string().describe('retrain only: the id of the persona to retrain.').optional(),
      uses: z.array(z.object({ entry: z.string(), reason: z.string() }).passthrough()).describe('Suggested uses entries (skills/agents/docs by name or path), each with a one-line reason: 1-12 for hire, 0-12 for retrain (a retrain needs a specialty or at least one entry); entry and reason single lines of at most 200 characters, no duplicate entries.'),
      why: z.string().describe('Single line, at most 300 characters; must contain the gap\'s measure (the number in its detail).'),
    },
  },
  async (card) => {
    const r = await callBackend('/internal/gaps/propose', { method: 'POST', body: { persona, channel, card } });
    if (!r.ok) return r.result;
    return text(`Posted ${r.json?.card?.key} for ${r.json?.card?.gap}; the developer decides.`);
  },
);

if (offered('close_gap')) server.registerTool(
  'close_gap',
  {
    description: 'Answer one gap from a [gap review] as not a real gap. Say why in one line (at most 300 characters); the developer sees it and the gap is dismissed.',
    inputSchema: { gap: short.describe('The gap id, e.g. G-001.'), reason: field },
  },
  async ({ gap, reason }) => {
    const r = await callBackend('/internal/gaps/close', { method: 'POST', body: { persona, channel, gap, reason } });
    if (!r.ok) return r.result;
    return text(`Closed ${gap} as not a gap.`);
  },
);

// ---- directory: HR ----

if (offered('read_directory')) server.registerTool(
  'read_directory',
  {
    description: "The whole team: teams with their lead and members, and each person's role, team, specialty, who they report to, skills with descriptions and first duty sentence. Use it to point the developer to the right person.",
    inputSchema: {},
  },
  async () => {
    const r = await callBackend('/internal/directory', { method: 'POST', body: { persona, channel } });
    if (!r.ok) return r.result;
    return text(JSON.stringify(r.json));
  },
);

if (offered('read_profile')) server.registerTool(
  'read_profile',
  {
    description: 'Everything about one persona: settings, tools, traits, character, full duties, skills, accepted agreements, tickets and stats.',
    inputSchema: { persona: short.describe('The persona id, e.g. ada.') },
  },
  async ({ persona: subject }) => {
    const r = await callBackend('/internal/profile', { method: 'POST', body: { persona, channel, subject } });
    if (!r.ok) return r.result;
    return text(JSON.stringify(r.json));
  },
);

if (offered('forward_message')) server.registerTool(
  'forward_message',
  {
    description: "Only when the developer asks you to pass something on: post text into another persona's direct chat, signed as forwarded by you at the developer's request, and wake them there. They answer the developer in their own chat; link them as @<id>. Use it from your own channel.",
    inputSchema: { persona: short.describe('The recipient persona id, e.g. rafal.'), text: z.string().min(1).max(4000) },
  },
  async ({ persona: to, text: body }) => {
    const r = await callBackend('/internal/forward', { method: 'POST', body: { persona, channel, to, text: body } });
    if (!r.ok) return r.result;
    return text(`Forwarded to @${r.json?.persona}; they answer the developer in their own chat.`);
  },
);

// ---- skill scouting: HR ----

// Permissive on purpose: the backend validates each item and its error text is what HR needs to fix the card.
if (offered('propose_skills')) server.registerTool(
  'propose_skills',
  {
    description: 'Post one suggestion card for one persona of this scouting session: the skills the AI Engineer cleared. A new card for the same persona replaces the previous one.',
    inputSchema: {
      persona: short.describe('The persona id the skills are for; one of the session\'s personas.'),
      items: z.array(z.object({}).passthrough()).describe('1-8 items: { uses, adds, why, overlap } (single lines, at most 300 characters), plus plugin and marketplace for a known marketplace, or repo (owner/name) and plugin for a reviewed repository.'),
    },
  },
  async ({ persona: target, items }) => {
    const r = await callBackend('/internal/scouting/card', { method: 'POST', body: { persona, channel, card: { persona: target, items } } });
    if (!r.ok) return r.result;
    return text('Posted the suggestion card.');
  },
);

if (offered('close_scouting')) server.registerTool(
  'close_scouting',
  {
    description: 'End a scouting session without suggestions, when nothing fits. Say why in one line; the developer sees it.',
    inputSchema: { reason: field },
  },
  async ({ reason }) => {
    const r = await callBackend('/internal/scouting/close', { method: 'POST', body: { persona, channel, reason } });
    if (!r.ok) return r.result;
    return text('Closed without suggestions.');
  },
);

if (offered('start_scouting')) server.registerTool(
  'start_scouting',
  {
    description: 'Open a skill scouting session for one persona and its gap, from your own channel or from a feedback session about that persona.',
    inputSchema: { persona: short.describe('The persona id.'), gap: z.string().min(1).max(1000).describe('What the persona does not know how to do.') },
  },
  async ({ persona: subject, gap }) => {
    const r = await callBackend('/internal/scouting/start', { method: 'POST', body: { persona, channel, subject, gap } });
    if (!r.ok) return r.result;
    return text(`Opened ${r.json?.key} (channel ${r.json?.id}).`);
  },
);

// ---- persona training ----

/** The defined keys of `o` only, so the backend sees exactly what the caller gave. */
const defined = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

if (offered('start_training')) server.registerTool(
  'start_training',
  {
    description: 'Open a training session for one persona, from your own channel: what it should learn to do. HR cannot be trained.',
    inputSchema: { persona: short.describe('The persona id.'), request: z.string().min(1).max(1000).describe('The function the persona should gain.') },
  },
  async ({ persona: subject, request }) => {
    const r = await callBackend('/internal/training/start', { method: 'POST', body: { persona, channel, subject, request } });
    if (!r.ok) return r.result;
    return text(`Opened ${r.json?.key} (channel ${r.json?.id}).`);
  },
);

if (offered('propose_training')) server.registerTool(
  'propose_training',
  {
    description: 'Post the training card for this session\'s persona: the Duties addition, skills, tools (each reviewed ok by the AI Engineer), and why it is still an extension, not a new role. A refusal that says "recruit instead" means call recommend_recruit.',
    inputSchema: {
      duties: z.string().min(1).max(400).describe('Sentences added to the persona\'s Duties as their own paragraph.'),
      skills: z.array(z.object({}).passthrough()).describe('Scouting items { uses, adds, why, overlap, plugin?, marketplace?, repo? }.').optional(),
      tools: z.array(z.object({ tool: short, why: field })).describe('At most 3 new tools, each with why the function needs it.').optional(),
      specialty: z.string().max(120).describe('Only without a team lead; with one, the lead\'s sharpen sets it.').optional(),
      extension: field.describe('One line: why this is still an extension of the role, not a new role.'),
    },
  },
  async ({ duties, skills, tools, specialty, extension }) => {
    const r = await callBackend('/internal/training/card', { method: 'POST', body: { persona, channel, card: defined({ duties, skills, tools, specialty, extension }) } });
    if (!r.ok) return r.result;
    return text('Posted the training card.');
  },
);

if (offered('recommend_recruit')) server.registerTool(
  'recommend_recruit',
  {
    description: 'Post a recruit card instead of training: the team lead judged the function outside the specialty, or a limit said recruit instead.',
    inputSchema: {
      reason: field, role: z.string().min(1).max(40).describe('The role to recruit.'), team: short.describe('A team id.'),
      specialty: z.string().max(120).optional(),
    },
  },
  async ({ reason, role, team, specialty }) => {
    const r = await callBackend('/internal/training/recruit', { method: 'POST', body: { persona, channel, card: defined({ reason, role, team, specialty }) } });
    if (!r.ok) return r.result;
    return text('Posted the recruit card.');
  },
);

if (offered('close_training')) server.registerTool(
  'close_training',
  {
    description: 'End a training session without a card, when nothing should change. Say why in one line; the developer sees it.',
    inputSchema: { reason: field },
  },
  async ({ reason }) => {
    const r = await callBackend('/internal/training/close', { method: 'POST', body: { persona, channel, reason } });
    if (!r.ok) return r.result;
    return text('Closed without a change.');
  },
);

if (offered('record_fit')) server.registerTool(
  'record_fit',
  {
    description: 'As the trained persona\'s team lead: judge the new function against its specialty. fits; sharpen with the restated specialty; or outside (recruit instead).',
    inputSchema: {
      verdict: z.enum(['fits', 'sharpen', 'outside']),
      specialty: z.string().max(120).describe('Only with sharpen: the restated specialty, one line.').optional(),
      reason: field,
    },
  },
  async ({ verdict, specialty, reason }) => {
    const r = await callBackend('/internal/training/fit', { method: 'POST', body: defined({ persona, channel, verdict, specialty, reason }) });
    if (!r.ok) return r.result;
    return text(`Recorded your fit verdict: ${verdict}.`);
  },
);

if (offered('review_tool')) server.registerTool(
  'review_tool',
  {
    description: 'Review one tool a training card would add, by its exact string (a changed pattern needs a new review): ok or reject, with why.',
    inputSchema: { tool: short, verdict: z.enum(['ok', 'reject']), notes: z.string().min(1).max(600).describe('What the tool can do here and why the verdict.') },
  },
  async ({ tool, verdict, notes }) => {
    const r = await callBackend('/internal/training/tool-review', { method: 'POST', body: { persona, channel, tool, verdict, notes } });
    if (!r.ok) return r.result;
    return text(`Recorded ${verdict} for ${tool}.`);
  },
);

// ---- team brainstorm ----

const idea = z.object({ title: z.string().min(1).max(80), text: z.string().min(1).max(600) });
const option = z.object({
  title: z.string().min(1).max(80), description: z.string().min(1).max(1000), pros: z.string().min(1).max(400), cons: z.string().min(1).max(400),
  supporters: z.array(short).describe('Member ids who support this option.'),
});

if (offered('propose_brainstorm')) server.registerTool(
  'propose_brainstorm',
  {
    description: 'Propose a team brainstorm to the developer. From a ticket, first ask the developer the question, then pass its id: the brainstorm answers it. From your own channel, the result becomes a new ticket.',
    inputSchema: {
      topic: field.describe('What the team should think through, one line.'),
      why: z.string().min(1).max(500).describe('Why this needs several views, one line.'),
      question: short.describe('From a ticket: the id of your own open question to the developer.').optional(),
      members: z.array(short).describe('Persona ids you suggest; the lead decides the line-up.').optional(),
    },
  },
  async ({ topic, why, question, members }) => {
    const r = await callBackend('/internal/brainstorm/propose', { method: 'POST', body: { persona, channel, input: defined({ topic, why, question, members }) } });
    if (!r.ok) return r.result;
    return text('Posted the brainstorm proposal.');
  },
);

if (offered('set_lineup')) server.registerTool(
  'set_lineup',
  {
    description: 'As the brainstorm lead: the members besides you and the TechLead (at most 4), and why, for the developer to confirm.',
    inputSchema: { members: z.array(short).max(4), why: field },
  },
  async ({ members, why }) => {
    const r = await callBackend('/internal/brainstorm/lineup', { method: 'POST', body: { persona, channel, input: { members, why } } });
    if (!r.ok) return r.result;
    return text('Posted the line-up.');
  },
);

if (offered('submit_ideas')) server.registerTool(
  'submit_ideas',
  {
    description: 'In a brainstorm\'s ideas round: your own ideas (0 to 5; an empty list passes). Nobody sees them until every member is in.',
    inputSchema: { ideas: z.array(idea).max(5) },
  },
  async ({ ideas }) => {
    const r = await callBackend('/internal/brainstorm/ideas', { method: 'POST', body: { persona, channel, input: { ideas } } });
    if (!r.ok) return r.result;
    return text('Your ideas are in.');
  },
);

if (offered('propose_outcome')) server.registerTool(
  'propose_outcome',
  {
    description: 'As the brainstorm lead: the outcome card. 2 to 4 options with pros, cons and supporters, your recommendation (an option index) and why, and consensus; without consensus, the dissent.',
    inputSchema: {
      summary: z.string().min(1).max(600), options: z.array(option).min(2).max(4), recommended: z.number().int().min(0).max(3),
      why: z.string().min(1).max(400), consensus: z.boolean(), dissent: z.string().min(1).max(400).optional(),
    },
  },
  async ({ summary, options, recommended, why, consensus, dissent }) => {
    const r = await callBackend('/internal/brainstorm/outcome', {
      method: 'POST', body: { persona, channel, input: defined({ summary, options, recommended, why, consensus, dissent }) },
    });
    if (!r.ok) return r.result;
    return text('Posted the outcome card.');
  },
);

if (offered('close_brainstorm')) server.registerTool(
  'close_brainstorm',
  {
    description: 'As the brainstorm lead: end the session without an outcome, when nothing useful came out. Say why in one line.',
    inputSchema: { reason: field },
  },
  async ({ reason }) => {
    const r = await callBackend('/internal/brainstorm/close', { method: 'POST', body: { persona, channel, reason } });
    if (!r.ok) return r.result;
    return text('Closed without an outcome.');
  },
);

// ---- skill scouting: R&D ----

if (offered('search_marketplaces')) server.registerTool(
  'search_marketplaces',
  {
    description: 'Search the plugins of every marketplace known on this machine. Terms are matched against name and description. One line per plugin.',
    inputSchema: { query: z.string().max(200).describe('Space-separated terms; omit to list the first plugins.').optional() },
  },
  async ({ query }) => {
    const r = await callBackend('/internal/scouting/marketplaces', { method: 'POST', body: { persona, channel, query: query ?? '' } });
    if (!r.ok) return r.result;
    const plugins = Array.isArray(r.json?.plugins) ? r.json.plugins : [];
    const lines = plugins.map((p: any) => `${p.name}@${p.marketplace}${p.installed === true ? ' (installed)' : ''}: ${p.description ?? ''}`);
    return text(lines.length > 0 ? lines.join('\n') : 'No plugins match.');
  },
);

if (offered('search_github')) server.registerTool(
  'search_github',
  {
    description: 'Search GitHub repositories by exactly one of a topic or a query, sorted by stars. Growth is the star change between sweeps.',
    inputSchema: {
      topic: z.string().max(50).describe('A GitHub topic, e.g. claude-skills.').optional(),
      query: z.string().max(80).describe('Free text: letters, digits, spaces, . _ -').optional(),
    },
  },
  async ({ topic, query }) => {
    const r = await callBackend('/internal/scouting/github', {
      method: 'POST', body: { persona, channel, ...(topic !== undefined ? { topic } : {}), ...(query !== undefined ? { query } : {}) }, timeoutMs: SCOUT_TIMEOUT_MS,
    });
    if (!r.ok) return r.result;
    const hits = Array.isArray(r.json?.hits) ? r.json.hits : [];
    const lines = hits.map((h: any) => [
      `${h.repo}: ${h.stars} stars`,
      ...(h.growth ? [`+${h.growth.stars} in ${h.growth.days} days`] : []),
      ...(h.archived === true ? ['archived'] : []),
      `pushed ${h.pushedAt}: ${h.description ?? ''}`,
    ].join(', '));
    return text(lines.length > 0 ? lines.join('\n') : 'No repositories match.');
  },
);

if (offered('search_marketplace_repos')) server.registerTool(
  'search_marketplace_repos',
  {
    description: 'Find GitHub repositories that carry a plugin marketplace (.claude-plugin/marketplace.json). One owner/name per line.',
    inputSchema: { query: z.string().max(80).describe('Optional free text to narrow the search.').optional() },
  },
  async ({ query }) => {
    const r = await callBackend('/internal/scouting/github-marketplaces', {
      method: 'POST', body: { persona, channel, ...(query !== undefined ? { query } : {}) }, timeoutMs: SCOUT_TIMEOUT_MS,
    });
    if (!r.ok) return r.result;
    const repos = Array.isArray(r.json?.repos) ? r.json.repos : [];
    return text(repos.length > 0 ? repos.join('\n') : 'No repositories match.');
  },
);

// ---- skill scouting: AI Engineer ----

if (offered('fetch_source')) server.registerTool(
  'fetch_source',
  {
    description: 'Shallow-clone a GitHub repository (owner/name) for review into a cache outside the repo. Nothing in it is run. Returns its path, commit sha, marketplace, external plugins, links and the files to read first.',
    inputSchema: { repo: short.describe('owner/name') },
  },
  async ({ repo }) => {
    const r = await callBackend('/internal/scouting/fetch', { method: 'POST', body: { persona, channel, repo }, timeoutMs: SCOUT_TIMEOUT_MS });
    if (!r.ok) return r.result;
    const m = r.json?.marketplace;
    const list = (v: unknown): string => (Array.isArray(v) && v.length > 0 ? v.join(', ') : 'none');
    return text([
      `Fetched ${repo}@${r.json?.sha} into ${r.json?.path}.`,
      `Marketplace: ${m ? `${m.name} (${(Array.isArray(m.plugins) ? m.plugins : []).join(', ')})` : 'none'}`,
      `External plugins (installed from outside this repository): ${list(r.json?.external)}`,
      `Links (symlinks and gitlinks): ${list(r.json?.links)}`,
      `Risky files: ${list(r.json?.risky)}`,
    ].join('\n'));
  },
);

if (offered('record_review')) server.registerTool(
  'record_review',
  {
    description: 'Record your verdict on a fetched repository at the sha fetch_source returned: ok or reject, with why.',
    inputSchema: {
      repo: short.describe('owner/name'),
      sha: short.describe('The full commit sha fetch_source returned.'),
      verdict: z.enum(['ok', 'reject']),
      notes: z.string().min(1).max(600).describe('What you read and why the verdict.'),
    },
  },
  async ({ repo, sha, verdict, notes }) => {
    const r = await callBackend('/internal/scouting/review', { method: 'POST', body: { persona, channel, repo, sha, verdict, notes } });
    if (!r.ok) return r.result;
    return text(`Recorded ${verdict} for ${repo}@${sha.slice(0, 7)}.`);
  },
);

// ---- memory and tuning: AI Engineer ----

if (offered('read_stats')) server.registerTool(
  'read_stats',
  {
    description: 'Read the team stats (per persona: turns, turns per ticket, questions to the developer per ticket, compactions, questions re-asked after a compaction, cap stops), the team settings, and each persona\'s current turnsPerTask, maxActiveTickets and compactFocus. Returns JSON.',
    inputSchema: {},
  },
  async () => {
    const r = await callBackend('/internal/aie/stats', { method: 'POST', body: { persona, channel } });
    if (!r.ok) return r.result;
    return text(JSON.stringify({ settings: r.json?.settings, stats: r.json?.stats, personas: r.json?.personas }));
  },
);

if (offered('list_agreements')) server.registerTool(
  'list_agreements',
  {
    description: 'List one persona\'s accepted agreements with their ids, one per line, for a memory card.',
    inputSchema: { persona: short.describe('The persona id.') },
  },
  async ({ persona: subject }) => {
    const r = await callBackend('/internal/aie/agreements', { method: 'POST', body: { persona, channel, subject } });
    if (!r.ok) return r.result;
    const list = Array.isArray(r.json?.agreements) ? r.json.agreements : [];
    const lines = list.map((a: any) => `${a.id}: ${String(a.rule)} (because ${String(a.why)})`);
    return text(lines.length > 0 ? lines.join('\n') : 'No accepted agreements.');
  },
);

// Permissive on purpose: the backend validates each item and its error text is what the AI Engineer needs to fix the card.
if (offered('propose_memory')) server.registerTool(
  'propose_memory',
  {
    description: 'Post one memory card for one persona: merge 2-5 accepted agreements into one, retire one, or promote one into a Docs/knowledge-base file. The developer applies or skips each item. A new card for the same persona replaces the previous one.',
    inputSchema: {
      persona: short.describe('The persona id whose agreements the card changes.'),
      evidence: z.string().describe('What you saw that calls for the card (1-600 characters).'),
      items: z.array(z.object({}).passthrough()).describe('1-10 items: { action: "merge", agreements: [2-5 ids], rule, why }, { action: "retire", agreement, why } or { action: "promote", agreement, file, why }. rule and why are single lines of at most 300 characters; file is a Docs/knowledge-base/NN-name.md path. An agreement appears in one item only. A merge\'s why is the reason for the merged rule, written to follow "because" in the persona\'s prompt; put why the merge is needed in evidence.'),
    },
  },
  async ({ persona: target, evidence, items }) => {
    const r = await callBackend('/internal/aie/memory', { method: 'POST', body: { persona, channel, card: { persona: target, evidence, items } } });
    if (!r.ok) return r.result;
    return text(`Posted ${r.json?.card?.key}; the developer applies or skips each item.`);
  },
);

if (offered('propose_tuning')) server.registerTool(
  'propose_tuning',
  {
    description: 'Post one tuning card: each item sets one value and cites the stat behind it. A new tuning card replaces the previous one.',
    inputSchema: {
      evidence: z.string().describe('What you saw that calls for the card (1-600 characters).'),
      items: z.array(z.object({}).passthrough()).describe('1-8 items: { target: "team", key: compactAt (0.5-0.9) | ticketTurnCap (10-500) | sweepHours (0-168), value, why } or { target: "persona", persona, key: turnsPerTask (1-500) | maxActiveTickets (1-20) | compactFocus ({ keep, drop }, each 1-10 single-line entries of at most 120 characters), value, why }. why is a single line of at most 300 characters and must contain the number it cites. One item per value; never the current value.'),
    },
  },
  async ({ evidence, items }) => {
    const r = await callBackend('/internal/aie/tuning', { method: 'POST', body: { persona, channel, card: { evidence, items } } });
    if (!r.ok) return r.result;
    return text(`Posted ${r.json?.card?.key}; the developer applies or skips each item.`);
  },
);

await server.connect(new StdioServerTransport());
