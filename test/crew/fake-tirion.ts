import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { temporaryDirectory } from '../helpers.ts';

export type Reply = Readonly<{
  /** An object is printed as JSON. */
  answer?: unknown;
  stderr?: string;
  exitCode?: number;
  hang?: boolean;
}>;

/** What the stand-in saw on its last launch. */
export type Seen = { args: string[]; stdin: string; cwd: string; env: Record<string, string>; pid: number; launches: number };

/** A stand-in for Tirion. It calls no model: it prints the answer that the test wrote for it. */
const FAKE_TIRION = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const reply = JSON.parse(fs.readFileSync(path.join(__dirname, 'reply.json'), 'utf8'));
const seenFile = path.join(__dirname, 'seen.json');
const launches = (fs.existsSync(seenFile) ? JSON.parse(fs.readFileSync(seenFile, 'utf8')).launches : 0) + 1;
const seen = { args: process.argv.slice(2), stdin: fs.readFileSync(0, 'utf8'), cwd: process.cwd(), env: process.env, pid: process.pid, launches };
fs.writeFileSync(seenFile + '.new', JSON.stringify(seen));
fs.renameSync(seenFile + '.new', seenFile);
if (reply.hang) {
  setInterval(() => {}, 1000);
} else {
  const answer = reply.answer ?? '';
  process.stdout.write(typeof answer === 'string' ? answer : JSON.stringify(answer));
  process.stderr.write(reply.stderr ?? '');
  process.exitCode = reply.exitCode ?? 0;
}
`;

export type FakeTirion = Readonly<{ command: string; nightDir: string; hasRun: () => boolean; seen: () => Seen }>;

export function fakeTirion(t: TestContext, reply: Reply): FakeTirion {
  const directory = temporaryDirectory(t);
  const command = join(directory, 'fake-tirion');
  const seenFile = join(directory, 'seen.json');
  // A package.json of its own makes the stand-in CommonJS wherever the temporary directory is.
  writeFileSync(join(directory, 'package.json'), '{"type":"commonjs"}');
  writeFileSync(join(directory, 'reply.json'), JSON.stringify(reply));
  writeFileSync(command, FAKE_TIRION, { mode: 0o755 });
  return {
    command,
    nightDir: join(directory, 'night'),
    hasRun: () => existsSync(seenFile),
    seen: () => JSON.parse(readFileSync(seenFile, 'utf8')) as Seen,
  };
}
