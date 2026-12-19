import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseLine } from './stream.ts';
import type { Denial, RunEvent } from './stream.ts';

export interface RunOptions {
  bin: string;
  args: string[];
  cwd: string;
  input: string;
  maxTurns: number;
  /** Kill the turn after this long. Omitted: no timeout. */
  timeoutMs?: number;
  onEvent: (e: RunEvent) => void;
}
export interface RunResult {
  ok: boolean; text: string; sessionCreated: boolean; contextTokens: number;
  /** Tool calls refused by the permission rules (from the result event). */
  denials?: Denial[];
  /** The run's cost in USD, from the result event's `total_cost_usd`; absent when it reported none. */
  costUsd?: number;
}

/** Kill the child and everything it spawned (claude starts tool subprocesses). */
function killTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    const k = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    k.on('error', () => { /* taskkill missing or process already gone */ });
  } else {
    child.kill('SIGKILL');
  }
}

/** Run one headless claude turn. Never rejects; resolves exactly once. */
export function runTurn(o: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    let done = false;
    let sessionCreated = false;
    let contextTokens = 0;
    let turns = 0;
    let result: Extract<RunEvent, { kind: 'result' }> | undefined;
    let stderr = '';
    let lastTurnId: string | undefined;
    let timer: NodeJS.Timeout | undefined;

    const finish = (r: { ok: boolean; text: string }) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve({ ...r, sessionCreated, contextTokens, ...(result?.denials ? { denials: result.denials } : {}), ...(result?.costUsd !== undefined ? { costUsd: result.costUsd } : {}) });
    };

    const child = spawn(o.bin, o.args, { cwd: o.cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });

    if (o.timeoutMs !== undefined) {
      const ms = o.timeoutMs;
      timer = setTimeout(() => {
        finish({ ok: false, text: `Stopped: turn timed out after ${Math.ceil(ms / 60000)} min.` });
        killTree(child);
      }, ms);
    }

    child.on('error', (err) => finish({ ok: false, text: `Cannot start claude: ${err.message}` }));
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-500); });
    child.stdin.on('error', () => { /* child exited before reading input */ });
    child.stdin.end(o.input);

    const rl = createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      if (done) return;
      for (const e of parseLine(line)) {
        if (e.kind === 'init') sessionCreated = true;
        if (e.kind === 'usage') contextTokens = e.contextTokens;
        if (e.kind === 'result') result = e;
        // claude emits one assistant line per content block; a turn is one distinct message id.
        const newTurn = e.kind === 'assistant-turn' && (e.id === undefined || e.id !== lastTurnId);
        if (e.kind === 'assistant-turn') lastTurnId = e.id;
        if (newTurn) turns++;
        // A consumer failure (e.g. a locked state file on Windows) must not crash the server
        // or leave the turn unresolved; the turn's own outcome still decides the result.
        try {
          o.onEvent(e);
        } catch (err) {
          console.error(`claude-team: event handler failed: ${(err as Error).message}`);
        }
        if (newTurn && turns > o.maxTurns) {
          finish({ ok: false, text: `Stopped: turn cap of ${o.maxTurns} reached.` });
          rl.close();
          killTree(child);
          return;
        }
      }
    });

    child.on('close', (code) => {
      if (result) return finish({ ok: result.ok, text: result.text });
      if (code !== 0) return finish({ ok: false, text: stderr.trim() || `claude exited with code ${code}` });
      finish({ ok: false, text: 'claude ended without a result' });
    });
  });
}
