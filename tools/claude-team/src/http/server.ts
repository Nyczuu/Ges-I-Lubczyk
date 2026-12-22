import { createHash, timingSafeEqual } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { GitError } from '../git/ticket-git.ts';
import { applyPersonaEdit, personaView, UnsupportedLayout, validatePersonaEdit } from '../personas-edit.ts';
import { loadTeams } from '../teams.ts';
import { Conflict, Forbidden, type Router } from '../router.ts';
import { BadRequest } from '../team/ticket-router.ts';
import { AlreadyDecided, NotFound, type AgreementStore } from '../state/agreements.ts';
import { validateToolRequest, type ApprovalStore } from '../state/approvals.ts';
import type { ChannelLog } from '../state/channels.ts';
import type { ChangeLog } from '../state/changes.ts';
import type { RunStore } from '../state/runs.ts';
import type { SettingsStore } from '../state/settings.ts';
import type { StatsStore } from '../state/stats.ts';
import type { TicketStore } from '../state/tickets.ts';
import { isCapCard, isOpenQuestionToYou } from '../team/questions.ts';
import type { Message, Persona, TeamEvent, Ticket } from '../types.ts';

export interface ServerDeps {
  token: string;
  /** Accepted only on /internal/*; handed to persona MCP children. */
  internalToken: string;
  personas: Persona[];
  log: ChannelLog;
  agreements: AgreementStore;
  approvals: ApprovalStore;
  router: Router;
  tickets: TicketStore;
  runs: RunStore;
  changes: ChangeLog;
  /** Folder of the persona files; the file of a persona is `path.join(personasDir, persona.file)`. */
  personasDir: string;
  uiDir: string | null;
  /** Receives every TeamEvent as `emitter.emit('event', e)`. */
  emitter: EventEmitter;
  /** Live team settings; the same instance the Router reads. */
  settings: SettingsStore;
  /** Per-persona counters; the same instance the Router writes. */
  stats: StatsStore;
}

const NO_FRAMING = { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" };
const MAX_BODY = 64 * 1024;
const MAX_FIELD = 300;
const UUID = /^[0-9a-f-]{36}$/;
const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+$/;
const TICKET_ID = /^[a-z][a-z0-9]*-\d{3,}$/;
const MAX_TITLE = 120;
const MAX_FEEDBACK = 1000;
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json; charset=utf-8',
};

function digest(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

export function createServer(deps: ServerDeps): http.Server {
  const wss = new WebSocketServer({ noServer: true });
  const uiDigest = digest(deps.token);
  const internalDigest = digest(deps.internalToken);
  const matches = (given: string | undefined | null, want: Buffer): boolean =>
    typeof given === 'string' && timingSafeEqual(digest(given), want);
  const tokenOk = (given: string | undefined | null): boolean => matches(given, uiDigest);

  const server = http.createServer();

  const portOf = (): number => (server.address() as { port: number } | null)?.port ?? -1;

  // Origin (when sent) and Host (DNS-rebinding defence) must both be this server's own.
  const originOk = (req: http.IncomingMessage): boolean => {
    const port = portOf();
    const own = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
    const origin = req.headers.origin;
    if (origin !== undefined && !own.includes(origin)) return false;
    const host = req.headers.host;
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  };

  const personaById = (id: string): Persona | undefined => deps.personas.find((p) => p.id === id);
  /** A channel id is valid when it is `dm-<loaded persona>`, an existing ticket, a feedback, scouting or recruitment session; checked before any log access. */
  const channelExists = (channel: string): boolean => {
    if (channel.startsWith('dm-')) return personaById(channel.slice(3)) !== undefined;
    if (channel.startsWith('fb-')) return deps.router.feedbackSession(channel) !== undefined;
    if (channel.startsWith('sc-')) return deps.router.scoutingSession(channel) !== undefined;
    if (channel.startsWith('tr-')) return deps.router.trainingSession(channel) !== undefined;
    if (channel.startsWith('bs-')) return deps.router.brainstormSession(channel) !== undefined;
    if (channel.startsWith('iv-')) return deps.router.interviewSession(channel) !== undefined;
    return ticketOf(channel) !== undefined;
  };
  const ticketOf = (id: string): Ticket | undefined => (TICKET_ID.test(id) ? deps.tickets.get(id) : undefined);
  const object = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'body must be an object');
    return v as Record<string, unknown>;
  };

  const send = (res: http.ServerResponse, status: number, body: unknown): void => {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store' });
    res.end(data);
  };

  const readBody = (req: http.IncomingMessage): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (c: Buffer) => {
        if (tooBig) return;
        size += c.length;
        if (size > MAX_BODY) { tooBig = true; chunks.length = 0; return; }
        chunks.push(c);
      });
      req.on('error', reject);
      req.on('end', () => {
        if (tooBig) return reject(new HttpError(413, 'body too large'));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new HttpError(400, 'invalid JSON'));
        }
      });
    });

  const emit = (e: TeamEvent): void => { deps.emitter.emit('event', e); };

  const field = (v: unknown, name: string): string => {
    if (typeof v !== 'string' || v.trim() === '' || v.length > MAX_FIELD || /[\r\n]/.test(v)) {
      throw new HttpError(400, `${name} must be a non-empty single-line string of at most ${MAX_FIELD} characters`);
    }
    return v;
  };

  const serveStatic = (res: http.ServerResponse, pathname: string): void => {
    if (!deps.uiDir) return send(res, 404, { error: 'not found' });
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return send(res, 404, { error: 'not found' });
    }
    if (rel.includes('\0')) return send(res, 404, { error: 'not found' });
    if (rel === '/') rel = '/index.html';
    const root = path.resolve(deps.uiDir);
    const normalized = path.normalize(rel);
    if (normalized.split(/[\\/]/).includes('..')) return send(res, 404, { error: 'not found' });
    const file = path.resolve(root, '.' + path.sep + normalized);
    const inside = path.relative(root, file);
    if (inside === '' || inside.startsWith('..') || path.isAbsolute(inside)) return send(res, 404, { error: 'not found' });
    let data: Buffer;
    try {
      if (!fs.statSync(file).isFile()) return send(res, 404, { error: 'not found' });
      data = fs.readFileSync(file);
    } catch {
      return send(res, 404, { error: 'not found' });
    }
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    if (path.basename(file) === 'index.html' && inside === 'index.html') {
      data = Buffer.from(data.toString('utf8').split('__TEAM_TOKEN__').join(deps.token));
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...NO_FRAMING });
    } else {
      res.writeHead(200, { 'content-type': type, ...NO_FRAMING });
    }
    res.end(data);
  };

  const route = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://local');
    const { pathname } = url;
    const method = req.method ?? 'GET';
    const guarded = pathname.startsWith('/api/') || pathname.startsWith('/internal/');

    if (!guarded) {
      if (method !== 'GET' && method !== 'HEAD') return send(res, 404, { error: 'not found' });
      return serveStatic(res, pathname);
    }
    const header = req.headers['x-team-token'];
    const want = pathname.startsWith('/internal/') ? internalDigest : uiDigest;
    if (!matches(typeof header === 'string' ? header : undefined, want)) return send(res, 401, { error: 'unauthorized' });

    const seg = pathname.split('/').slice(1).map((s) => { try { return decodeURIComponent(s); } catch { return '\0'; } });

    if (seg[0] === 'internal') {
      if (method === 'POST' && seg.length === 2 && seg[1] === 'agreements') {
        const b = (await readBody(req)) as Record<string, unknown> | null;
        if (!b || typeof b !== 'object') throw new HttpError(400, 'body must be an object');
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        if (b.channel !== `dm-${persona.id}`) throw new HttpError(400, 'channel must be the persona\'s own channel');
        const rule = field(b.rule, 'rule');
        const why = field(b.why, 'why');
        const agreement = deps.agreements.propose({ persona: persona.id, rule, why, withWhom: 'you', channel: `dm-${persona.id}` });
        const message = deps.log.append({
          channel: agreement.channel, author: persona.id, kind: 'agreement', text: rule, agreementId: agreement.id,
        });
        emit({ type: 'message', message });
        emit({ type: 'agreement', agreement });
        return send(res, 201, agreement);
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'approvals') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const channel = typeof b.channel === 'string' ? b.channel : '';
        if (channel !== `dm-${persona.id}` && !ticketOf(channel)?.members.includes(persona.id)) {
          throw new HttpError(403, 'not a member');
        }
        const bad = validateToolRequest(b.tool, { holder: persona });
        if (bad) throw new HttpError(400, bad);
        const tool = b.tool as string;
        const why = field(b.why, 'why');
        const existing = deps.approvals.findPending(persona.id, channel, tool);
        if (existing) return send(res, 200, existing);
        const approval = deps.approvals.request({ persona: persona.id, channel, tool, why });
        const message = deps.log.append({
          channel, author: persona.id, kind: 'approval', text: approval.tool, why: approval.why, approvalId: approval.id,
        });
        emit({ type: 'message', message });
        emit({ type: 'approval', approval });
        return send(res, 201, approval);
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'direct-tasks') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        if (b.channel !== `dm-${persona.id}`) throw new HttpError(403, 'not the persona\'s own channel');
        const summary = field(b.summary, 'summary');
        return send(res, 200, { noted: deps.router.noteDirectTask(persona.id, summary) });
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'messages') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        if (typeof b.channel !== 'string' || (!ticketOf(b.channel) && !deps.router.feedbackSession(b.channel) && !deps.router.scoutingSession(b.channel) && !deps.router.trainingSession(b.channel) && !deps.router.brainstormSession(b.channel))) {
          throw new HttpError(400, 'unknown channel');
        }
        const r = deps.router.postTeam(persona.id, b.channel, b.message);
        if (!r.ok) return send(res, r.status, { error: r.error });
        return send(res, 201, { message: r.message, escalated: r.escalated });
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'files') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const ticket = typeof b.channel === 'string' ? ticketOf(b.channel) : undefined;
        if (!ticket) throw new HttpError(400, 'unknown channel');
        const r = deps.router.declareFiles(persona.id, ticket.id, b.files);
        if (!r.ok) return send(res, r.status, { error: r.error });
        // The key lets the MCP tool name this ticket in its hold message.
        return send(res, 200, { ...r, key: ticket.key });
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'proposals') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const r = deps.router.proposeChange(persona.id, typeof b.channel === 'string' ? b.channel : '', b.proposal);
        if (!r.ok) return send(res, r.status, { error: r.error });
        return send(res, 201, { proposal: r.proposal });
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'feedback-close') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const r = deps.router.closeFeedback(persona.id, typeof b.channel === 'string' ? b.channel : '', b.reason);
        if (!r.ok) return send(res, r.status, { error: r.error });
        return send(res, 200, { session: r.session });
      }
      if (method === 'POST' && seg.length === 3 && seg[1] === 'brainstorm') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const channel = typeof b.channel === 'string' ? b.channel : '';
        const r = deps.router;
        // Each tool checks the caller's role, membership and the session's phase itself.
        switch (seg[2]) {
          case 'propose': {
            const x = r.proposeBrainstorm(persona.id, channel, b.input);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'lineup': {
            const x = r.setLineup(persona.id, channel, b.input);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'ideas': {
            const x = r.submitIdeas(persona.id, channel, b.input);
            return x.ok ? send(res, 200, { session: x.session }) : send(res, x.status, { error: x.error });
          }
          case 'outcome': {
            const x = r.proposeOutcome(persona.id, channel, b.input);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'close': {
            const x = r.closeBrainstorm(persona.id, channel, b.reason);
            return x.ok ? send(res, 200, { session: x.session }) : send(res, x.status, { error: x.error });
          }
          default:
            return send(res, 404, { error: 'not found' });
        }
      }
      if (method === 'POST' && seg.length === 3 && seg[1] === 'training') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const channel = typeof b.channel === 'string' ? b.channel : '';
        const r = deps.router;
        // Each tool checks the caller's role and membership itself; the MCP offer list is not a permission.
        switch (seg[2]) {
          case 'start': {
            const x = r.startTrainingFrom(persona.id, channel, { persona: b.subject, request: b.request });
            return x.ok ? send(res, 201, x.session) : send(res, x.status, { error: x.error });
          }
          case 'card': {
            const x = r.proposeTraining(persona.id, channel, b.card);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'recruit': {
            const x = r.recommendRecruit(persona.id, channel, b.card);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'close': {
            const x = r.closeTraining(persona.id, channel, b.reason);
            return x.ok ? send(res, 200, { session: x.session }) : send(res, x.status, { error: x.error });
          }
          case 'fit': {
            const x = r.recordFit(persona.id, channel, { verdict: b.verdict, specialty: b.specialty, reason: b.reason });
            return x.ok ? send(res, 200, { session: x.session }) : send(res, x.status, { error: x.error });
          }
          case 'tool-review': {
            const x = r.reviewTool(persona.id, channel, { tool: b.tool, verdict: b.verdict, notes: b.notes });
            return x.ok ? send(res, 200, { session: x.session }) : send(res, x.status, { error: x.error });
          }
          default:
            return send(res, 404, { error: 'not found' });
        }
      }
      if (method === 'POST' && seg.length === 3 && seg[1] === 'scouting') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const channel = typeof b.channel === 'string' ? b.channel : '';
        const r = deps.router;
        // Each tool checks the caller's role and membership itself; the MCP offer list is not a permission.
        switch (seg[2]) {
          case 'start': {
            const x = r.startScoutingFrom(persona.id, channel, { persona: b.subject, gap: b.gap });
            return x.ok ? send(res, 201, x.session) : send(res, x.status, { error: x.error });
          }
          case 'card': {
            const x = r.proposeSkills(persona.id, channel, b.card);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'close': {
            const x = r.closeScouting(persona.id, channel, b.reason);
            return x.ok ? send(res, 200, { session: x.session }) : send(res, x.status, { error: x.error });
          }
          case 'github': {
            const x = await r.searchGithub(persona.id, channel, { topic: b.topic, query: b.query });
            return x.ok ? send(res, 200, { hits: x.hits }) : send(res, x.status, { error: x.error });
          }
          case 'github-marketplaces': {
            const x = await r.searchMarketplaceRepos(persona.id, channel, b.query);
            return x.ok ? send(res, 200, { repos: x.repos }) : send(res, x.status, { error: x.error });
          }
          case 'marketplaces': {
            const x = r.searchMarketplaces(persona.id, channel, b.query);
            return x.ok ? send(res, 200, { plugins: x.plugins }) : send(res, x.status, { error: x.error });
          }
          case 'fetch': {
            const x = await r.fetchSource(persona.id, channel, b.repo);
            if (!x.ok) return send(res, x.status, { error: x.error });
            const { ok: _ok, ...rest } = x;
            return send(res, 200, rest);
          }
          case 'review': {
            const x = r.recordReview(persona.id, channel, { repo: b.repo, sha: b.sha, verdict: b.verdict, notes: b.notes });
            return x.ok ? send(res, 201, { recorded: true }) : send(res, x.status, { error: x.error });
          }
        }
        return send(res, 404, { error: 'not found' });
      }
      if (method === 'POST' && seg.length === 3 && seg[1] === 'aie') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const channel = typeof b.channel === 'string' ? b.channel : '';
        const r = deps.router;
        // Each tool checks the caller's role and channel itself; the MCP offer list is not a permission.
        switch (seg[2]) {
          case 'stats': {
            const x = r.aieStats(persona.id, channel);
            return x.ok ? send(res, 200, { stats: x.stats, settings: x.settings, personas: x.personas }) : send(res, x.status, { error: x.error });
          }
          case 'agreements': {
            const x = r.aieAgreements(persona.id, channel, b.subject);
            return x.ok ? send(res, 200, { agreements: x.agreements }) : send(res, x.status, { error: x.error });
          }
          case 'memory': {
            const x = r.proposeMemory(persona.id, channel, b.card);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'tuning': {
            const x = r.proposeTuning(persona.id, channel, b.card);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
        }
        return send(res, 404, { error: 'not found' });
      }
      if (method === 'POST' && seg.length === 3 && seg[1] === 'gaps') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const channel = typeof b.channel === 'string' ? b.channel : '';
        // Each tool checks the caller's role and channel itself; the MCP offer list is not a permission.
        switch (seg[2]) {
          case 'propose': {
            const x = deps.router.proposeGap(persona.id, channel, b.card);
            return x.ok ? send(res, 201, { card: x.card }) : send(res, x.status, { error: x.error });
          }
          case 'close': {
            const x = deps.router.closeGap(persona.id, channel, { gap: b.gap, reason: b.reason });
            return x.ok ? send(res, 200, { ok: true }) : send(res, x.status, { error: x.error });
          }
        }
        return send(res, 404, { error: 'not found' });
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'forward') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        // The router checks the caller's role and channel; the MCP offer list is not a permission.
        const x = deps.router.forwardMessage(persona.id, typeof b.channel === 'string' ? b.channel : '', { persona: b.to, text: b.text });
        return x.ok ? send(res, 200, { persona: x.persona }) : send(res, x.status, { error: x.error });
      }
      if (method === 'POST' && seg.length === 2 && (seg[1] === 'directory' || seg[1] === 'profile')) {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        // Each read checks the caller's role itself; the MCP offer list is not a permission.
        if (seg[1] === 'directory') {
          const x = deps.router.directory(persona.id);
          return x.ok ? send(res, 200, x.directory) : send(res, x.status, { error: x.error });
        }
        const x = deps.router.profile(persona.id, b.subject);
        return x.ok ? send(res, 200, x.profile) : send(res, x.status, { error: x.error });
      }
      if (method === 'GET' && seg.length === 2 && seg[1] === 'skills') {
        const persona = personaById(url.searchParams.get('persona') ?? '');
        if (!persona) throw new HttpError(400, 'unknown persona');
        // HR for hiring; the AI Engineer for the overlap check in skill scouting.
        if (persona.role !== 'HR' && persona.role !== 'AI Engineer') throw new HttpError(403, 'only HR and the AI Engineer can search skills');
        return send(res, 200, deps.router.skills(url.searchParams.get('q') ?? ''));
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'offers') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const r = deps.router.makeCandidates(persona.id, typeof b.channel === 'string' ? b.channel : '', { candidates: b.candidates, ...(b.brief !== undefined ? { brief: b.brief } : {}) });
        if (!r.ok) return send(res, r.status, { error: r.error });
        return send(res, 201, { group: r.group });
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'pr') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const ticket = typeof b.channel === 'string' ? ticketOf(b.channel) : undefined;
        if (!ticket) throw new HttpError(400, 'unknown channel');
        const r = await deps.router.openDraftPr(persona.id, ticket.id, b.body);
        if (!r.ok) return send(res, r.status, { error: r.error });
        return send(res, 200, { url: r.url });
      }
      if (method === 'GET' && seg.length === 3 && seg[1] === 'channels') {
        const persona = personaById(url.searchParams.get('persona') ?? '');
        if (!persona) throw new HttpError(400, 'unknown persona');
        const rawLimit = url.searchParams.get('limit');
        const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new HttpError(400, `limit must be an integer from 1 to ${MAX_LIMIT}`);
        const channel = seg[2]!;
        if (!channelExists(channel)) return send(res, 404, { error: 'unknown channel' });
        if (!deps.router.canRead(persona.id, channel)) return send(res, 403, { error: 'not a member' });
        return send(res, 200, deps.log.list(channel).filter((m) => m.kind !== 'activity').slice(-limit));
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'tickets') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const title = field(b.title, 'title');
        if (title.length > MAX_TITLE) throw new HttpError(400, `title must be at most ${MAX_TITLE} characters`);
        return send(res, 201, deps.router.openTicket(persona.id, title));
      }
      if (method === 'POST' && seg.length === 2 && seg[1] === 'ticket-title') {
        const b = object(await readBody(req));
        const persona = typeof b.persona === 'string' ? personaById(b.persona) : undefined;
        if (!persona) throw new HttpError(400, 'unknown persona');
        const ticket = typeof b.channel === 'string' ? ticketOf(b.channel) : undefined;
        if (!ticket) throw new HttpError(400, 'rename a ticket from its own channel');
        const title = field(b.title, 'title');
        if (title.length > MAX_TITLE) throw new HttpError(400, `title must be at most ${MAX_TITLE} characters`);
        return send(res, 200, deps.router.retitleTicket(persona.id, ticket.id, title));
      }
      return send(res, 404, { error: 'not found' });
    }

    // /api/...
    if (method === 'GET' && seg.length === 2 && seg[1] === 'personas') {
      return send(res, 200, deps.personas.map(personaView));
    }
    if (method === 'PATCH' && seg.length === 3 && seg[1] === 'personas') {
      const persona = personaById(seg[2]!);
      if (!persona) return send(res, 404, { error: 'unknown persona' });
      const v = validatePersonaEdit(persona, await readBody(req), loadTeams(deps.personasDir).teams);
      if (!v.ok) throw new HttpError(400, v.error);
      let changes;
      try {
        changes = applyPersonaEdit(path.join(deps.personasDir, persona.file), persona, v.edit);
      } catch (e) {
        if (e instanceof UnsupportedLayout) throw new HttpError(422, e.message);
        throw e;
      }
      const view = personaView(persona);
      if (changes.length > 0) {
        deps.changes.append(changes);
        // Same shape the UI gets from GET /api/personas (no file name, plus channel).
        emit({ type: 'persona', persona: view as unknown as Persona });
      }
      return send(res, 200, view);
    }
    if (method === 'GET' && seg.length === 4 && seg[1] === 'personas' && seg[3] === 'stats') {
      if (!personaById(seg[2]!)) return send(res, 404, { error: 'unknown persona' });
      return send(res, 200, deps.stats.get(seg[2]!));
    }
    // One entry per loaded persona; blank when it has no record yet.
    if (method === 'GET' && seg.length === 2 && seg[1] === 'stats') return send(res, 200, deps.personas.map((p) => deps.stats.get(p.id)));
    if (method === 'GET' && seg.length === 2 && seg[1] === 'health') {
      const w = url.searchParams.get('window') ?? '7d';
      if (w !== '7d' && w !== '30d' && w !== 'all') throw new HttpError(400, 'window must be 7d, 30d or all');
      return send(res, 200, deps.router.health(w));
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'preferences') return send(res, 200, deps.router.preferences());
    if (method === 'PATCH' && seg.length === 2 && seg[1] === 'preferences') return send(res, 200, deps.router.setPreferences(object(await readBody(req))));
    if (method === 'GET' && seg.length === 2 && seg[1] === 'settings') {
      return send(res, 200, { ...deps.settings.get(), defaults: deps.settings.defaults() });
    }
    // The team-wide change log (AI Engineer tuning), newest first.
    if (method === 'GET' && seg.length === 3 && seg[1] === 'settings' && seg[2] === 'changes') return send(res, 200, deps.changes.list('team'));
    if (method === 'GET' && seg.length === 4 && seg[1] === 'personas' && seg[3] === 'changes') {
      if (!personaById(seg[2]!)) return send(res, 404, { error: 'unknown persona' });
      return send(res, 200, deps.changes.list(seg[2]!));
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'tickets') return send(res, 200, deps.tickets.list());
    if (method === 'GET' && seg.length === 2 && seg[1] === 'feedback') return send(res, 200, deps.router.feedbackSessions());
    if (method === 'GET' && seg.length === 3 && seg[1] === 'feedback' && seg[2] === 'proposals') {
      if (url.searchParams.get('status') !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.router.pendingProposals());
    }
    if (method === 'POST' && seg.length === 2 && seg[1] === 'feedback') {
      const b = object(await readBody(req));
      if (typeof b.persona !== 'string' || !personaById(b.persona)) return send(res, 404, { error: 'unknown persona' });
      if (typeof b.text !== 'string' || b.text.trim() === '' || b.text.length > MAX_FEEDBACK) {
        throw new HttpError(400, `text must be 1 to ${MAX_FEEDBACK} characters`);
      }
      return send(res, 201, deps.router.startFeedback(b.persona, b.text));
    }
    if (method === 'POST' && seg.length === 4 && seg[1] === 'feedback' && seg[2] === 'proposals') {
      const action = object(await readBody(req)).action;
      if (action !== 'apply' && action !== 'drop') throw new HttpError(400, 'action must be apply or drop');
      try {
        return send(res, 200, action === 'apply' ? deps.router.applyProposal(seg[3]!) : deps.router.dropProposal(seg[3]!));
      } catch (e) {
        if (e instanceof UnsupportedLayout) throw new HttpError(422, e.message);
        throw e;
      }
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'scouting') return send(res, 200, deps.router.scoutingSessions());
    if (method === 'POST' && seg.length === 2 && seg[1] === 'scouting') {
      const b = object(await readBody(req));
      if (!Array.isArray(b.personas) || b.personas.some((p) => typeof p !== 'string')) throw new HttpError(400, 'personas must be a list of persona ids');
      if (b.personas.some((p) => !personaById(p as string))) return send(res, 404, { error: 'unknown persona' });
      if (typeof b.request !== 'string') throw new HttpError(400, 'request must be a string');
      if (b.includeSkipped !== undefined && typeof b.includeSkipped !== 'boolean') throw new HttpError(400, 'includeSkipped must be a boolean');
      return send(res, 201, deps.router.startScouting({
        personas: b.personas as string[], request: b.request, origin: 'developer', ...(b.includeSkipped === true ? { includeSkipped: true } : {}),
      }));
    }
    if (method === 'GET' && seg.length === 3 && seg[1] === 'scouting' && seg[2] === 'cards') {
      // No status: every card, decided and superseded ones included, so a reload can still show them.
      const status = url.searchParams.get('status');
      if (status === null) return send(res, 200, deps.router.scoutingCards());
      if (status !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.router.pendingCards());
    }
    if (method === 'POST' && seg.length === 6 && seg[1] === 'scouting' && seg[2] === 'cards' && seg[4] === 'items') {
      const action = object(await readBody(req)).action;
      if (action !== 'add' && action !== 'skip') throw new HttpError(400, 'action must be add or skip');
      try {
        return send(res, 200, deps.router.decideItem(seg[3]!, seg[5]!, action));
      } catch (e) {
        if (e instanceof UnsupportedLayout) throw new HttpError(422, e.message);
        throw e;
      }
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'brainstorms') return send(res, 200, deps.router.brainstormSessions());
    if (method === 'POST' && seg.length === 2 && seg[1] === 'brainstorms') {
      const b = object(await readBody(req));
      if (typeof b.topic !== 'string') throw new HttpError(400, 'topic must be a string');
      if (b.context !== undefined && typeof b.context !== 'string') throw new HttpError(400, 'context must be a string');
      let question: { ticket: string; message: string } | undefined;
      if (b.question !== undefined) {
        const q = object(b.question);
        if (typeof q.ticket !== 'string' || typeof q.message !== 'string') throw new HttpError(400, 'question must be { ticket, message }');
        question = { ticket: q.ticket, message: q.message };
      }
      return send(res, 201, deps.router.startBrainstorm({ topic: b.topic, ...(b.context !== undefined ? { context: b.context as string } : {}), ...(question ? { question } : {}) }));
    }
    if (method === 'GET' && seg.length === 3 && seg[1] === 'brainstorms' && seg[2] === 'cards') {
      // No status: every card, decided and superseded ones included, so a reload can still show them.
      const status = url.searchParams.get('status');
      if (status === null) return send(res, 200, deps.router.brainstormCards());
      if (status !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.router.pendingBrainstormCards());
    }
    if (method === 'POST' && seg.length === 4 && seg[1] === 'brainstorms' && seg[2] === 'cards') {
      const b = object(await readBody(req));
      const action = b.action;
      if (action !== 'start' && action !== 'decline' && action !== 'confirm' && action !== 'accept' && action !== 'drop') {
        throw new HttpError(400, 'action must be start, decline, confirm, accept or drop');
      }
      if (b.members !== undefined && (!Array.isArray(b.members) || b.members.some((m) => typeof m !== 'string'))) throw new HttpError(400, 'members must be a list of persona ids');
      if (b.option !== undefined && !Number.isInteger(b.option)) throw new HttpError(400, 'option must be an option index');
      return send(res, 200, deps.router.decideBrainstorm(seg[3]!, action, {
        ...(b.members !== undefined ? { members: b.members as string[] } : {}), ...(b.option !== undefined ? { option: b.option as number } : {}),
      }));
    }
    if (method === 'POST' && seg.length === 4 && seg[1] === 'brainstorms' && seg[3] === 'close') {
      return send(res, 200, deps.router.closeBrainstormByDeveloper(seg[2]!));
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'training') return send(res, 200, deps.router.trainingSessions());
    if (method === 'POST' && seg.length === 2 && seg[1] === 'training') {
      const b = object(await readBody(req));
      if (typeof b.persona !== 'string') throw new HttpError(400, 'persona must be a persona id');
      if (!personaById(b.persona)) return send(res, 404, { error: 'unknown persona' });
      if (typeof b.request !== 'string') throw new HttpError(400, 'request must be a string');
      return send(res, 201, deps.router.startTraining({ persona: b.persona, request: b.request }));
    }
    if (method === 'GET' && seg.length === 3 && seg[1] === 'training' && seg[2] === 'cards') {
      // No status: every card, decided and superseded ones included, so a reload can still show them.
      const status = url.searchParams.get('status');
      if (status === null) return send(res, 200, deps.router.trainingCards());
      if (status !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.router.pendingTrainingCards());
    }
    if (method === 'POST' && seg.length === 4 && seg[1] === 'training' && seg[2] === 'cards') {
      const action = object(await readBody(req)).action;
      if (action !== 'apply' && action !== 'drop' && action !== 'recruit' && action !== 'dismiss') throw new HttpError(400, 'action must be apply, drop, recruit or dismiss');
      try {
        return send(res, 200, deps.router.decideTraining(seg[3]!, action));
      } catch (e) {
        if (e instanceof UnsupportedLayout) throw new HttpError(422, e.message);
        throw e;
      }
    }
    if (method === 'GET' && seg.length === 3 && seg[1] === 'aie' && seg[2] === 'cards') {
      // No status: every card, decided and superseded ones included, so a reload can still show them.
      const status = url.searchParams.get('status');
      if (status === null) return send(res, 200, deps.router.aieCards());
      if (status !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.router.pendingAieCards());
    }
    if (method === 'POST' && seg.length === 6 && seg[1] === 'aie' && seg[2] === 'cards' && seg[4] === 'items') {
      const action = object(await readBody(req)).action;
      if (action !== 'apply' && action !== 'skip') throw new HttpError(400, 'action must be apply or skip');
      try {
        return send(res, 200, deps.router.decideAieItem(seg[3]!, seg[5]!, action));
      } catch (e) {
        if (e instanceof UnsupportedLayout) throw new HttpError(422, e.message);
        throw e;
      }
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'org') return send(res, 200, deps.router.org());
    if (method === 'GET' && seg.length === 2 && seg[1] === 'gaps') {
      const status = url.searchParams.get('status');
      if (status === null) return send(res, 200, deps.router.gaps());
      if (status !== 'open' && status !== 'proposed' && status !== 'dismissed' && status !== 'resolved' && status !== 'all') {
        throw new HttpError(400, 'status must be open, proposed, dismissed, resolved or all');
      }
      return send(res, 200, deps.router.gaps(status));
    }
    if (method === 'GET' && seg.length === 3 && seg[1] === 'gaps' && seg[2] === 'cards') return send(res, 200, deps.router.gapCards());
    if (method === 'POST' && seg.length === 4 && seg[1] === 'gaps' && seg[2] === 'cards') {
      const action = object(await readBody(req)).action;
      if (action !== 'recruit' && action !== 'apply' && action !== 'dismiss') throw new HttpError(400, 'action must be recruit, apply or dismiss');
      try {
        return send(res, 200, deps.router.decideGapCard(seg[3]!, action));
      } catch (e) {
        if (e instanceof UnsupportedLayout) throw new HttpError(422, e.message);
        throw e;
      }
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'knowledge-files') return send(res, 200, deps.router.knowledgeFiles());
    if (method === 'POST' && seg.length === 6 && seg[1] === 'personas' && seg[3] === 'agreements' && seg[5] === 'promote') {
      if (!personaById(seg[2]!)) return send(res, 404, { error: 'unknown persona' });
      const file = object(await readBody(req)).file;
      if (typeof file !== 'string' || file === '') throw new HttpError(400, 'file must be a knowledge-base file path');
      return send(res, 200, deps.router.promoteAgreement(seg[4]!, seg[2]!, file));
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'runs') {
      const key = url.searchParams.get('ticket') ?? '';
      if (!TICKET_KEY.test(key)) throw new HttpError(400, 'ticket must be a ticket key such as GIL-12');
      return send(res, 200, deps.runs.list(key));
    }
    if (method === 'GET' && seg.length === 3 && seg[1] === 'runs') {
      const run = deps.runs.get(seg[2]!);
      return run ? send(res, 200, run) : send(res, 404, { error: 'unknown run' });
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'questions') {
      if (url.searchParams.get('status') !== 'open') throw new HttpError(400, 'only status=open is supported');
      const open: Message[] = [];
      for (const t of deps.tickets.list()) {
        const log = deps.log.list(t.id);
        open.push(...log.filter((m) => isOpenQuestionToYou(m, log)));
      }
      for (const s of [...deps.router.feedbackSessions(), ...deps.router.scoutingSessions(), ...deps.router.trainingSessions()]) {
        if (s.status !== 'open' && s.status !== 'proposed') continue;
        const log = deps.log.list(s.id);
        open.push(...log.filter((m) => isOpenQuestionToYou(m, log)));
      }
      for (const s of deps.router.brainstormSessions()) {
        if (s.phase === 'closed') continue;
        const log = deps.log.list(s.id);
        open.push(...log.filter((m) => isOpenQuestionToYou(m, log)));
      }
      return send(res, 200, open);
    }
    if (method === 'POST' && seg.length === 4 && seg[1] === 'tickets' && seg[3] === 'cap') {
      if (!ticketOf(seg[2]!)) return send(res, 404, { error: 'unknown ticket' });
      const action = object(await readBody(req)).action;
      if (action !== 'continue' && action !== 'stop') throw new HttpError(400, 'action must be continue or stop');
      return send(res, 200, action === 'continue' ? deps.router.continueTicket(seg[2]!) : deps.router.stopTicket(seg[2]!));
    }
    if (method === 'POST' && seg.length === 4 && seg[1] === 'tickets' && seg[3] === 'gate') {
      if (!ticketOf(seg[2]!)) return send(res, 404, { error: 'unknown ticket' });
      if (object(await readBody(req)).action !== 'approve') throw new HttpError(400, 'action must be approve');
      return send(res, 200, deps.router.approveGate(seg[2]!));
    }
    if (method === 'POST' && seg.length === 4 && seg[1] === 'tickets' && seg[3] === 'overlap') {
      if (!ticketOf(seg[2]!)) return send(res, 404, { error: 'unknown ticket' });
      const action = object(await readBody(req)).action;
      if (action !== 'parallel' && action !== 'hold') throw new HttpError(400, 'action must be parallel or hold');
      return send(res, 200, deps.router.resolveOverlap(seg[2]!, action));
    }
    if (seg.length === 4 && seg[1] === 'channels' && seg[3] === 'messages') {
      const channel = seg[2]!;
      if (!channelExists(channel)) return send(res, 404, { error: 'unknown channel' });
      if (method === 'GET') return send(res, 200, deps.log.list(channel));
      if (method === 'POST') {
        const b = object(await readBody(req));
        if (typeof b.text !== 'string' || b.text.trim() === '') throw new HttpError(400, 'text must be a non-empty string');
        let replyTo: string | undefined;
        if (b.replyTo !== undefined) {
          if (typeof b.replyTo !== 'string' || !UUID.test(b.replyTo)) throw new HttpError(400, 'replyTo must be a message id');
          const ref = deps.log.list(channel).find((m) => m.id === b.replyTo);
          if (!ref) throw new HttpError(400, 'replyTo must be a message in this channel');
          if (isCapCard(ref)) {
            throw new HttpError(400, 'use continue or stop for the turn cap');
          }
          if (ref.card === 'overlap' && isOpenQuestionToYou(ref, deps.log.list(channel))) {
            throw new HttpError(400, 'use parallel or hold for the overlap question');
          }
          replyTo = b.replyTo;
        }
        if (channel.startsWith('iv-')) {
          if (typeof b.candidate !== 'string' || b.candidate === '') throw new HttpError(400, 'candidate must be a draft id');
          return send(res, 202, deps.router.send(channel, b.text, replyTo, b.candidate));
        }
        return send(res, 202, deps.router.send(channel, b.text, replyTo));
      }
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'offers') {
      if (url.searchParams.get('status') !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.router.pendingOffers());
    }
    if (method === 'POST' && seg.length === 3 && seg[1] === 'offers') {
      if (!UUID.test(seg[2]!)) return send(res, 404, { error: 'unknown offer' });
      const b = object(await readBody(req));
      if (b.action === 'hire') throw new HttpError(400, 'hire from the interview');
      if (b.action !== 'interview' && b.action !== 'discard') throw new HttpError(400, 'action must be interview or discard');
      if (b.action === 'discard') return send(res, 200, deps.router.discardGroup(seg[2]!));
      return send(res, 200, deps.router.startInterview(seg[2]!));
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'interviews') return send(res, 200, deps.router.interviews());
    if (method === 'POST' && seg.length === 3 && seg[1] === 'interviews') {
      if (!/^iv-\d{3,}$/.test(seg[2]!) || !deps.router.interviewSession(seg[2]!)) return send(res, 404, { error: 'unknown interview' });
      const b = object(await readBody(req));
      if (b.action !== 'hire' && b.action !== 'reject') throw new HttpError(400, 'action must be hire or reject');
      if (typeof b.candidate !== 'string' || b.candidate === '') throw new HttpError(400, 'candidate must be a draft id');
      if (b.action === 'reject') return send(res, 200, deps.router.rejectCandidate(seg[2]!, b.candidate, b.reason));
      const { file: _file, ...rest } = deps.router.hireFromInterview(seg[2]!, b.candidate);
      return send(res, 200, { ...rest, channel: `dm-${rest.id}` });
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'agreements') {
      if (url.searchParams.get('status') !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.agreements.pending());
    }
    if (method === 'GET' && seg.length === 2 && seg[1] === 'approvals') {
      if (url.searchParams.get('status') !== 'pending') throw new HttpError(400, 'only status=pending is supported');
      return send(res, 200, deps.approvals.pending());
    }
    if (method === 'POST' && seg.length === 3 && seg[1] === 'approvals') {
      if (!UUID.test(seg[2]!)) return send(res, 404, { error: 'unknown approval' });
      const decision = object(await readBody(req)).decision;
      if (decision !== 'approved' && decision !== 'denied') throw new HttpError(400, 'decision must be approved or denied');
      try {
        const approval = deps.approvals.decide(seg[2]!, decision);
        emit({ type: 'approval', approval });
        deps.router.noteApproval(approval);
        return send(res, 200, approval);
      } catch (e) {
        if (e instanceof NotFound) throw new HttpError(404, 'unknown approval');
        if (e instanceof AlreadyDecided) throw new HttpError(409, 'approval already decided');
        throw e;
      }
    }
    if (method === 'GET' && seg.length === 4 && seg[1] === 'personas' && seg[3] === 'agreements') {
      if (!personaById(seg[2])) return send(res, 404, { error: 'unknown persona' });
      const status = url.searchParams.get('status');
      if (status === null) return send(res, 200, deps.agreements.accepted(seg[2]));
      if (status !== 'all') throw new HttpError(400, 'status must be all, or omitted for accepted agreements');
      return send(res, 200, deps.agreements.all(seg[2]));
    }
    if (method === 'POST' && seg.length === 3 && seg[1] === 'agreements') {
      if (!UUID.test(seg[2])) return send(res, 404, { error: 'unknown agreement' });
      const b = (await readBody(req)) as Record<string, unknown> | null;
      const decision = b && typeof b === 'object' ? b.decision : undefined;
      if (decision !== 'accepted' && decision !== 'rejected') throw new HttpError(400, 'decision must be accepted or rejected');
      try {
        const agreement = deps.agreements.decide(seg[2], decision);
        emit({ type: 'agreement', agreement });
        deps.router.noteAgreement(agreement);
        return send(res, 200, agreement);
      } catch (e) {
        if (e instanceof NotFound) throw new HttpError(404, 'unknown agreement');
        if (e instanceof AlreadyDecided) throw new HttpError(409, 'agreement already decided');
        throw e;
      }
    }
    return send(res, 404, { error: 'not found' });
  };

  server.on('request', (req, res) => {
    if (!originOk(req)) return send(res, 403, { error: 'forbidden origin' });
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof Forbidden) return send(res, 403, { error: e.message });
      if (e instanceof Conflict || e instanceof GitError) return send(res, 409, { error: e.message });
      if (e instanceof NotFound) return send(res, 404, { error: e.message });
      if (e instanceof BadRequest) return send(res, 400, { error: e.message });
      if (e instanceof HttpError) {
        if (e.status === 413) res.setHeader('connection', 'close');
        return send(res, e.status, { error: e.message });
      }
      console.error('claude-team: unexpected error', e);
      send(res, 500, { error: 'internal error' });
    });
  });

  const reject = (socket: Duplex, status: number, text: string): void => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (!originOk(req)) return reject(socket, 403, 'Forbidden');
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname !== '/ws') return reject(socket, 404, 'Not Found');
    if (!tokenOk(url.searchParams.get('token'))) return reject(socket, 401, 'Unauthorized');
    wss.handleUpgrade(req, socket, head, (ws) => {
      const onEvent = (e: TeamEvent): void => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(e));
      };
      deps.emitter.on('event', onEvent);
      ws.on('close', () => deps.emitter.off('event', onEvent));
      ws.on('error', () => {});
    });
  });

  server.on('close', () => { for (const c of wss.clients) c.terminate(); wss.close(); });
  server.on('clientError', (_e, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); });

  return server;
}
