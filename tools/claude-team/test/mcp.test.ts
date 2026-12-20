import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mcpConfigFor } from '../src/mcp/config.ts';
import { teamTools } from '../src/claude/args.ts';
import { loadPersonas } from '../src/personas.ts';

const SERVER = fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url));

interface Seen { url?: string; token?: string | string[]; body?: unknown }

async function withServer(
  status: number,
  fn: (client: Client, seen: Seen) => Promise<void>,
  apiOverride?: string,
  resBody: unknown = {},
  extra: { env?: Record<string, string>; delayMs?: number } = {},
): Promise<void> {
  const seen: Seen = {};
  const stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.url = req.url;
      seen.token = req.headers['x-team-token'];
      seen.body = raw ? JSON.parse(raw) : undefined;
      setTimeout(() => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(resBody));
      }, extra.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  const api = apiOverride ?? `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...(process.env as Record<string, string>), TEAM_API: api, TEAM_TOKEN: 'tok', TEAM_PERSONA: 'bartek', TEAM_CHANNEL: 'dm-bartek', ...extra.env },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'test', version: '0' });
  try {
    await client.connect(transport);
    await fn(client, seen);
  } finally {
    await client.close();
    stub.closeAllConnections();
    await new Promise<void>((r) => stub.close(() => r()));
  }
}

test('config points at server with env', () => {
  const cfg = mcpConfigFor({
    api: 'http://127.0.0.1:1', token: 't', persona: 'bartek', channel: 'dm-bartek', serverPath: '/x/server.ts',
    tools: ['mcp__team__post_message', 'mcp__team__declare_files'],
  }) as any;
  assert.deepEqual(cfg, {
    mcpServers: {
      team: {
        command: process.execPath,
        args: ['/x/server.ts'],
        env: {
          TEAM_API: 'http://127.0.0.1:1', TEAM_TOKEN: 't', TEAM_PERSONA: 'bartek', TEAM_CHANNEL: 'dm-bartek',
          TEAM_TOOLS: 'post_message,declare_files',
        },
      },
    },
  });
});

const ALL_TOOLS = [
  'close_brainstorm', 'close_feedback', 'close_gap', 'close_scouting', 'close_training', 'declare_files', 'fetch_source', 'forward_message', 'list_agreements', 'list_skills', 'make_candidates', 'note_direct_task', 'open_draft_pr',
  'open_ticket', 'post_message', 'propose_agreement', 'propose_brainstorm', 'propose_change', 'propose_gap', 'propose_memory', 'propose_outcome', 'propose_skills', 'propose_training', 'propose_tuning', 'read_channel', 'read_directory', 'read_profile', 'read_stats',
  'recommend_recruit', 'record_fit', 'record_review', 'request_approval', 'retitle_ticket', 'review_tool', 'search_github', 'search_marketplace_repos', 'search_marketplaces', 'set_lineup', 'start_scouting', 'start_training', 'submit_ideas',
];

test('the server offers only the tools in TEAM_TOOLS', async () => {
  const personas = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
  const qa = personas.find((p) => p.role === 'QA')!;
  const env = (mcpConfigFor({ api: 'x', token: 't', persona: qa.id, channel: 'c', serverPath: 's', tools: teamTools(qa) }) as any)
    .mcpServers.team.env as Record<string, string>;
  await withServer(200, async (client) => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.ok(!names.includes('declare_files'));
    assert.ok(!names.includes('open_ticket'));
    assert.deepEqual(names, teamTools(qa).map((t) => t.replace('mcp__team__', '')).sort());
  }, undefined, {}, { env: { TEAM_TOOLS: env.TEAM_TOOLS! } });
});

test('without TEAM_TOOLS the server offers every tool', async () => {
  await withServer(200, async (client) => {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ALL_TOOLS);
  });
});

test('propose_agreement posts to backend', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_agreement', arguments: { rule: 'r', why: 'w' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Proposed; the developer will accept or reject it.');
    assert.equal(seen.url, '/internal/agreements');
    assert.equal(seen.token, 'tok');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', rule: 'r', why: 'w' });
  });
});

test('rejects empty rule', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_agreement', arguments: { rule: '', why: 'w' } });
    assert.equal(r.isError, true);
    assert.equal(seen.url, undefined);
  });
});

test('rejects multi-line rule', async () => {
  await withServer(200, async (client, seen) => {
    for (const args of [{ rule: 'a\nb', why: 'w' }, { rule: 'r', why: 'a\rb' }]) {
      const r: any = await client.callTool({ name: 'propose_agreement', arguments: args });
      assert.equal(r.isError, true);
    }
    assert.equal(seen.url, undefined);
  });
});

test('returns tool error with status on HTTP failure', async () => {
  await withServer(403, async (client) => {
    const r: any = await client.callTool({ name: 'propose_agreement', arguments: { rule: 'r', why: 'w' } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /403/);
  });
});

test('returns tool error on network failure without crashing', async () => {
  await withServer(200, async (client) => {
    const r: any = await client.callTool({ name: 'propose_agreement', arguments: { rule: 'r', why: 'w' } });
    assert.equal(r.isError, true);
    const again: any = await client.callTool({ name: 'propose_agreement', arguments: { rule: 'r', why: 'w' } });
    assert.equal(again.isError, true);
  }, 'http://127.0.0.1:1');
});

test('post_message forwards and reports escalation', async () => {
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'post_message', arguments: { type: 'question', to: 'ola', text: 'which?', blocking: true, options: ['a', 'b'] } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Escalated to the developer after two rounds (m-9).');
    assert.equal(seen.url, '/internal/messages');
    assert.equal(seen.token, 'tok');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', message: { type: 'question', to: 'ola', text: 'which?', blocking: true, options: ['a', 'b'] } });
  }, undefined, { escalated: true, message: { id: 'm-9' } });
  await withServer(201, async (client) => {
    const r: any = await client.callTool({ name: 'post_message', arguments: { type: 'status', text: 'done' } });
    assert.equal(r.content[0].text, 'Posted m-10.');
  }, undefined, { escalated: false, message: { id: 'm-10' } });
});

test('post_message posts to an explicit channel', async () => {
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'post_message', arguments: { channel: 'gil-007', type: 'handoff', to: 'ola', text: 'goal', ref: 'x' } });
    assert.notEqual(r.isError, true);
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'gil-007', message: { type: 'handoff', to: 'ola', text: 'goal', ref: 'x' } });
  });
  await withServer(201, async (client, seen) => {
    await client.callTool({ name: 'post_message', arguments: { type: 'status', text: 'done' } });
    assert.equal((seen.body as any).channel, 'dm-bartek');
  });
});

test('post_message surfaces backend error text', async () => {
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'post_message', arguments: { type: 'status', text: 'x' } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'Message is over 150 words.');
  }, undefined, { error: 'Message is over 150 words.' });
});

test('post_message rejects unknown type and huge text before the network', async () => {
  await withServer(201, async (client, seen) => {
    const a: any = await client.callTool({ name: 'post_message', arguments: { type: 'ack', text: 'x' } });
    assert.equal(a.isError, true);
    const b: any = await client.callTool({ name: 'post_message', arguments: { type: 'status', text: 'x'.repeat(4001) } });
    assert.equal(b.isError, true);
    assert.equal(seen.url, undefined);
  });
});

test('read_channel renders lines', async () => {
  const msgs = [
    { id: '1', channel: 'gil-001', author: 'you', kind: 'text', text: 'hi\nthere', at: '2026-12-16T09:05:00.000Z' },
    { id: '2', channel: 'gil-001', author: 'ola', kind: 'team', type: 'question', text: 'which?', at: '2026-12-16T09:06:00.000Z' },
  ];
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'read_channel', arguments: { channel: 'gil-001', limit: 5 } });
    assert.notEqual(r.isError, true);
    assert.equal(seen.url, '/internal/channels/gil-001?persona=bartek&limit=5');
    assert.equal(seen.token, 'tok');
    const hhmm = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    assert.equal(
      r.content[0].text,
      `1 ${hhmm(msgs[0].at)} Developer text: hi there\n2 ${hhmm(msgs[1].at)} Ola question: which?`,
    );
  }, undefined, msgs);
});

test('read_channel defaults to current channel and limit 30', async () => {
  await withServer(200, async (client, seen) => {
    await client.callTool({ name: 'read_channel', arguments: {} });
    assert.equal(seen.url, '/internal/channels/dm-bartek?persona=bartek&limit=30');
  }, undefined, []);
});

test('read_channel surfaces backend error text', async () => {
  await withServer(403, async (client) => {
    const r: any = await client.callTool({ name: 'read_channel', arguments: { channel: 'gil-009' } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'Not a member.');
  }, undefined, { error: 'Not a member.' });
});

test('open_ticket returns the key', async () => {
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'open_ticket', arguments: { title: 'Add ingredients' } });
    assert.equal(r.content[0].text, 'Opened GIL-006 (channel gil-006).');
    assert.equal(seen.url, '/internal/tickets');
    assert.deepEqual(seen.body, { persona: 'bartek', title: 'Add ingredients' });
  }, undefined, { key: 'GIL-006', id: 'gil-006' });
});

test('open_ticket surfaces 403 and rejects multi-line title', async () => {
  await withServer(403, async (client) => {
    const r: any = await client.callTool({ name: 'open_ticket', arguments: { title: 't' } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'Only the PM opens tickets.');
  }, undefined, { error: 'Only the PM opens tickets.' });
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'open_ticket', arguments: { title: 'a\nb' } });
    assert.equal(r.isError, true);
    assert.equal(seen.url, undefined);
  });
});

test('open_ticket rejects a title over 120 chars', async () => {
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'open_ticket', arguments: { title: 'a'.repeat(121) } });
    assert.equal(r.isError, true);
    assert.equal(seen.url, undefined);
  });
});

test('declare_files posts to /internal/files and reports a hold', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'declare_files', arguments: { files: ['src/a.cs', 'src/b/'] } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Declared 2 files.');
    assert.equal(seen.url, '/internal/files');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', files: ['src/a.cs', 'src/b/'] });
  }, undefined, { ok: true, held: false, overlap: [] });
  await withServer(200, async (client) => {
    const r: any = await client.callTool({ name: 'declare_files', arguments: { files: ['src/'] } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Held: GIL-002 overlaps GIL-001 on src/a.cs, src/b.cs. The developer decides; stop here.');
  }, undefined, { ok: true, held: true, key: 'GIL-002', overlap: [{ ticket: 'GIL-001', files: ['src/a.cs', 'src/b.cs'] }] });
  await withServer(403, async (client) => {
    const r: any = await client.callTool({ name: 'declare_files', arguments: { files: ['x'] } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'not approved');
  }, undefined, { error: 'not approved' });
});

test('retitle_ticket posts to /internal/ticket-title and reports the new title', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'retitle_ticket', arguments: { title: 'Ingredient count under price' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Renamed GIL-007: Ingredient count under price');
    assert.equal(seen.url, '/internal/ticket-title');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', title: 'Ingredient count under price' });
  }, undefined, { key: 'GIL-007', title: 'Ingredient count under price' });
});

test('open_draft_pr posts to /internal/pr and reports the url', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'open_draft_pr', arguments: { body: 'Adds wrapping.' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Draft PR opened: https://github.com/o/r/pull/7');
    assert.equal(seen.url, '/internal/pr');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', body: 'Adds wrapping.' });
  }, undefined, { url: 'https://github.com/o/r/pull/7' });
  await withServer(409, async (client) => {
    const r: any = await client.callTool({ name: 'open_draft_pr', arguments: { body: 'x' } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'uncommitted changes');
  }, undefined, { error: 'uncommitted changes' });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'open_draft_pr', arguments: { body: 'a'.repeat(2001) } });
    assert.equal(r.isError, true);
    assert.equal(seen.url, undefined);
  });
});

test('open_draft_pr outlasts the default backend timeout', async () => {
  const slow = { env: { TEAM_TIMEOUT_MS: '100' }, delayMs: 600 };
  // Other tools keep the default timeout.
  await withServer(200, async (client) => {
    const r: any = await client.callTool({ name: 'declare_files', arguments: { files: ['x'] } });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /Could not reach the backend/);
  }, undefined, { ok: true, held: false, overlap: [] }, slow);
  // The PR call has its own, longer one.
  await withServer(200, async (client) => {
    const r: any = await client.callTool({ name: 'open_draft_pr', arguments: { body: 'x' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Draft PR opened: https://x/pull/1');
  }, undefined, { url: 'https://x/pull/1' }, slow);
});

test('request_approval posts to /internal/approvals', async () => {
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'request_approval', arguments: { tool: 'Bash(npm test:*)', why: 'run the tests' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Asked the developer for Bash(npm test:*); wait for the answer.');
    assert.equal(seen.url, '/internal/approvals');
    assert.equal(seen.token, 'tok');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', tool: 'Bash(npm test:*)', why: 'run the tests' });
  });
});

test('note_direct_task posts to /internal/direct-tasks', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'note_direct_task', arguments: { summary: 'fix the login test' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Noted to the PM.');
    assert.equal(seen.url, '/internal/direct-tasks');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', summary: 'fix the login test' });
  }, undefined, { noted: true });
});

test('note_direct_task says so when there is no PM', async () => {
  await withServer(200, async (client) => {
    const r: any = await client.callTool({ name: 'note_direct_task', arguments: { summary: 'x' } });
    assert.equal(r.content[0].text, 'No PM to note it to.');
  }, undefined, { noted: false });
});

test('request_approval surfaces a backend rejection', async () => {
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'request_approval', arguments: { tool: 'bash(x)', why: 'w' } });
    assert.equal(r.isError, true);
  }, undefined, { error: 'tool must look like Bash or Bash(pattern)' });
});

test('make_candidates description asks to keep revised ids', async () => {
  await withServer(200, async (client) => {
    const tool = (await client.listTools()).tools.find((t) => t.name === 'make_candidates')!;
    assert.match(tool.description ?? '', /When revising a candidate the developer interviewed, keep its id, so the interview continues with it; give a new id to a new candidate\./);
    assert.match(JSON.stringify(tool.inputSchema), /Every candidate reads it before its interview/);
    assert.deepEqual((tool.inputSchema as { required?: string[] }).required?.sort(), ['brief', 'candidates']);
  });
});

test('make_candidates and list_skills call the backend', async () => {
  const entry = { name: 'alpha', kind: 'skill', source: 'repo', description: 'Does alpha.' };
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'list_skills', arguments: { query: 'al pha' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'alpha (skill, repo): Does alpha.');
    assert.equal(seen.url, '/internal/skills?persona=bartek&q=al%20pha');
    assert.equal(seen.token, 'tok');
  }, undefined, [entry]);
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'list_skills', arguments: {} });
    assert.equal(r.content[0].text, 'No skills match.');
    assert.equal(seen.url, '/internal/skills?persona=bartek&q=');
  }, undefined, []);

  const candidates = [{ draft: { id: 'a' }, pitch: 'p', reasons: { x: 'y' } }, { draft: { id: 'b' }, pitch: 'p', reasons: {} }];
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'make_candidates', arguments: { candidates, brief: 'Gates replace review.' } });
    assert.notEqual(r.isError, true);
    assert.equal(
      r.content[0].text,
      'Posted 2 candidates (group g1); the developer will hire one, ask for changes, or discard.\nCandidate 1 (a): uses "z" is not installed; install it or drop it',
    );
    assert.equal(seen.url, '/internal/offers');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', candidates, brief: 'Gates replace review.' });
  }, undefined, { group: { id: 'g1', candidates: [{ draft: { id: 'a' }, warnings: ['uses "z" is not installed; install it or drop it'] }, { draft: { id: 'b' }, warnings: [] }] } });
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'make_candidates', arguments: { candidates } });
    assert.equal(r.isError, true, 'a brief is required');
    assert.equal(seen.url, undefined);
  }, undefined, { group: { id: 'g1' } });
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'make_candidates', arguments: { candidates, brief: 'b' } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'group: needs 2-3 candidates');
  }, undefined, { error: 'group: needs 2-3 candidates' });
});

test('propose_change and close_feedback call the backend', async () => {
  const proposal = { agreement: { rule: 'r', why: 'w' }, situation: 's', behaviour: 'b', impact: 'i' };
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_change', arguments: proposal });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Posted the change card.');
    assert.equal(seen.url, '/internal/proposals');
    assert.equal(seen.token, 'tok');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', proposal });
  }, undefined, { proposal: { id: 'p1' } });
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'propose_change', arguments: proposal });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'the edit changes nothing');
  }, undefined, { error: 'the edit changes nothing' });

  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'close_feedback', arguments: { reason: 'maps to no knob' } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Closed without a change.');
    assert.equal(seen.url, '/internal/feedback-close');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', reason: 'maps to no knob' });
  });
  await withServer(403, async (client) => {
    const r: any = await client.callTool({ name: 'close_feedback', arguments: { reason: 'x' } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'only HR can close its own open feedback session');
  }, undefined, { error: 'only HR can close its own open feedback session' });
});

test('the R&D and AI Engineer servers offer their scouting tools', async () => {
  const base = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)))[0]!;
  for (const role of ['R&D', 'AI Engineer']) {
    const p = { ...base, role };
    const env = (mcpConfigFor({ api: 'x', token: 't', persona: p.id, channel: 'c', serverPath: 's', tools: teamTools(p) }) as any).mcpServers.team.env as Record<string, string>;
    await withServer(200, async (client) => {
      const names = (await client.listTools()).tools.map((t) => t.name).sort();
      assert.deepEqual(names, teamTools(p).map((t) => t.replace('mcp__team__', '')).sort(), role);
    }, undefined, {}, { env: { TEAM_TOOLS: env.TEAM_TOOLS! } });
  }
});

test('HR scouting tools call the backend', async () => {
  const items = [{ uses: 'alpha', adds: 'a', why: 'w', overlap: 'none' }];
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_skills', arguments: { persona: 'kasia', items } });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Posted the suggestion card.');
    assert.equal(seen.url, '/internal/scouting/card');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', card: { persona: 'kasia', items } });
  }, undefined, { card: { id: 'c1' } });
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'propose_skills', arguments: { persona: 'kasia', items } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'unreviewed sources are never suggested: alpha');
  }, undefined, { error: 'unreviewed sources are never suggested: alpha' });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'close_scouting', arguments: { reason: 'nothing fits' } });
    assert.equal(r.content[0].text, 'Closed without suggestions.');
    assert.equal(seen.url, '/internal/scouting/close');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', reason: 'nothing fits' });
  });
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'start_scouting', arguments: { persona: 'kasia', gap: 'No Playwright.' } });
    assert.equal(r.content[0].text, 'Opened SC-002 (channel sc-002).');
    assert.equal(seen.url, '/internal/scouting/start');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', subject: 'kasia', gap: 'No Playwright.' });
  }, undefined, { id: 'sc-002', key: 'SC-002' });
});

test('R&D scouting tools call the backend and render hits', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'search_marketplaces', arguments: { query: 'review' } });
    assert.equal(r.content[0].text, 'code-review@official (installed): Reviews code.\nlint@acme: ');
    assert.equal(seen.url, '/internal/scouting/marketplaces');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', query: 'review' });
  }, undefined, { plugins: [{ name: 'code-review', marketplace: 'official', description: 'Reviews code.', installed: true }, { name: 'lint', marketplace: 'acme', description: '', installed: false }] });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'search_github', arguments: { topic: 'claude-skills' } });
    assert.equal(r.content[0].text, 'acme/skills: 120 stars, +30 in 7 days, pushed 2026-12-01: Skills.\nold/thing: 5 stars, archived, pushed 2020-01-01: ');
    assert.equal(seen.url, '/internal/scouting/github');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', topic: 'claude-skills' });
  }, undefined, { hits: [
    { repo: 'acme/skills', description: 'Skills.', stars: 120, pushedAt: '2026-12-01', url: 'u', archived: false, growth: { stars: 30, days: 7 } },
    { repo: 'old/thing', description: '', stars: 5, pushedAt: '2020-01-01', url: 'u', archived: true },
  ] });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'search_marketplace_repos', arguments: {} });
    assert.equal(r.content[0].text, 'No repositories match.');
    assert.equal(seen.url, '/internal/scouting/github-marketplaces');
  }, undefined, { repos: [] });
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'search_github', arguments: { query: 'x' } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'gh is not installed');
  }, undefined, { error: 'gh is not installed' });
});

test('AI Engineer scouting tools call the backend', async () => {
  const sha = 'a'.repeat(40);
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'fetch_source', arguments: { repo: 'acme/skills' } });
    assert.equal(r.content[0].text, `Fetched acme/skills@${sha} into /c/x.\nMarketplace: acme (lint, fmt)\nExternal plugins (installed from outside this repository): far\nLinks (symlinks and gitlinks): vendor, docs/link\nRisky files: hooks/run.sh`);
    assert.equal(seen.url, '/internal/scouting/fetch');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', repo: 'acme/skills' });
  }, undefined, { path: '/c/x', sha, marketplace: { name: 'acme', plugins: ['lint', 'fmt'] }, external: ['far'], links: ['vendor', 'docs/link'], risky: ['hooks/run.sh'] });
  await withServer(200, async (client) => {
    const r: any = await client.callTool({ name: 'fetch_source', arguments: { repo: 'acme/skills' } });
    assert.equal(r.content[0].text, `Fetched acme/skills@${sha} into /c/x.\nMarketplace: none\nExternal plugins (installed from outside this repository): none\nLinks (symlinks and gitlinks): none\nRisky files: none`);
  }, undefined, { path: '/c/x', sha, marketplace: null, external: [], links: [], risky: [] });
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'record_review', arguments: { repo: 'acme/skills', sha, verdict: 'reject', notes: 'runs curl in a hook' } });
    assert.equal(r.content[0].text, 'Recorded reject for acme/skills@aaaaaaa.');
    assert.equal(seen.url, '/internal/scouting/review');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', repo: 'acme/skills', sha, verdict: 'reject', notes: 'runs curl in a hook' });
  }, undefined, { recorded: true });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'record_review', arguments: { repo: 'acme/skills', sha, verdict: 'maybe', notes: 'x' } });
    assert.equal(r.isError, true);
    assert.equal(seen.url, undefined);
  });
});

test('fetch_source and the GitHub searches outlast the default backend timeout', async () => {
  const slow = { env: { TEAM_TIMEOUT_MS: '100' }, delayMs: 600 };
  const calls: [string, Record<string, unknown>][] = [['fetch_source', { repo: 'acme/skills' }], ['search_github', { topic: 'x' }], ['search_marketplace_repos', {}]];
  for (const [name, args] of calls) {
    await withServer(200, async (client) => {
      const r: any = await client.callTool({ name, arguments: args });
      assert.notEqual(r.isError, true, name);
    }, undefined, { path: 'p', sha: 's', marketplace: null, risky: [], hits: [], repos: [] }, slow);
  }
});

test('AI Engineer memory and tuning tools call the backend', async () => {
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'read_stats', arguments: {} });
    assert.notEqual(r.isError, true);
    assert.equal(seen.url, '/internal/aie/stats');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek' });
    assert.deepEqual(JSON.parse(r.content[0].text), { settings: { compactAt: 0.7 }, stats: [], personas: [] });
  }, undefined, { settings: { compactAt: 0.7 }, stats: [], personas: [] });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'list_agreements', arguments: { persona: 'kasia' } });
    assert.equal(r.content[0].text, 'a1: Rule A (because why A)\na2: Rule B (because why B)');
    assert.equal(seen.url, '/internal/aie/agreements');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', subject: 'kasia' });
  }, undefined, { agreements: [{ id: 'a1', rule: 'Rule A', why: 'why A' }, { id: 'a2', rule: 'Rule B', why: 'why B' }] });
  await withServer(200, async (client) => {
    const r: any = await client.callTool({ name: 'list_agreements', arguments: { persona: 'kasia' } });
    assert.equal(r.content[0].text, 'No accepted agreements.');
  }, undefined, { agreements: [] });
  const items = [{ action: 'retire', agreement: 'a1', why: 'stale' }];
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_memory', arguments: { persona: 'kasia', evidence: 'two rules overlap', items } });
    assert.equal(r.content[0].text, 'Posted MC-001; the developer applies or skips each item.');
    assert.equal(seen.url, '/internal/aie/memory');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', card: { persona: 'kasia', evidence: 'two rules overlap', items } });
  }, undefined, { card: { key: 'MC-001' } });
  const tuning = [{ target: 'team', key: 'compactAt', value: 0.6, why: '4 re-asks' }];
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_tuning', arguments: { evidence: 're-asks', items: tuning } });
    assert.equal(r.content[0].text, 'Posted TC-001; the developer applies or skips each item.');
    assert.equal(seen.url, '/internal/aie/tuning');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', card: { evidence: 're-asks', items: tuning } });
  }, undefined, { card: { key: 'TC-001' } });
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'propose_tuning', arguments: { evidence: 're-asks', items: tuning } });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'cite the stat behind compactAt');
  }, undefined, { error: 'cite the stat behind compactAt' });
});

test('propose_memory says a merge\'s why is the reason for the merged rule', async () => {
  const base = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)))[0]!;
  const p = { ...base, role: 'AI Engineer' };
  const env = (mcpConfigFor({ api: 'x', token: 't', persona: p.id, channel: 'c', serverPath: 's', tools: teamTools(p) }) as any).mcpServers.team.env as Record<string, string>;
  await withServer(200, async (client) => {
    const tool: any = (await client.listTools()).tools.find((t) => t.name === 'propose_memory');
    const items = String(tool.inputSchema.properties.items.description);
    assert.match(items, /A merge's why is the reason for the merged rule, written to follow "because" in the persona's prompt; put why the merge is needed in evidence\./);
  }, undefined, {}, { env: { TEAM_TOOLS: env.TEAM_TOOLS! } });
});

test('HR gap tools call the backend and state their limits', async () => {
  const card = { gap: 'G-001', proposal: 'hire', role: 'Analyst', team: 'analytics', uses: [{ entry: 'alpha', reason: 'r' }], why: '0 members' };
  await withServer(201, async (client, seen) => {
    const tool: any = (await client.listTools()).tools.find((t) => t.name === 'propose_gap');
    const described = `${tool.description} ${JSON.stringify(tool.inputSchema)}`;
    for (const limit of ['300', '120', '200', '12']) assert.ok(described.includes(limit), limit);
    const r: any = await client.callTool({ name: 'propose_gap', arguments: card });
    assert.notEqual(r.isError, true);
    assert.equal(r.content[0].text, 'Posted GC-001 for G-001; the developer decides.');
    assert.equal(seen.url, '/internal/gaps/propose');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', card });
  }, undefined, { card: { key: 'GC-001', gap: 'G-001' } });
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'propose_gap', arguments: card });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'why must contain the gap\'s measure 0');
  }, undefined, { error: 'why must contain the gap\'s measure 0' });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'close_gap', arguments: { gap: 'G-002', reason: 'Covered by the globs' } });
    assert.equal(r.content[0].text, 'Closed G-002 as not a gap.');
    assert.equal(seen.url, '/internal/gaps/close');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', gap: 'G-002', reason: 'Covered by the globs' });
  }, undefined, { ok: true });
});

test('record_fit is offered to every persona; review_tool to the AI Engineer only; training tools to HR', () => {
  const all = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
  const names = (id: string) => teamTools(all.find((p) => p.id === id)!).map((t) => t.replace('mcp__team__', ''));
  for (const id of ['bartek', 'tomek', 'hania', 'marta', 'rafal']) assert.ok(names(id).includes('record_fit'), id);
  assert.ok(names('marta').includes('review_tool'));
  assert.ok(!names('bartek').includes('review_tool'));
  for (const t of ['start_training', 'propose_training', 'recommend_recruit', 'close_training']) {
    assert.ok(names('hania').includes(t), t);
    assert.ok(!names('tomek').includes(t), t);
  }
});

test('training tools call the backend', async () => {
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'start_training', arguments: { persona: 'kasia', request: 'Write e2e tests.' } });
    assert.equal(r.content[0].text, 'Opened TR-002 (channel tr-002).');
    assert.equal(seen.url, '/internal/training/start');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', subject: 'kasia', request: 'Write e2e tests.' });
  }, undefined, { id: 'tr-002', key: 'TR-002' });
  const card = { duties: 'Also reviews.', extension: 'still a developer', tools: [{ tool: 'Bash(npm test:*)', why: 'tests' }] };
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_training', arguments: card });
    assert.equal(r.content[0].text, 'Posted the training card.');
    assert.equal(seen.url, '/internal/training/card');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', card });
  }, undefined, { card: { id: 'c1' } });
  await withServer(400, async (client) => {
    const r: any = await client.callTool({ name: 'propose_training', arguments: card });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'uses would be 11 of 10; recruit instead');
  }, undefined, { error: 'uses would be 11 of 10; recruit instead' });
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'recommend_recruit', arguments: { reason: 'r', role: 'Reviewer', team: 'engineering' } });
    assert.equal(r.content[0].text, 'Posted the recruit card.');
    assert.equal(seen.url, '/internal/training/recruit');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', card: { reason: 'r', role: 'Reviewer', team: 'engineering' } });
  }, undefined, { card: { id: 'c2' } });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'close_training', arguments: { reason: 'nothing to add' } });
    assert.equal(r.content[0].text, 'Closed without a change.');
    assert.equal(seen.url, '/internal/training/close');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', reason: 'nothing to add' });
  });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'record_fit', arguments: { verdict: 'sharpen', specialty: 'backend and reviews', reason: 'close' } });
    assert.equal(r.content[0].text, 'Recorded your fit verdict: sharpen.');
    assert.equal(seen.url, '/internal/training/fit');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', verdict: 'sharpen', specialty: 'backend and reviews', reason: 'close' });
  });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'review_tool', arguments: { tool: 'Bash(npm test:*)', verdict: 'ok', notes: 'runs tests' } });
    assert.equal(r.content[0].text, 'Recorded ok for Bash(npm test:*).');
    assert.equal(seen.url, '/internal/training/tool-review');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', tool: 'Bash(npm test:*)', verdict: 'ok', notes: 'runs tests' });
  });
});

test('propose_brainstorm and submit_ideas are offered to every persona; the lead tools to the PO only', () => {
  const all = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
  const names = (id: string) => teamTools(all.find((p) => p.id === id)!).map((t) => t.replace('mcp__team__', ''));
  for (const id of ['bartek', 'tomek', 'ola', 'hania']) {
    assert.ok(names(id).includes('propose_brainstorm'), id);
    assert.ok(names(id).includes('submit_ideas'), id);
  }
  for (const t of ['set_lineup', 'propose_outcome', 'close_brainstorm']) {
    assert.ok(names('ola').includes(t), t);
    assert.ok(!names('bartek').includes(t), t);
  }
});

test('brainstorm tools call the backend', async () => {
  const proposal = { topic: 'Cache prices?', why: 'several views', question: 'm-1', members: ['kasia'] };
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_brainstorm', arguments: proposal });
    assert.equal(r.content[0].text, 'Posted the brainstorm proposal.');
    assert.equal(seen.url, '/internal/brainstorm/propose');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', input: proposal });
  }, undefined, { card: { id: 'c1' } });
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'set_lineup', arguments: { members: ['kasia'], why: 'QA risk' } });
    assert.equal(r.content[0].text, 'Posted the line-up.');
    assert.equal(seen.url, '/internal/brainstorm/lineup');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', input: { members: ['kasia'], why: 'QA risk' } });
  }, undefined, { card: { id: 'c2' } });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'submit_ideas', arguments: { ideas: [{ title: 'Inbox', text: 'One per team.' }] } });
    assert.equal(r.content[0].text, 'Your ideas are in.');
    assert.equal(seen.url, '/internal/brainstorm/ideas');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', input: { ideas: [{ title: 'Inbox', text: 'One per team.' }] } });
  });
  const outcome = {
    summary: 's', options: [{ title: 'A', description: 'a', pros: 'p', cons: 'c', supporters: ['ola'] }, { title: 'B', description: 'b', pros: 'p', cons: 'c', supporters: [] }],
    recommended: 0, why: 'w', consensus: true,
  };
  await withServer(201, async (client, seen) => {
    const r: any = await client.callTool({ name: 'propose_outcome', arguments: outcome });
    assert.equal(r.content[0].text, 'Posted the outcome card.');
    assert.equal(seen.url, '/internal/brainstorm/outcome');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', input: outcome });
  }, undefined, { card: { id: 'c3' } });
  await withServer(200, async (client, seen) => {
    const r: any = await client.callTool({ name: 'close_brainstorm', arguments: { reason: 'nothing useful' } });
    assert.equal(r.content[0].text, 'Closed without an outcome.');
    assert.equal(seen.url, '/internal/brainstorm/close');
    assert.deepEqual(seen.body, { persona: 'bartek', channel: 'dm-bartek', reason: 'nothing useful' });
  });
});
