import { randomUUID } from 'node:crypto';
import type { Approval } from '../types.ts';
import { isWebTool } from '../personas.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';
import { AlreadyDecided, NotFound } from './agreements.ts';

/** A built-in tool pattern such as `Read` or `Bash(npm test:*)`. An `mcp__` name never matches. */
const TOOL = /^[A-Z][A-Za-z]*(\([^\r\n()]{1,200}\))?$/;
const MAX_TOOL = 220;
const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;
const GRANTABLE = new Set(['Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit', 'Bash']);
const REFUSED_COMMANDS = new Set([
  'gh', 'curl', 'wget', 'sh', 'bash', 'zsh', 'env', 'command', 'exec', 'xargs', 'nohup', 'pwsh', 'powershell', 'cmd',
  'timeout', 'time', 'nice', 'sudo', 'eval', 'builtin', 'stdbuf', 'source', '.', 'ssh', 'scp', 'rsync', 'nc', 'ncat', 'telnet', 'ftp',
  'sftp', 'openssl', 'socat', 'busybox', 'certutil', 'bitsadmin', 'tftp',
  'find', 'awk', 'gawk', 'watch', 'setsid', 'flock', 'winpty', 'script', 'unbuffer',
]);
/** The only subcommands a granted `git` may run: local, no network transport. */
const ALLOWED_GIT = new Set([
  'status', 'diff', 'log', 'show', 'add', 'commit', 'restore', 'switch', 'branch', 'stash', 'rev-parse', 'ls-files', 'blame', 'mv', 'rm',
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const baseName = (t: string): string => t.split('/').pop()!.toLowerCase().replace(/\.exe$/, '');

/** Hired personas may also carry these, on top of the grantable set. */
const HIRING_EXTRA = new Set(['Skill', 'Agent', 'TodoWrite']);
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit']);
/** A file pattern that is absolute, home-relative, drive-rooted, or steps out through a `..` segment. */
const outsideRepo = (pattern: string): boolean =>
  /^[/~\\]/.test(pattern) || /^[A-Za-z]:/.test(pattern) || pattern.split(/[/\\]/).includes('..');

/**
 * The error text for a tool request the developer must never be asked to grant, or null when it may be asked.
 * `holder` is the persona asking: one that holds a web tool is granted nothing else.
 */
export function validateToolRequest(tool: unknown, opts?: { hiring?: boolean; holder?: { name: string; tools: string[] } }): string | null {
  if (opts?.holder?.tools.some(isWebTool)) return `${opts.holder.name} reads the web and gets no other tools`;
  if (typeof tool !== 'string' || tool.length > MAX_TOOL || !PRINTABLE_ASCII.test(tool) || !TOOL.test(tool)) {
    return 'tool must be a built-in tool name, optionally with a (pattern)';
  }
  const name = tool.replace(/\(.*$/s, '');
  if (name === 'WebFetch' || name === 'WebSearch') return 'network tools cannot be granted';
  if (!GRANTABLE.has(name) && !(opts?.hiring && HIRING_EXTRA.has(name))) return 'this tool cannot be granted';
  if (FILE_TOOLS.has(name) && tool.includes('(') && outsideRepo(tool.slice(tool.indexOf('(') + 1, -1).trim())) {
    return 'file patterns must be repo-relative';
  }
  if (name === 'Bash') {
    if (!tool.includes('(')) return 'Bash needs a command pattern, e.g. Bash(npm test:*)';
    const inner = tool.slice(tool.indexOf('(') + 1, -1).trim();
    const command = (inner.endsWith(':*') ? inner.slice(0, -2) : inner).trim();
    if (command === '' || command.includes('*')) return 'wildcards are only allowed as a trailing :*';
    if (/["'\\]/.test(command)) return 'this command cannot be granted';
    if (/[;&|`$<>!]/.test(command)) return 'shell operators cannot be granted';
    const tokens = command.split(/\s+/);
    if (tokens.some((t) => ASSIGNMENT.test(t))) return 'environment assignments cannot be granted';
    if (tokens.some((t) => REFUSED_COMMANDS.has(baseName(t)) || baseName(t).startsWith('git-'))) return 'this command cannot be granted';
    for (let i = 0; i < tokens.length; i++) {
      if (baseName(tokens[i]!) !== 'git') continue;
      const next = tokens[i + 1];
      if (next === undefined || !ALLOWED_GIT.has(next)) return 'this git command cannot be granted';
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
