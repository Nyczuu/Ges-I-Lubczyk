import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export function repoId(repoRoot: string): string {
  let abs = path.resolve(repoRoot);
  if (process.platform === 'win32') abs = abs.toLowerCase();
  const hash = createHash('sha1').update(abs).digest('hex').slice(0, 12);
  return `${path.basename(abs)}-${hash}`;
}

export interface StatePaths {
  channelsDir: string;
  sessionsFile: string;
  notesFile: string;
  approvalsFile: string;
  offersFile: string;
  ticketsFile: string;
  feedbackFile: string;
  interviewsFile: string;
  memoryDir: string;
  runDir: string;
}

export function statePaths(root?: string): StatePaths {
  const base = root ?? path.join(os.homedir(), '.claude-team', repoId(process.cwd()));
  return {
    channelsDir: path.join(base, 'channels'),
    sessionsFile: path.join(base, 'sessions.json'),
    notesFile: path.join(base, 'notes.json'),
    approvalsFile: path.join(base, 'approvals.json'),
    offersFile: path.join(base, 'offers.json'),
    ticketsFile: path.join(base, 'tickets.json'),
    feedbackFile: path.join(base, 'feedback.json'),
    interviewsFile: path.join(base, 'interviews.json'),
    memoryDir: path.join(base, 'memory'),
    runDir: path.join(base, 'run'),
  };
}
