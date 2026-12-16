import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parseLine } from './stream.ts';
import type { RunEvent } from './stream.ts';

export interface RunOptions {
  bin: string;
  args: string[];
  cwd: string;
  input: string;
  maxTurns: number;
  onEvent: (e: RunEvent) => void;
}
export interface RunResult { ok: boolean; text: string; sessionCreated: boolean; contextTokens: number }

/** Run one headless claude turn. Never rejects; resolves exactly once. */
export function runTurn(o: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    let done = false;
    let sessionCreated = false;
    let contextTokens = 0;
    let turns = 0;
    let result: Extract<RunEvent, { kind: 'result' }> | undefined;
    let stderr = '';

    const finish = (r: { ok: boolean; text: string }) => {
      if (done) return;
      done = true;
      resolve({ ...r, sessionCreated, contextTokens });
    };

    const child = spawn(o.bin, o.args, { cwd: o.cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });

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
        if (e.kind === 'assistant-turn') turns++;
        o.onEvent(e);
        if (e.kind === 'assistant-turn' && turns > o.maxTurns) {
          finish({ ok: false, text: `Stopped: turn cap of ${o.maxTurns} reached.` });
          rl.close();
          child.kill();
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
