import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mcpConfigFor } from '../src/mcp/config.ts';

const SERVER = fileURLToPath(new URL('../src/mcp/server.ts', import.meta.url));

interface Seen { url?: string; token?: string | string[]; body?: unknown }

async function withServer(
  status: number,
  fn: (client: Client, seen: Seen) => Promise<void>,
  apiOverride?: string,
): Promise<void> {
  const seen: Seen = {};
  const stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.url = req.url;
      seen.token = req.headers['x-team-token'];
      seen.body = JSON.parse(raw);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  const api = apiOverride ?? `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...(process.env as Record<string, string>), TEAM_API: api, TEAM_TOKEN: 'tok', TEAM_PERSONA: 'bartek', TEAM_CHANNEL: 'dm-bartek' },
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
  const cfg = mcpConfigFor({ api: 'http://127.0.0.1:1', token: 't', persona: 'bartek', channel: 'dm-bartek', serverPath: '/x/server.ts' }) as any;
  assert.deepEqual(cfg, {
    mcpServers: {
      team: {
        command: process.execPath,
        args: ['/x/server.ts'],
        env: { TEAM_API: 'http://127.0.0.1:1', TEAM_TOKEN: 't', TEAM_PERSONA: 'bartek', TEAM_CHANNEL: 'dm-bartek' },
      },
    },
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
