import fs from 'node:fs';
import path from 'node:path';
import { buildArgs } from './claude/args.ts';
import type { runTurn } from './claude/runner.ts';
import { buildSystemPrompt, compactInstruction } from './prompt.ts';
import type { AgreementStore } from './state/agreements.ts';
import type { ChannelLog } from './state/channels.ts';
import { NoteStore } from './state/notes.ts';
import type { SessionMap } from './state/sessions.ts';
import type { Agreement, Message, Persona, TeamEvent } from './types.ts';

export interface RouterDeps {
  personas: Persona[];
  log: ChannelLog;
  sessions: SessionMap;
  agreements: AgreementStore;
  runDir: string;
  notesFile: string;
  repoRoot: string;
  mcpConfig: (persona: string, channel: string) => string;
  run: typeof runTurn;
  bin: string;
  contextWindow: number;
  compactAt: number;
  turnTimeoutMs: number;
  emit: (e: TeamEvent) => void;
}

export class Router {
  private deps: RouterDeps;
  private chains = new Map<string, Promise<void>>();
  private notes: NoteStore;

  constructor(deps: RouterDeps) {
    this.deps = deps;
    this.notes = new NoteStore(deps.notesFile);
  }

  /** Records the developer's message and enqueues a turn. Throws on an unknown channel. */
  send(channel: string, text: string): Message {
    const persona = this.resolve(channel);
    const message = this.post({ channel, author: 'you', kind: 'text', text });
    const key = `${persona.id}::${channel}`;
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(() => this.turn(persona, channel, text)).catch((e) => {
      try {
        this.post({ channel, author: 'system', kind: 'system', text: `${persona.name} could not finish: ${errText(e)}` });
        this.deps.emit({ type: 'status', persona: persona.id, channel, status: 'idle' });
      } catch { /* never let logging break the chain */ }
    });
    this.chains.set(key, next);
    return message;
  }

  /** Queues a one-line note about a decided agreement, prefixed to that persona's next direct-channel turn (persisted in the state dir). */
  noteAgreement(a: Agreement): void {
    const line = a.status === 'accepted'
      ? `[team note] The developer accepted this agreement; it is now in force: ${a.rule} (because ${a.why}).`
      : `[team note] The developer rejected the proposed agreement: ${a.rule}.`;
    const key = `${a.persona}::dm-${a.persona}`;
    this.notes.add(key, line);
  }

  /** Resolves when every queue is empty. */
  async idle(): Promise<void> {
    for (;;) {
      const pending = [...this.chains.values()];
      await Promise.all(pending);
      if ([...this.chains.values()].every((c, i) => c === pending[i]) && this.chains.size === pending.length) return;
    }
  }

  private resolve(channel: string): Persona {
    const id = channel.startsWith('dm-') ? channel.slice(3) : '';
    const persona = this.deps.personas.find((p) => p.id === id);
    if (!persona) throw new Error(`unknown channel: ${channel}`);
    return persona;
  }

  private post(m: Omit<Message, 'id' | 'at'>): Message {
    const message = this.deps.log.append(m);
    this.deps.emit({ type: 'message', message });
    return message;
  }

  private async turn(persona: Persona, channel: string, input: string): Promise<void> {
    const d = this.deps;
    d.emit({ type: 'status', persona: persona.id, channel, status: 'working' });
    const promptFile = path.join(d.runDir, `${persona.id}-${channel}.prompt.md`);
    fs.mkdirSync(d.runDir, { recursive: true });
    fs.writeFileSync(promptFile, buildSystemPrompt(persona, d.agreements.accepted(persona.id)));

    const exec = (text: string) => {
      const s = d.sessions.get(persona.id, channel);
      return d.run({
        bin: d.bin,
        args: buildArgs({
          persona, sessionId: s.sessionId, started: s.started, promptFile,
          mcpConfigFile: d.mcpConfig(persona.id, channel),
        }),
        cwd: d.repoRoot,
        input: text,
        maxTurns: persona.traits.turnsPerTask,
        timeoutMs: d.turnTimeoutMs,
        onEvent: (e) => {
          if (e.kind === 'init') d.sessions.markStarted(persona.id, channel);
          if (e.kind === 'activity') d.emit({ type: 'activity', persona: persona.id, channel, text: e.text });
        },
      });
    };

    const author = (kind: Message['kind'], text: string, who = persona.id) =>
      this.post({ channel, author: who, kind, text });

    const key = `${persona.id}::${channel}`;
    const taken = this.notes.take(key);
    const requeue = () => this.notes.restore(key, taken);

    try {
      const r = await exec(taken.length > 0 ? `${taken.join('\n')}\n\n${input}` : input);
      if (!r.ok && !r.sessionCreated) requeue();
      if (r.ok) {
        d.sessions.markStarted(persona.id, channel);
        author('text', r.text);
      } else {
        if (r.sessionCreated) d.sessions.markStarted(persona.id, channel);
        author('system', `${persona.name} could not finish: ${r.text || 'no output'}`, 'system');
      }

      const ratio = r.contextTokens / d.contextWindow;
      if (ratio >= d.compactAt) {
        try {
          const c = await exec(compactInstruction(persona));
          if (c.ok) author('status', `Compacted ${persona.name}'s context at ${Math.round(ratio * 100)}%.`, 'system');
          else author('system', `${persona.name} could not compact: ${c.text || 'no output'}`, 'system');
        } catch (e) {
          author('system', `${persona.name} could not compact: ${errText(e)}`, 'system');
        }
      }
    } catch (e) {
      requeue();
      author('system', `${persona.name} could not finish: ${errText(e)}`, 'system');
    } finally {
      d.emit({ type: 'status', persona: persona.id, channel, status: 'idle' });
    }
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
