import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPersonas } from '../src/personas.ts';
import { validateRecruit, validateTraining } from '../src/training/card.ts';
import { BadRequest } from '../src/team/ticket-router.ts';
import type { FitRecord, Persona, SkillEntry, Team, ToolReview, TrainingSession } from '../src/types.ts';

const all = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url)));
const bartek = all.find((p) => p.id === 'bartek')!;
const rafal = all.find((p) => p.id === 'rafal')!;
const teams: Team[] = [{ id: 'engineering', name: 'Engineering', lead: 'tomek' }, { id: 'ai', name: 'AI', lead: 'marta' }];
const at = '2026-12-19T00:00:00.000Z';
const installed: SkillEntry[] = [{ name: 'superpowers:test-driven-development', kind: 'skill', source: 'plugin:superpowers@official', description: 'TDD' }];
const fit = (verdict: FitRecord['verdict'], specialty?: string): FitRecord => ({ verdict, reason: 'r', by: 'tomek', at, ...(specialty ? { specialty } : {}) });
const review = (tool: string, verdict: ToolReview['verdict'] = 'ok'): ToolReview => ({ tool, verdict, notes: `notes on ${tool}`, by: 'marta', at });

function session(o: Partial<TrainingSession> = {}): TrainingSession {
  return {
    id: 'tr-001', key: 'TR-001', persona: 'bartek', request: 'x', origin: 'developer', hr: 'hania', rnd: 'rafal', aie: 'marta',
    lead: 'tomek', fit: fit('fits'), toolReviews: [], status: 'open', turnsUsed: 0, at, ...o,
  };
}
function ctx(o: { persona?: Persona; session?: Partial<TrainingSession> } = {}) {
  return {
    persona: o.persona ?? bartek, session: session(o.session), teams, installed, catalog: [], skipped: [], registered: [],
    latestFetch: () => undefined, latestReview: () => undefined,
  };
}
const input = (o: Record<string, unknown> = {}) => ({ duties: 'Also reviews pull requests.', extension: 'reviewing is part of developing', ...o });
const refused = (message: string | RegExp) => (e: unknown) => e instanceof BadRequest && (typeof message === 'string' ? e.message === message : message.test(e.message));

test('with a lead, fit is required', () => {
  assert.throws(() => validateTraining(input(), ctx({ session: { fit: undefined } })), refused('the team lead has not judged fit yet'));
});

test('outside sends the card to recruitment', () => {
  assert.throws(() => validateTraining(input(), ctx({ session: { fit: fit('outside') } })), refused('the team lead judged it outside the specialty; recommend_recruit'));
});

test('sharpen takes the lead specialty and refuses another', () => {
  const c = validateTraining(input(), ctx({ session: { fit: fit('sharpen', 'backend and reviews') } }));
  assert.equal(c.specialty, 'backend and reviews');
  assert.equal(c.fit?.verdict, 'sharpen');
  assert.throws(() => validateTraining(input({ specialty: 'something else' }), ctx({ session: { fit: fit('sharpen', 'backend and reviews') } })), BadRequest);
  assert.equal(validateTraining(input({ specialty: 'backend and reviews' }), ctx({ session: { fit: fit('sharpen', 'backend and reviews') } })).specialty, 'backend and reviews');
});

test('fits refuses a specialty', () => {
  assert.throws(() => validateTraining(input({ specialty: 'x' }), ctx()), BadRequest);
});

test('without a lead there is no fit and the specialty is optional', () => {
  const c = validateTraining(input({ specialty: 'backend' }), ctx({ session: { lead: undefined, fit: undefined } }));
  assert.equal(c.fit, undefined);
  assert.equal(c.specialty, 'backend');
});

test('a tool needs an ok review of the exact string', () => {
  const tools = [{ tool: 'Bash(npm test:*)', why: 'runs tests' }];
  assert.throws(() => validateTraining(input({ tools }), ctx()), refused('Bash(npm test:*) has no ok review from the AI Engineer'));
  assert.throws(() => validateTraining(input({ tools }), ctx({ session: { toolReviews: [review('Bash(npm test:*)', 'reject')] } })), refused('Bash(npm test:*) has no ok review from the AI Engineer'));
  assert.throws(() => validateTraining(input({ tools }), ctx({ session: { toolReviews: [review('Bash(npm test)')] } })), refused('Bash(npm test:*) has no ok review from the AI Engineer'));
  const c = validateTraining(input({ tools }), ctx({ session: { toolReviews: [review('Bash(npm test:*)')] } }));
  assert.deepEqual(c.tools, [{ tool: 'Bash(npm test:*)', why: 'runs tests', review: 'notes on Bash(npm test:*)' }]);
});

test('web tools are never granted', () => {
  assert.throws(() => validateTraining(input({ tools: [{ tool: 'WebFetch', why: 'w' }] }), ctx({ session: { toolReviews: [review('WebFetch')] } })), refused('network tools cannot be granted'));
});

test('a web-reading persona gets no tool, without recruit instead', () => {
  const c = ctx({ persona: rafal, session: { persona: 'rafal', lead: 'marta', toolReviews: [review('Grep')] } });
  assert.throws(() => validateTraining(input({ tools: [{ tool: 'Grep', why: 'w' }] }), c), refused('Rafał reads the web and gets no other tools'));
});

test('a held tool is refused', () => {
  assert.throws(() => validateTraining(input({ tools: [{ tool: 'Grep', why: 'w' }] }), ctx({ session: { toolReviews: [review('Grep')] } })), refused('Grep is already held'));
});

test('four tools: tools added would be 4 of 3; recruit instead', () => {
  const names = ['Bash(npm test:*)', 'Bash(npm run build:*)', 'Bash(npm ci:*)', 'Bash(npx tsc:*)'];
  const c = ctx({ session: { toolReviews: names.map((t) => review(t)) } });
  assert.throws(() => validateTraining(input({ tools: names.map((tool) => ({ tool, why: 'w' })) }), c), refused('tools added would be 4 of 3; recruit instead'));
});

test('uses 11: recruit instead', () => {
  const full = { ...bartek, uses: Array.from({ length: 10 }, (_, i) => `u${i}`) };
  assert.throws(() => validateTraining(input({ skills: [{ uses: 'superpowers:test-driven-development', adds: 'a', why: 'w', overlap: 'none' }] }), ctx({ persona: full })),
    refused('uses would be 11 of 10; recruit instead'));
});

test('duties over the limit: recruit instead', () => {
  const long = { ...bartek, duties: 'x'.repeat(1400) };
  assert.throws(() => validateTraining(input({ duties: 'y'.repeat(150) }), ctx({ persona: long })), refused(/^duties would be 1552 of 1500 characters; recruit instead$/));
});

test('a valid card carries skills, tools, usage and the fit snapshot', () => {
  const c = validateTraining(input({
    skills: [{ uses: 'superpowers:test-driven-development', adds: 'a', why: 'w', overlap: 'none' }],
    tools: [{ tool: 'Bash(npm test:*)', why: 'runs tests' }],
  }), ctx({ session: { toolReviews: [review('Bash(npm test:*)')] } }));
  assert.equal(c.kind, 'training');
  assert.equal(c.skills?.[0]?.trust, 'installed');
  assert.equal(c.fit?.verdict, 'fits');
  assert.equal(c.extension, 'reviewing is part of developing');
  assert.deepEqual(c.usage, {
    uses: bartek.uses.length + 1, tools: bartek.tools.length + 1, toolsAdded: 1,
    duties: `${bartek.duties.replace(/\r\n/g, '\n').trim()}\n\nAlso reviews pull requests.`.length,
  });
});

test('shape: duties 1-400, extension required, unknown keys refused', () => {
  assert.throws(() => validateTraining(input({ duties: '' }), ctx()), BadRequest);
  assert.throws(() => validateTraining(input({ duties: 'x'.repeat(401) }), ctx()), BadRequest);
  assert.throws(() => validateTraining({ duties: 'x' }, ctx()), BadRequest);
  assert.throws(() => validateTraining(input({ extension: 'two\nlines' }), ctx()), BadRequest);
  assert.throws(() => validateTraining(input({ other: 1 }), ctx()), refused('unknown field other'));
  assert.throws(() => validateTraining(input({ tools: [{ tool: 'Grep' }] }), ctx()), BadRequest);
});

test('validateRecruit checks reason, role, team and specialty', () => {
  assert.deepEqual(validateRecruit({ reason: 'a new role', role: 'Reviewer', team: 'engineering', specialty: 'code review' }, teams),
    { kind: 'recruit', reason: 'a new role', role: 'Reviewer', team: 'engineering', specialty: 'code review' });
  assert.deepEqual(validateRecruit({ reason: 'r', role: 'Reviewer', team: 'ai' }, teams), { kind: 'recruit', reason: 'r', role: 'Reviewer', team: 'ai' });
  assert.throws(() => validateRecruit({ reason: 'r', role: 'Reviewer', team: 'nope' }, teams), BadRequest);
  assert.throws(() => validateRecruit({ reason: 'r', role: 'x'.repeat(41), team: 'ai' }, teams), BadRequest);
  assert.throws(() => validateRecruit({ reason: '', role: 'R', team: 'ai' }, teams), BadRequest);
  assert.throws(() => validateRecruit({ reason: 'r', role: 'R', team: 'ai', specialty: 'x'.repeat(121) }, teams), BadRequest);
  assert.throws(() => validateRecruit({ reason: 'r', role: 'R', team: 'ai', extra: 1 }, teams), BadRequest);
});

test('duties: a heading line is refused and CRLF reads as LF', () => {
  assert.throws(() => validateTraining(input({ duties: 'Line one.\n# Heading' }), ctx()), refused('duties must not contain a line starting with "#"'));
  assert.equal(validateTraining(input({ duties: 'Line one.\r\nLine two.' }), ctx()).duties, 'Line one.\nLine two.');
});
