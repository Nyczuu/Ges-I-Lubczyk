// Stand-in for `claude -p`: replays the stream-json fixture named by FAKE_STREAM.
import { readFileSync, writeFileSync } from 'node:fs';

if (process.env.FAKE_ARGV_OUT) writeFileSync(process.env.FAKE_ARGV_OUT, JSON.stringify(process.argv.slice(2)));
if (process.env.FAKE_STREAM) process.stdout.write(readFileSync(process.env.FAKE_STREAM, 'utf8'));
if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR);
process.exitCode = Number(process.env.FAKE_EXIT ?? 0);
if (process.env.FAKE_HANG) setInterval(() => {}, 1000);
