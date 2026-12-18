import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { buildSkillCatalog, searchSkills } from '../src/hr/skills.ts';
import type { SkillEntry } from '../src/types.ts';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'skills-'));
}
function put(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}
const fm = (name: string | null, description: string): string =>
  `---\n${name ? `name: ${name}\n` : ''}description: ${description}\n---\nbody\n`;

test('catalog lists repo skills and agents', () => {
  const repo = tmp();
  put(join(repo, '.claude/skills/alpha/SKILL.md'), fm('alpha', '"Does alpha."'));
  put(join(repo, '.claude/skills/beta-folder/SKILL.md'), fm(null, '"Does beta."'));
  put(join(repo, '.claude/agents/zed.md'), fm('zed', '"An agent."'));
  put(join(repo, '.claude/agents/plain.md'), fm(null, '"Plain agent."'));
  const c = buildSkillCatalog({ repoRoot: repo, pluginsDir: join(repo, 'none') });
  assert.deepEqual(c.map((e) => [e.name, e.kind, e.source]), [
    ['alpha', 'skill', 'repo'],
    ['beta-folder', 'skill', 'repo'],
    ['plain', 'agent', 'repo'],
    ['zed', 'agent', 'repo'],
  ]);
  assert.equal(c[0]!.description, 'Does alpha.');
});

test('catalog lists plugin skills under plugin-prefixed names from the newest install', () => {
  const root = tmp();
  const plugins = join(root, 'plugins');
  const oldDir = join(root, 'cache', 'sp', '1.0.0');
  const newDir = join(root, 'cache', 'sp', '2.0.0');
  put(join(oldDir, 'skills/old-skill/SKILL.md'), fm('old-skill', 'old'));
  put(join(newDir, 'skills/brainstorming/SKILL.md'), fm('brainstorming', 'think first'));
  put(join(newDir, 'agents/helper.md'), fm('helper', 'helps'));
  mkdirSync(plugins, { recursive: true });
  writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'sp@market': [
        { scope: 'user', installPath: oldDir, version: '1.0.0', lastUpdated: '2026-01-01T00:00:00.000Z' },
        { scope: 'user', installPath: newDir, version: '2.0.0', lastUpdated: '2026-11-12T19:51:12.328Z' },
      ],
    },
  }));
  const c = buildSkillCatalog({ repoRoot: join(root, 'norepo'), pluginsDir: plugins });
  assert.deepEqual(c.map((e) => [e.name, e.kind, e.source]), [
    ['sp:brainstorming', 'skill', 'plugin:sp@market'],
    ['sp:helper', 'agent', 'plugin:sp@market'],
  ]);
});

test('catalog survives a missing or broken manifest and bad skill files', () => {
  const root = tmp();
  const repo = join(root, 'repo');
  put(join(repo, '.claude/skills/good/SKILL.md'), fm('good', 'ok'));
  put(join(repo, '.claude/skills/nofm/SKILL.md'), 'just text, no frontmatter\n');
  put(join(repo, '.claude/skills/badyaml/SKILL.md'), '---\nname: [unclosed\n---\n');
  put(join(repo, '.claude/agents/bad.md'), '---\n: : :\n---\n');
  const missing = buildSkillCatalog({ repoRoot: repo, pluginsDir: join(root, 'missing') });
  assert.deepEqual(missing.map((e) => e.name), ['good']);

  const plugins = join(root, 'plugins');
  mkdirSync(plugins);
  writeFileSync(join(plugins, 'installed_plugins.json'), '{ not json');
  assert.deepEqual(buildSkillCatalog({ repoRoot: repo, pluginsDir: plugins }).map((e) => e.name), ['good']);

  writeFileSync(join(plugins, 'installed_plugins.json'), JSON.stringify({
    plugins: { 'x@m': [{ installPath: join(root, 'gone'), lastUpdated: 'z' }], 'y@m': 'oops', 'z@m': [] },
  }));
  assert.deepEqual(buildSkillCatalog({ repoRoot: repo, pluginsDir: plugins }).map((e) => e.name), ['good']);
  assert.deepEqual(buildSkillCatalog({ repoRoot: join(root, 'nope'), pluginsDir: join(root, 'nope') }), []);
});

test('descriptions are single-line and capped at 300 chars', () => {
  const repo = tmp();
  put(join(repo, '.claude/skills/folded/SKILL.md'), '---\nname: folded\ndescription: >-\n  line one\n  line   two\n---\n');
  put(join(repo, '.claude/skills/long/SKILL.md'), fm('long', `"${'word '.repeat(200).trim()}"`));
  const c = buildSkillCatalog({ repoRoot: repo, pluginsDir: join(repo, 'none') });
  const folded = c.find((e) => e.name === 'folded')!;
  const long = c.find((e) => e.name === 'long')!;
  assert.equal(folded.description, 'line one line two');
  assert.equal(long.description.length, 300);
  assert.ok(!/\s{2}|\n/.test(long.description));
});

test('search matches every term in name or description', () => {
  const cat: SkillEntry[] = [
    { name: 'sp:brainstorming', kind: 'skill', source: 'plugin:sp@m', description: 'Think before building' },
    { name: 'testing-check', kind: 'skill', source: 'repo', description: 'Write tests with AwesomeAssertions' },
    { name: 'plan', kind: 'agent', source: 'repo', description: 'Builds plans' },
  ];
  assert.deepEqual(searchSkills(cat, 'BRAIN think').map((e) => e.name), ['sp:brainstorming']);
  assert.deepEqual(searchSkills(cat, 'tests awesome').map((e) => e.name), ['testing-check']);
  assert.deepEqual(searchSkills(cat, 'brain tests'), []);
  assert.equal(searchSkills(cat, '').length, 3);
  assert.equal(searchSkills(cat, '   ', 2).length, 2);
});
