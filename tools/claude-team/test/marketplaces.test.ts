import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { buildMarketplaceCatalog, isSafeRepo, marketplaceInstall, registeredMarketplaces, searchMarketplaces, thirdPartyInstall } from '../src/hr/marketplaces.ts';
import { BadRequest } from '../src/team/ticket-router.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'plugins');

test('catalog lists both marketplaces with installed flags and drops unsafe names', () => {
  const c = buildMarketplaceCatalog(FIXTURES);
  assert.deepEqual(c.map((p) => `${p.name}@${p.marketplace}:${p.installed}`), [
    'sec-scan@alpha:true',
    'api-docs@alpha:false',
    'api-security@beta:false',
    'elsewhere@beta:false',
  ]);
  assert.equal(c[0]!.description, 'Security scanner for code.');
  assert.equal(c[0]!.category, 'security');
});

test('repo comes from github sources and github url/git-subdir sources only', () => {
  const c = buildMarketplaceCatalog(FIXTURES);
  const repo = (n: string): string | undefined => c.find((p) => p.name === n)!.repo;
  assert.equal(repo('api-docs'), 'acme/api-docs');
  assert.equal(repo('api-security'), 'acme/plugins');
  assert.equal(repo('sec-scan'), undefined);
  assert.equal(repo('elsewhere'), undefined);
});

test('descriptions are one line of at most 300 characters', () => {
  const c = buildMarketplaceCatalog(FIXTURES);
  assert.ok(c.every((p) => !p.description.includes('\n') && p.description.length <= 300));
});

test('registeredMarketplaces lists every known_marketplaces.json key', () => {
  // `ghost` has no readable plugins and is still registered.
  assert.deepEqual(registeredMarketplaces(FIXTURES), ['alpha', 'beta', 'ghost', 'bad name; rm']);
  assert.deepEqual(registeredMarketplaces(mkdtempSync(join(tmpdir(), 'none-'))), []);
});

test('a missing pluginsDir gives an empty catalog', () => {
  assert.deepEqual(buildMarketplaceCatalog(join(mkdtempSync(join(tmpdir(), 'mp-')), 'none')), []);
});

test('searchMarketplaces requires every term and honours the limit', () => {
  const c = buildMarketplaceCatalog(FIXTURES);
  assert.deepEqual(searchMarketplaces(c, 'security api').map((p) => p.name), ['api-security']);
  assert.deepEqual(searchMarketplaces(c, 'API').map((p) => p.name), ['api-docs', 'api-security']);
  assert.equal(searchMarketplaces(c, 'api', 1).length, 1);
});

test('install builders produce the exact commands', () => {
  assert.equal(marketplaceInstall('foo', 'bar'), 'claude plugin install foo@bar');
  assert.equal(
    thirdPartyInstall('acme/plugins', 'acme', 'foo'),
    'claude plugin marketplace add acme/plugins\nclaude plugin install foo@acme',
  );
});

test('install builders refuse unsafe names instead of escaping them', () => {
  assert.throws(() => marketplaceInstall('foo$(id)', 'bar'), BadRequest);
  assert.throws(() => marketplaceInstall('foo', 'bar baz'), BadRequest);
  assert.throws(() => marketplaceInstall('', 'bar'), BadRequest);
  assert.throws(() => thirdPartyInstall('acme/plugins; id', 'acme', 'foo'), BadRequest);
  assert.throws(() => thirdPartyInstall('acme', 'acme', 'foo'), BadRequest);
  assert.throws(() => thirdPartyInstall('acme/plugins', 'a`b`', 'foo'), BadRequest);
  assert.throws(() => thirdPartyInstall('acme/plugins', 'acme', '-x\nrm'), BadRequest);
});

test('isSafeRepo accepts owner/name only', () => {
  assert.equal(isSafeRepo('acme/plugins'), true);
  assert.equal(isSafeRepo('acme/plugins/extra'), false);
  assert.equal(isSafeRepo('../etc'), false);
  assert.equal(isSafeRepo('acme/pl ugins'), false);
});
