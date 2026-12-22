import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { teamTools } from './claude/args.ts';
import { runTurn } from './claude/runner.ts';
import { createTicketGit, resolveBase } from './git/ticket-git.ts';
import { createServer } from './http/server.ts';
import { mcpConfigFor } from './mcp/config.ts';
import { loadPersonas } from './personas.ts';
import { Router } from './router.ts';
import { AgreementStore } from './state/agreements.ts';
import { AieCardStore } from './state/aie-cards.ts';
import { ApprovalStore } from './state/approvals.ts';
import { FeedbackStore } from './state/feedback.ts';
import { InterviewStore } from './state/interviews.ts';
import { GapCardStore } from './state/gap-cards.ts';
import { GapStore } from './state/gaps.ts';
import { OfferStore } from './state/offers.ts';
import { ScoutingStore } from './state/scouting.ts';
import { TrainingStore } from './state/training.ts';
import { BrainstormStore } from './state/brainstorm.ts';
import { PreferencesStore } from './state/preferences.ts';
import { SnapshotStore } from './state/snapshots.ts';
import { SettingsStore, overrideNotes, watchSettings } from './state/settings.ts';
import { StatsStore } from './state/stats.ts';
import { startSweep } from './scout/github.ts';
import { realRunner } from './scout/run.ts';
import { ChangeLog } from './state/changes.ts';
import { ChannelLog } from './state/channels.ts';
import { repoId, statePaths } from './state/paths.ts';
import { RunStore } from './state/runs.ts';
import { SessionMap } from './state/sessions.ts';
import { inferPrefix, TicketStore } from './state/tickets.ts';
import type { TeamEvent } from './types.ts';

const { values } = parseArgs({
  options: {
    repo: { type: 'string' },
    port: { type: 'string', default: '4870' },
    state: { type: 'string' },
    'context-window': { type: 'string', default: '200000' },
    'compact-at': { type: 'string', default: '0.7' },
    'turn-timeout-min': { type: 'string', default: '20' },
    'ticket-prefix': { type: 'string' },
    'ticket-turn-cap': { type: 'string', default: '60' },
    base: { type: 'string' },
    'push-remote': { type: 'string', default: 'origin' },
    'pr-repo': { type: 'string' },
    'runs-dir': { type: 'string' },
    'personas-dir': { type: 'string' },
    'plugins-dir': { type: 'string' },
    'scout-cache': { type: 'string' },
    'scout-max-kb': { type: 'string', default: '20000' },
    'sweep-hours': { type: 'string', default: '0' },
    'gap-turns-per-day': { type: 'string', default: '3' },
    'scout-topics': { type: 'string', default: 'claude-code-plugin,claude-code-skills,claude-skills' },
  },
});

function num(name: string, raw: string, ok: (n: number) => boolean, hint: string): number {
  const n = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(n) || !ok(n)) {
    console.error(`claude-team: --${name} must be ${hint}`);
    process.exit(1);
  }
  return n;
}

const port = num('port', values.port!, (n) => Number.isInteger(n) && n >= 0 && n <= 65535, 'an integer from 0 to 65535');
const contextWindow = num('context-window', values['context-window']!, (n) => Number.isInteger(n) && n > 0, 'a positive integer');
const compactAt = num('compact-at', values['compact-at']!, (n) => n > 0 && n <= 1, 'a number above 0 and at most 1');
const turnTimeoutMin = num('turn-timeout-min', values['turn-timeout-min']!, (n) => n > 0, 'a positive number');
if (compactAt < 0.5 || compactAt > 0.9) {
  console.error(`claude-team: warning: --compact-at ${compactAt} is outside 0.5-0.9, the range the AI Engineer may tune within`);
}
const ticketTurnCap = num('ticket-turn-cap', values['ticket-turn-cap']!, (n) => Number.isInteger(n) && n > 0, 'a positive integer');
const scoutMaxKb = num('scout-max-kb', values['scout-max-kb']!, (n) => Number.isInteger(n) && n > 0, 'a positive integer');
const sweepHours = num('sweep-hours', values['sweep-hours']!, (n) => n >= 0, 'a number of hours, 0 or more');
const gapTurnsPerDay = num('gap-turns-per-day', values['gap-turns-per-day']!, (n) => Number.isInteger(n) && n >= 0 && n <= 20, 'an integer from 0 to 20');
const scoutTopics = values['scout-topics']!.split(',').map((t) => t.trim()).filter((t) => t !== '');

function resolveRepo(): string {
  if (values.repo) return path.resolve(values.repo);
  try {
    return path.resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
  } catch {
    console.error('claude-team: could not find the repo; run inside a git repo or pass --repo <path>');
    process.exit(1);
  }
}

const repoRoot = resolveRepo();
const stateRoot = values.state ? path.resolve(values.state) : path.join(os.homedir(), '.claude-team', repoId(repoRoot));
const paths = statePaths(stateRoot);
fs.mkdirSync(paths.runDir, { recursive: true });

const here = path.dirname(fileURLToPath(import.meta.url));
const personasDir = values['personas-dir'] ? path.resolve(values['personas-dir']) : path.join(here, '..', 'personas');
const personas = loadPersonas(personasDir);
const serverPath = path.join(here, 'mcp', 'server.ts');
const uiCandidate = path.join(here, '..', 'ui', 'dist');
const uiDir = fs.existsSync(path.join(uiCandidate, 'index.html')) ? uiCandidate : null;
if (!uiDir) console.error('claude-team: no UI build found; run `npm run ui:build` in tools/claude-team to get the web UI');

const token = randomBytes(24).toString('hex');
const internalToken = randomBytes(24).toString('hex');
const emitter = new EventEmitter();
const emit = (e: TeamEvent): void => { emitter.emit('event', e); };
const log = new ChannelLog(paths.channelsDir);
const sessions = new SessionMap(paths.sessionsFile);
const agreements = new AgreementStore(paths.memoryDir);
const approvals = new ApprovalStore(paths.approvalsFile);
const tickets = new TicketStore(paths.ticketsFile);
const offers = new OfferStore(paths.offersFile);
const feedback = new FeedbackStore(paths.feedbackFile);
const interviews = new InterviewStore(paths.interviewsFile);
const scoutingDir = path.join(stateRoot, 'scouting');
const scouting = new ScoutingStore({
  sessions: path.join(scoutingDir, 'sessions.json'), cards: path.join(scoutingDir, 'cards.json'), skips: path.join(scoutingDir, 'skips.json'),
  fetches: path.join(scoutingDir, 'fetches.json'), reviews: path.join(scoutingDir, 'reviews.json'),
});
const trainingDir = path.join(stateRoot, 'training');
const training = new TrainingStore({ sessions: path.join(trainingDir, 'sessions.json'), cards: path.join(trainingDir, 'cards.json') });
const brainstormDir = path.join(stateRoot, 'brainstorm');
const brainstorm = new BrainstormStore({ sessions: path.join(brainstormDir, 'sessions.json'), cards: path.join(brainstormDir, 'cards.json') });
const snapshots = new SnapshotStore(path.join(scoutingDir, 'snapshots.json'));
// Fetched third-party sources never land inside the repo, where a persona's tools or a commit could pick them up.
const scoutCache = values['scout-cache'] ? path.resolve(values['scout-cache']) : path.join(os.homedir(), '.claude-team', repoId(repoRoot), 'scout-cache');
const fromRepo = path.relative(repoRoot, scoutCache);
if (fromRepo === '' || (!fromRepo.startsWith('..') && !path.isAbsolute(fromRepo))) {
  console.error('claude-team: --scout-cache must be outside the repo');
  process.exit(1);
}
const pluginsDir = values['plugins-dir'] ? path.resolve(values['plugins-dir']) : path.join(os.homedir(), '.claude', 'plugins');
const specsDir = path.join(repoRoot, 'Docs', 'Specs');
// `DM`, `FB`, `SC` and `IV` are reserved: ids such as `dm-001`, `fb-001`, `sc-001` or `iv-001` would collide with the direct,
// feedback, scouting and recruitment channels.
const ticketPrefix = values['ticket-prefix'] ?? inferPrefix(specsDir) ?? 'T';
if (!/^[A-Z][A-Z0-9]*$/.test(ticketPrefix) || ['DM', 'FB', 'SC', 'IV'].includes(ticketPrefix)) {
  console.error('claude-team: --ticket-prefix must start with an uppercase letter, contain only A-Z and 0-9, and not be DM, FB, SC or IV');
  process.exit(1);
}

const base = resolveBase(repoRoot, values.base);
const git = createTicketGit({
  repoRoot, root: path.join(stateRoot, 'worktrees'), base,
  pushRemote: values['push-remote'] ?? 'origin', prRepo: values['pr-repo'], gh: process.env.GH_BIN || 'gh',
});

// Filled in once the real port is known (port 0 is allowed).
let api = '';

const changes = new ChangeLog(paths.memoryDir);
// The flags are the defaults; a value the AI Engineer's tuning card applied overrides them, live.
const settings = new SettingsStore(path.join(stateRoot, 'settings.json'), { compactAt, ticketTurnCap, sweepHours, gapTurnsPerDay });
for (const note of overrideNotes(settings)) console.error(`claude-team: ${note}`);
const stats = new StatsStore(path.join(stateRoot, 'stats.json'));
const aieCards = new AieCardStore(path.join(stateRoot, 'aie-cards.json'));
const gaps = new GapStore(path.join(stateRoot, 'gaps.json'));
const gapCards = new GapCardStore(path.join(stateRoot, 'gap-cards.json'));
const router = new Router({
  personas, log, sessions, agreements, approvals, tickets, offers, feedback, interviews, changes, scouting, training, brainstorm, preferences: new PreferencesStore(path.join(stateRoot, 'preferences.json')), snapshots, runner: realRunner, scoutCache, scoutMaxKb, pluginsDir, personasDir, specsDir, ticketPrefix, settings, stats, aieCards, gaps, gapCards,
  runDir: paths.runDir,
  notesFile: paths.notesFile,
  repoRoot, git,
  mcpConfig: (persona, channel) => {
    fs.mkdirSync(paths.runDir, { recursive: true });
    const file = path.join(paths.runDir, `${persona}-${channel}.mcp.json`);
    const p = personas.find((x) => x.id === persona);
    if (!p) throw new Error(`unknown persona: ${persona}`);
    const tools = teamTools(p);
    fs.writeFileSync(file, JSON.stringify(mcpConfigFor({ api, token: internalToken, persona, channel, serverPath, tools })), { mode: 0o600 });
    return file;
  },
  run: runTurn,
  bin: process.env.CLAUDE_BIN || 'claude',
  contextWindow,
  turnTimeoutMs: Math.round(turnTimeoutMin * 60000),
  emit,
});
// Gap detection follows every event that may change a gap, and the end of HR's gap review.
emitter.on('event', (e: TeamEvent) => router.noteEvent(e));

const runs = new RunStore(values['runs-dir'] ? path.resolve(values['runs-dir']) : path.join(os.homedir(), '.northmill-harness', 'runs'));
const server = createServer({ token, internalToken, personas, log, agreements, approvals, router, tickets, runs, changes, personasDir, uiDir, emitter, settings, stats });
server.on('error', (e) => {
  console.error(`claude-team: could not start server: ${e.message}`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  const bound = (server.address() as { port: number }).port;
  api = `http://127.0.0.1:${bound}`;
  console.log(`claude-team: ${api}`);
  console.log(`claude-team: base ${base}`);
  // At startup: the first pass, once the API a review turn's MCP server calls is known.
  router.scheduleGapReview();
});

// Star snapshots for growth, every `sweepHours` (the --sweep-hours flag unless tuned); off at 0. A change restarts it.
const stopSweep = watchSettings(settings, {
  emit,
  log: (s) => console.error(`claude-team: ${s}`),
  startSweep: (everyHours) => startSweep({ run: realRunner, snapshots, topics: scoutTopics, everyHours, log: (s) => console.error(`claude-team: ${s}`) }),
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { stopSweep(); server.close(); server.closeAllConnections(); process.exit(0); });
}
