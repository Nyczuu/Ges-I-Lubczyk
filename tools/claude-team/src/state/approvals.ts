import { randomUUID } from 'node:crypto';
import type { Approval } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';

/** A built-in tool pattern such as `Read` or `Bash(npm test:*)`. An `mcp__` name never matches. */
const TOOL = /^[A-Z][A-Za-z]*(\([^\r\n()]{1,200}\))?$/;
const MAX_TOOL = 220;
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const REFUSED_COMMANDS = new Set(['gh', 'curl', 'wget', 'sh', 'bash', 'zsh', 'env', 'command', 'exec', 'xargs', 'nohup', 'pwsh', 'powershell', 'cmd']);

/** The error text for a tool request the developer must never be asked to grant, or null when it may be asked. */
export function validateToolRequest(tool: unknown): string | null {
  if (typeof tool !== 'string' || tool.length > MAX_TOOL || !PRINTABLE_ASCII.test(tool) || !TOOL.test(tool)) {
    return 'tool must be a built-in tool name, optionally with a (pattern)';
  }
  const name = tool.replace(/\(.*$/s, '');
  if (name === 'WebFetch' || name === 'WebSearch') return 'network tools cannot be granted';
  if (name === 'Bash') {
    if (!tool.includes('(')) return 'Bash needs a command pattern, e.g. Bash(npm test:*)';
    const inner = tool.slice(tool.indexOf('(') + 1, -1).trim();
    const command = (inner.endsWith(':*') ? inner.slice(0, -2) : inner).trim();
    if (command === '' || command.includes('*')) return 'wildcards are only allowed as a trailing :*';
    if (/["'\\]/.test(command)) return 'this command cannot be granted';
    const tokens = command.split(/\s+/);
    while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0]!)) tokens.shift();
    const first = (tokens[0] ?? '').split('/').pop()!.toLowerCase().replace(/\.exe$/, '');
    if (first === '' || REFUSED_COMMANDS.has(first)) return 'this command cannot be granted';
    if (first === 'git' && (tokens[1] === undefined || tokens[1].startsWith('-') || tokens.some((t) => t.toLowerCase() === 'push'))) {
      return 'this git command cannot be granted';
    }
  }
  return null;
}

/** Tool requests personas raise with `request_approval`; an approval is scoped to one persona in one channel. */
export class ApprovalStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  private read(): Approval[] {
    return readJson<Approval[]>(this.file, []);
  }

  request(o: { persona: string; channel: string; tool: string; why: string }): Approval {
    const approval: Approval = { ...o, id: randomUUID(), at: new Date().toISOString(), status: 'pending' };
    writeJsonAtomic(this.file, [...this.read(), approval]);
    return approval;
  }

  decide(id: string, status: 'approved' | 'denied'): Approval {
    const all = this.read();
    const found = all.find((a) => a.id === id);
    if (!found) throw new NotFound(id);
    if (found.status !== 'pending') throw new AlreadyDecided(id);
    found.status = status;
    writeJsonAtomic(this.file, all);
    return { ...found };
  }

  /** A pending request identical to this one, if any. */
  findPending(persona: string, channel: string, tool: string): Approval | undefined {
    return this.read().find((a) => a.status === 'pending' && a.persona === persona && a.channel === channel && a.tool === tool);
  }

  pending(): Approval[] {
    return this.read().filter((a) => a.status === 'pending');
  }

  /** The tools the developer approved for this persona in this channel. */
  granted(persona: string, channel: string): string[] {
    return [...new Set(this.read().filter((a) => a.status === 'approved' && a.persona === persona && a.channel === channel).map((a) => a.tool))];
  }
}
