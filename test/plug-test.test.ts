import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Ledger } from '../src/ledger.ts';
import { plugTest } from '../src/plug-test.ts';
import { processTable, send } from '../src/plug/processes.ts';
import { deedsInLedger, doneTwice, inWords } from '../src/plug/twice.ts';
import type { Deeds } from '../src/plug/twice.ts';
import { temporaryDirectory } from './helpers.ts';

const PROGRAM = fileURLToPath(new URL('../src/plug-test.ts', import.meta.url));
/** A hang has to fail. */
const TEST_LIMIT_MS = 240_000;

function processesIn(directory: string): string[] {
  const commands = execFileSync('ps', ['-A', '-ww', '-o', 'command='], { encoding: 'utf8' });
  return commands.split('\n').filter((command) => command.includes(directory));
}

function descendantsOf(root: number): number[] {
  const table = processTable();
  const found = [root];
  for (const pid of found) found.push(...table.filter(({ parent }) => parent === pid).map((entry) => entry.pid));
  return found.slice(1);
}

function useTemporaryDirectory(t: TestContext): string {
  const directory = temporaryDirectory(t);
  const before = process.env['TMPDIR'];
  process.env['TMPDIR'] = directory;
  t.after(() => {
    if (before === undefined) delete process.env['TMPDIR'];
    else process.env['TMPDIR'] = before;
  });
  return directory;
}

test('work that was finished and is done again is counted, and other new work is not', (t) => {
  const ledger = new Ledger(join(temporaryDirectory(t), 'ledger.db'));
  t.after(() => ledger.close());
  const boot = ledger.recordBoot('clock-in');
  const log = (kind: string, data: object): number =>
    ledger.recordEvent({ time: '', role: 'crew', job: 'job-1', kind, message: '', data });
  const plant = (key: string, line: number): void =>
    ledger.recordBreakIn({ key, line, file: 'a.js', function: null, original: '<', replacement: '<=', verdict: 'caught', durationMs: 1, boot });
  const outside = { commits: [{ what: 'branch Title', id: 'aaa' }], 'pull requests': [{ what: 'branch', id: '1' }], merges: [] };
  log('step-finished', { step: 'case' });
  log('tirion', { attempt: 1, result: 'done' });
  log('tirion', { attempt: 2, result: 'out-of-quota' });
  plant('one', 1);
  const before: Deeds = { ...deedsInLedger(ledger), ...outside };
  assert.equal(inWords(doneTwice(before, before)), '0 steps, 0 break-ins, 0 Tirion sessions, 0 commits, 0 pull requests, 0 merges');

  log('step-finished', { step: 'fit' });
  log('tirion', { attempt: 2, result: 'done' });
  plant('two', 2);
  const more = { ...outside, commits: [...outside.commits, { what: 'branch Other title', id: 'bbb' }], merges: [{ what: 'Merge branch', id: 'ccc' }] };
  assert.ok(Object.values(doneTwice(before, { ...deedsInLedger(ledger), ...more })).every((number) => number === 0));

  log('step-finished', { step: 'case' });
  log('tirion', { attempt: 1, result: 'done' });
  plant('one, after the tests changed', 1);
  const again = {
    commits: [{ what: 'branch Title', id: 'ddd' }],
    'pull requests': [...outside['pull requests'], { what: 'branch', id: '2' }],
    merges: [],
  };
  const twice = doneTwice(before, { ...deedsInLedger(ledger), ...again });
  assert.equal(inWords(twice), '1 step, 1 break-in, 1 Tirion session, 1 commit, 1 pull request, 0 merges');
});

test('a planned last look plants the same bugs again without counting as a repeat, but only once', (t) => {
  const ledger = new Ledger(join(temporaryDirectory(t), 'ledger.db'));
  t.after(() => ledger.close());
  const boot = ledger.recordBoot('clock-in');
  const plant = (key: string, line: number): void =>
    ledger.recordBreakIn({ key, line, file: 'a.js', function: null, original: '<', replacement: '<=', verdict: 'caught', durationMs: 1, boot });
  const startLook = (alreadyKnown: number): number => {
    const data = { waysIn: 2, alreadyKnown, last: true, breakInsBefore: ledger.breakIns().length };
    return ledger.recordEvent({ time: '', role: 'burglar', job: null, kind: 'survey-started', message: '', data });
  };
  const deeds = (): Deeds => ({ ...deedsInLedger(ledger), commits: [], 'pull requests': [], merges: [] });
  plant('one', 1);
  plant('two', 2);
  const before = deeds();
  startLook(0);
  plant('one, last', 1);
  const cutOff = deeds();
  startLook(1);
  plant('two, last', 2);
  assert.equal(doneTwice(before, deeds())['break-ins'], 0);
  assert.equal(doneTwice(cutOff, deeds())['break-ins'], 0);
  const whole = deeds();
  startLook(0);
  plant('one, a second last look', 1);
  assert.equal(doneTwice(whole, deeds())['break-ins'], 1);
});

/** Makes the crew forget that the step `prove` of the job under way is finished. */
function forgetAStep(ledgerFile: string): void {
  const ledger = new DatabaseSync(ledgerFile, { timeout: 5000 });
  const step = "kind = 'step-finished' AND json_extract(data, '$.step') = 'prove'";
  const row = ledger.prepare(`SELECT id, job FROM events WHERE ${step} ORDER BY id DESC LIMIT 1`).get();
  const { id, job } = row as { id: number; job: string };
  ledger.prepare('DELETE FROM events WHERE id = ?').run(id);
  ledger.prepare("DELETE FROM checkpoints WHERE job = ? AND json_extract(body, '$.workflow') IS NOT NULL").run(job);
  ledger.close();
}

test('the plug test fails when a finished step is made to repeat, and leaves nothing behind', { timeout: TEST_LIMIT_MS }, async (t) => {
  const directory = useTemporaryDirectory(t);
  const lines: string[] = [];
  const code = await plugTest({
    live: false,
    signal: new AbortController().signal,
    print: (line) => lines.push(line),
    whileOut: forgetAStep,
  });
  const output = lines.join('\n');
  assert.equal(code, 1, output);
  assert.match(lines[0] ?? '', /^Plug test\..* Stand-ins: Tirion, GitHub, SonarQube\.$/);
  assert.match(output, /Job 2 of 3 is at step 4 of 7 \(open\)\. Finished so far: 1 job, 10 steps, \d+ break-ins\./);
  assert.match(output, /^Done twice: 1 step, 0 break-ins, 0 Tirion sessions, 0 commits, 0 pull requests, 0 merges\.\nFAIL\./m);
  assert.ok(lines.length <= 15, output);
  assert.deepEqual(readdirSync(directory), []);
  assert.deepEqual(processesIn(directory), []);
});

test('Ctrl-C ends the plug test with everything it started', { timeout: TEST_LIMIT_MS }, async (t) => {
  const directory = temporaryDirectory(t);
  const child = spawn(process.execPath, [PROGRAM], { env: { ...process.env, TMPDIR: directory }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGTERM'));
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
  const ended = once(child, 'exit');
  // By then the crew runs the target's tests, each in a process group of its own.
  const isAtWork = (): boolean => readdirSync(directory).some((site) => existsSync(join(directory, site, 'night', 'scratch')));
  while (!isAtWork()) {
    assert.equal(child.exitCode, null, output);
    await sleep(25);
  }
  const started = descendantsOf(child.pid ?? 0);
  assert.ok(started.length >= 3, 'the stand-in for SonarQube, the watchman and the crew');
  child.kill('SIGINT');
  child.kill('SIGINT');
  assert.deepEqual(await ended, [130, null], output);
  assert.match(output, /^Stopped\. No process and no file is left behind\.\n$/m);
  assert.deepEqual(started.filter((pid) => send(pid, 0)), []);
  assert.deepEqual(readdirSync(directory), []);
  assert.deepEqual(processesIn(directory), []);
});
