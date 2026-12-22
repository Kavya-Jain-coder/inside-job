import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import {
  breakIn,
  closeScratchCopies,
  confirm,
  hashTestSuite,
  openScratchCopies,
  survey,
} from '../src/burglar/breakin.ts';
import { Ledger } from '../src/ledger.ts';
import { openLog } from '../src/log.ts';
import { temporaryDirectory } from './helpers.ts';
import { TEST_COMMAND, UTILS, UTILS_SOURCE, bug, planted, tinyTarget } from './tiny-target.ts';

const WELL_TESTED = [
  bug('isDigit', '>= 48', '> 48'),
  bug('isDigit', '&&', '||'),
  bug('isDigit', '<= 57', '< 57'),
];
const POORLY_TESTED = [
  bug('clamp', 'value < low', '!(value < low)'),
  bug('clamp', '< low', '<= low'),
  bug('clamp', '> high', '>= high'),
];
const HOLES = POORLY_TESTED.slice(1);
const WAYS_IN = [...WELL_TESTED, ...POORLY_TESTED];

function openNight(t: TestContext) {
  const parent = temporaryDirectory(t);
  const target = tinyTarget(parent);
  const night = join(parent, 'night');
  const ledger = new Ledger(join(night, 'ledger.db'));
  t.after(() => ledger.close());
  const options = (copies: number, testCommand: readonly string[] = TEST_COMMAND) => ({
    copies: openScratchCopies(target.directory, copies, night),
    testCommand,
    ledger,
    boot: ledger.recordBoot('clock-in'),
    log: openLog(ledger, night),
  });
  return { parent, target, night, ledger, options };
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH');
    return false;
  }
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `waited too long for ${what}`);
    await wait(20);
  }
}

test('the survey finds the holes in the poorly tested function and none in the other', async (t) => {
  const { target, ledger, options } = openNight(t);
  const night = options(2);
  const result = await survey(WAYS_IN, night);
  assert.deepEqual([result.planted, result.caught, result.missed], [6, 4, 2]);
  assert.deepEqual(
    result.breakIns.filter((entry) => entry.verdict === 'got-away').map((entry) => entry.key),
    HOLES.map((hole) => hole.key),
  );
  const breakIns = ledger.events().filter((event) => event.kind === 'break-in');
  assert.deepEqual(breakIns.map((event) => event.message).toSorted(), [
    `got in at ${UTILS}:8`,
    `got in at ${UTILS}:9`,
  ]);
  for (const directory of [target.directory, ...night.copies.map((copy) => copy.directory)]) {
    assert.equal(readFileSync(join(directory, UTILS), 'utf8'), UTILS_SOURCE);
  }
});

test('an endless loop times out, leaves no process behind and counts as caught', async (t) => {
  const { parent, target, options } = openNight(t);
  const pids = join(parent, 'pids');
  // The loop runs in a grandchild as well, so killing the test process alone is not enough.
  const loop = `require('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n'); for (;;);`;
  const source = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(loop)}]); ${loop}`;
  const endless = bug('clamp', 'return value;', source);
  const night = options(1);
  const result = await survey([endless], night);
  assert.deepEqual([result.planted, result.caught, result.missed], [1, 1, 0]);
  assert.equal(result.breakIns[0]?.verdict, 'timed-out');
  assert.ok(result.breakIns[0].durationMs >= 5_000);
  const started = readFileSync(pids, 'utf8').trimEnd().split('\n').map(Number);
  // Two for each try: on a busy machine the slower tests can earn the bug another one.
  assert.ok(started.length >= 2 && started.length % 2 === 0);
  await until(() => !started.some(isRunning), 'the loops to end');
  assert.equal(readFileSync(join(target.directory, UTILS), 'utf8'), UTILS_SOURCE);
  assert.equal(readFileSync(join(night.copies[0]?.directory ?? '', UTILS), 'utf8'), UTILS_SOURCE);
});

/**
 * Puts the Burglar on a clock that only the test moves, so that the speed of the machine cannot change a verdict.
 * Each run of the tests moves it by one of the durations, in their order, and ends once the clock has moved.
 */
function mockDurations(t: TestContext, target: string, durations: readonly number[]) {
  const started = join(target, '..', 'started');
  const released = join(target, '..', 'released');
  for (const file of [started, released]) writeFileSync(file, '');
  // Without the files `statSync` throws, so no run outlives a test that failed.
  const script = `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(started)}, '.');
    const run = fs.statSync(${JSON.stringify(started)}).size;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (fs.statSync(${JSON.stringify(released)}).size < run) Atomics.wait(pause, 0, 0, 10);
    require('./utils.js');
  `;
  writeFileSync(join(target, 'test/timed.js'), script);

  let now = 0;
  let runs = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clock = t.mock.method(performance, 'now', () => now);
  const timer = setInterval(() => {
    if (statSync(started).size === runs) return;
    const duration = durations[runs] ?? 0;
    runs += 1;
    now += duration;
    // A run that is past its limit is killed in here, before it is released.
    t.mock.timers.tick(duration);
    appendFileSync(released, '.');
  }, 10);
  const restore = (): void => {
    clearInterval(timer);
    clock.mock.restore();
    t.mock.timers.reset();
  };
  t.after(restore);
  return { command: [process.execPath, 'test/timed.js'], runs: () => runs, restore };
}

test('a slow machine does not count as an alarm, in a survey or in a confirmation', { timeout: 240_000 }, async (t) => {
  const [hole] = HOLES;
  assert.ok(hole);
  const PAST_ANY_LIMIT = 60_000;
  // Baseline, the bug past its limit, the slower untouched tests, and the bug again,
  // which now takes longer than the first limit of 5 seconds but not than the new one.
  const slower = [1_000, PAST_ANY_LIMIT, 2_001, 5_500];

  async function surveyed(durations: readonly number[]) {
    const { target, options } = openNight(t);
    const tests = mockDurations(t, target.directory, durations);
    const { breakIns } = await survey([hole!], options(1, tests.command));
    tests.restore();
    return { verdict: breakIns[0]?.verdict, durationMs: breakIns[0]?.durationMs, runs: tests.runs() };
  }

  async function confirmed(durations: readonly number[]) {
    const { target, night } = openNight(t);
    const tests = mockDurations(t, target.directory, durations);
    const [copy] = openScratchCopies(target.directory, 1, night);
    const [confirmation] = await confirm(copy!, [hole!], { testCommand: tests.command });
    tests.restore();
    return { verdict: confirmation?.verdict, durationMs: confirmation?.durationMs, runs: tests.runs() };
  }

  // One after the other, because they share the clock.
  assert.deepEqual(await surveyed(slower), { verdict: 'got-away', durationMs: 5_500, runs: 4 });
  assert.deepEqual(await confirmed(slower), { verdict: 'got-away', durationMs: 5_500, runs: 4 });
  // The untouched tests are no more than twice as slow as they were, so the bug is to blame.
  const endless = await confirmed([1_000, PAST_ANY_LIMIT, 2_000]);
  assert.deepEqual(endless, { verdict: 'timed-out', durationMs: PAST_ANY_LIMIT, runs: 3 });
});

test('confirm returns each verdict in order and records nothing', async (t) => {
  const { target, night, ledger } = openNight(t);
  const [copy] = openScratchCopies(target.directory, 1, night);
  assert.ok(copy);
  const options = { testCommand: TEST_COMMAND };
  const verdicts = async (): Promise<string[][]> =>
    (await confirm(copy, WAYS_IN, options)).map(({ key, verdict }) => [key, verdict]);
  const expected = WAYS_IN.map((wayIn) => [wayIn.key, HOLES.includes(wayIn) ? 'got-away' : 'caught']);
  assert.deepEqual(await verdicts(), expected);
  assert.deepEqual(ledger.breakIns(), []);
  assert.equal(readFileSync(join(copy.directory, UTILS), 'utf8'), UTILS_SOURCE);

  // The crew's proof: with a test on both borders, the same holes are caught.
  const newTest = "assert.ok(Object.is(clamp(-0, 0, 9), -0) && Object.is(clamp(-0, -9, 0), -0));\n";
  writeFileSync(join(copy.directory, 'test/utils.js'), newTest, { flag: 'a' });
  assert.deepEqual(await verdicts(), WAYS_IN.map((wayIn) => [wayIn.key, 'caught']));

  writeFileSync(join(copy.directory, 'test/utils.js'), 'throw new Error("the roof leaks");\n');
  await assert.rejects(verdicts(), { name: 'SurveyError', message: /fail without any bug.*the roof leaks/s });
  assert.deepEqual(await confirm(copy, [], options), []);
});

test('a survey logs its start and its finish, and nothing when all is known', async (t) => {
  const { ledger, options } = openNight(t);
  const surveyEvents = () => ledger.events().filter((event) => event.kind.startsWith('survey-'));
  await survey(WAYS_IN.slice(0, 2), options(1));
  const before = ledger.events().length;
  await survey(WAYS_IN, options(1));
  const events = ledger.events();
  assert.equal(events[before]?.kind, 'survey-started');
  assert.equal(events.at(-1)?.kind, 'survey-finished');

  const [started, finished] = surveyEvents().slice(2);
  assert.ok(started && finished);
  assert.deepEqual([started.role, finished.role], ['burglar', 'burglar']);
  assert.deepEqual(started.data, { files: [UTILS], waysIn: 6, alreadyKnown: 2, tests: null });
  const { ms, ...counts } = finished.data as { ms: number };
  assert.deepEqual(counts, { planted: 6, caught: 4, gotAway: 2, timedOut: 0, missed: HOLES.map((hole) => hole.key) });
  assert.ok(ms > 0);

  await survey(WAYS_IN, options(1));
  await survey([], options(1));
  assert.equal(ledger.events().length, events.length);

  // As after a kill between the last break-in and the line that ends the survey.
  await survey(WAYS_IN, { ...options(1), logEnd: true });
  assert.deepEqual(ledger.events().slice(events.length).map(({ kind, data }) => [kind, data]), [
    ['survey-finished', { ...counts, ms: 0 }],
  ]);
});

/** The number of tests that a survey logs when the target's test command is this one. */
async function loggedTests(t: TestContext, command: (target: string) => readonly string[]): Promise<unknown> {
  const { target, ledger, options } = openNight(t);
  await survey(HOLES.slice(0, 1), options(1, command(target.directory)));
  const started = ledger.events().find((event) => event.kind === 'survey-started');
  return (started?.data as { tests: unknown }).tests;
}

function printing(stdout: string, stderr = ''): () => readonly string[] {
  const script = `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)});`;
  return () => [process.execPath, '-e', script];
}

test('a survey logs how many tests the target\'s runner says passed', async (t) => {
  const coverage = `${'lib/utils.js | 100 | 100 |\n'.repeat(400)}`;
  const outputs: ReadonlyArray<readonly [string, () => readonly string[], number | null]> = [
    ['mocha', printing('\n  \u2713 opens 3 doors\n\n  1998 passing (3s)\n  2 pending\n'), 1998],
    ['mocha in colour', printing('\u001b[92m \u001b[0m\u001b[32m 1998 passing\u001b[0m\u001b[90m (3s)\u001b[0m\n'), 1998],
    ['mocha before a long coverage table', printing(`  12 passing (8ms)\n${coverage}`), 12],
    ['jest', printing('noise', 'Test Suites: 1 passed, 1 total\nTests:       2 skipped, 48 passed, 50 total\n'), 48],
    ['vitest', printing(' Test Files  3 passed (3)\n      Tests  48 passed | 2 skipped (50)\n'), 48],
    ['node:test as TAP, twice, without a last line break', printing('# tests 5\n# pass 5\n# fail 0\n# tests 7\n# pass 7'), 12],
    ['no count', printing('all good, 12 of 12\n'), null],
  ];
  for (const [name, command, expected] of outputs) assert.equal(await loggedTests(t, command), expected, name);
});

test('the count is right for the real node:test', async (t) => {
  const tests = await loggedTests(t, (target) => {
    const file = join(target, 'test/three.test.js');
    writeFileSync(file, `const { test } = require('node:test'); test('a', () => {}); test('b', () => {}); test.skip('c', () => {});`);
    return [process.execPath, '--test', 'test/three.test.js'];
  });
  assert.equal(tests, 2);
});

test('the file is put back byte for byte even when the break-in throws', async (t) => {
  const { target, night } = openNight(t);
  // A byte that is not valid UTF-8 would be lost if the text were written back.
  const bytes = Buffer.concat([Buffer.from(UTILS_SOURCE), Buffer.from([0x2f, 0x2f, 0xff, 0x0a])]);
  writeFileSync(join(target.directory, UTILS), bytes);
  const [copy] = openScratchCopies(target.directory, 1, night);
  assert.ok(copy);
  const stop = new AbortController();
  const sleep = [process.execPath, '-e', 'setInterval(() => {}, 1000)'];
  const attempt = breakIn(copy, WAYS_IN[0]!, { testCommand: sleep, baselineMs: 0, signal: stop.signal });
  assert.notDeepEqual(readFileSync(join(copy.directory, UTILS)), bytes, 'the bug was not planted');
  stop.abort(new Error('stopped by the test'));
  await assert.rejects(attempt, /stopped by the test/);
  assert.deepEqual(readFileSync(join(copy.directory, UTILS)), bytes);
  assert.deepEqual(readFileSync(join(target.directory, UTILS)), bytes);
});

/** Runs a survey in a process of its own, so that the test can kill it. */
const SURVEY_PROCESS = `
  const [, breakin, ledgerModule, target, night, waysIn, command] = process.argv;
  const { openScratchCopies, survey } = await import(breakin);
  const { Ledger } = await import(ledgerModule);
  const ledger = new Ledger(night + '/ledger.db');
  const boot = ledger.recordBoot('clock-in');
  const copies = openScratchCopies(target, 1, night);
  await survey(JSON.parse(waysIn), { copies, testCommand: JSON.parse(command), ledger, boot, log() {} });
`;

test('a survey killed half way carries on without repeating a finished break-in', { timeout: 240_000 }, async (t) => {
  const { parent, target, night, ledger, options } = openNight(t);
  // From the third bug on, the tests do not end before the survey is killed. Without the file they always end.
  const held = join(parent, 'held');
  const script = `
    const fs = require('node:fs');
    const held = ${JSON.stringify(held)};
    if (fs.readFileSync(${JSON.stringify(UTILS)}, 'utf8') === ${JSON.stringify(planted(WAYS_IN[2]!))}) fs.writeFileSync(held, '');
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (fs.existsSync(held)) Atomics.wait(pause, 0, 0, 10);
    require('./utils.js');
  `;
  writeFileSync(join(target.directory, 'test/held.js'), script);
  const command = [process.execPath, 'test/held.js'];
  const modules = ['breakin.ts', '../ledger.ts'].map((name) => new URL(`../src/burglar/${name}`, import.meta.url).href);
  const data = [target.directory, night, JSON.stringify(WAYS_IN), JSON.stringify(command)];
  const child = spawn(process.execPath, ['--input-type=module', '-e', SURVEY_PROCESS, ...modules, ...data], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const ended = once(child, 'exit');
  t.after(() => child.kill('SIGKILL'));
  while (!existsSync(held)) {
    assert.equal(child.exitCode, null, 'the survey ended before it could be killed');
    await wait(20);
  }
  child.kill('SIGKILL');
  assert.deepEqual(await ended, [null, 'SIGKILL']);
  rmSync(held);
  const finished = new Set(ledger.breakIns().map((entry) => entry.key));
  assert.deepEqual([...finished], WAYS_IN.slice(0, 2).map(({ key }) => key));

  const result = await survey(WAYS_IN, options(1));
  assert.deepEqual([result.planted, result.caught, result.missed], [6, 4, 2]);
  const runs = target.runs();
  for (const wayIn of WAYS_IN.filter(({ key }) => finished.has(key))) {
    assert.equal(runs.filter((source) => source === planted(wayIn)).length, 1, wayIn.original);
  }

  await survey(WAYS_IN, options(1));
  assert.equal(target.runs().length, runs.length, 'a finished survey ran the tests again');
});

test('a target whose tests are red is refused with the reason', async (t) => {
  const { target, ledger, options } = openNight(t);
  writeFileSync(join(target.directory, 'test/utils.js'), 'throw new Error("the roof leaks");\n');
  await assert.rejects(survey(WAYS_IN, options(2)), { name: 'SurveyError', message: /fail without any bug.*the roof leaks/s });
  await assert.rejects(survey(WAYS_IN, options(1, ['no-such-program'])), /no-such-program: not found/);
  assert.deepEqual(ledger.breakIns(), []);
  assert.deepEqual(ledger.events(), [], 'a refused survey was logged as started');
});

test('code that changed since it was parsed is not broken into', async (t) => {
  const { target, ledger, options } = openNight(t);
  writeFileSync(join(target.directory, UTILS), `// moved\n${UTILS_SOURCE}`);
  await assert.rejects(survey(WAYS_IN, options(2)), /lib\/utils\.js:\d+ is not the code that was surveyed/);
  assert.deepEqual(ledger.breakIns(), []);
});

test('the copies link to installed packages, but a workspace package leads to the copy', (t) => {
  const { target, night } = openNight(t);
  mkdirSync(join(target.directory, 'node_modules/.cache'));
  mkdirSync(join(target.directory, 'node_modules/@tiny'));
  symlinkSync('../../lib', join(target.directory, 'node_modules/@tiny/lib'));
  mkdirSync(join(target.directory, '.git'));
  const [copy] = openScratchCopies(target.directory, 1, night);
  assert.ok(copy);
  const modules = join(copy.directory, 'node_modules');
  assert.equal(
    realpathSync(join(modules, 'dependency')),
    realpathSync(join(target.directory, 'node_modules/dependency')),
  );
  assert.equal(realpathSync(join(modules, '@tiny/lib')), join(copy.directory, 'lib'));
  assert.deepEqual(readdirSync(modules).toSorted(), ['@tiny', 'dependency']);
  assert.ok(!existsSync(join(copy.directory, '.git')));

  closeScratchCopies(night);
  assert.ok(!existsSync(copy.directory));
  assert.ok(existsSync(join(target.directory, 'node_modules/dependency/index.js')));
});

test('scratch copies are refused inside the target and while another process uses them', (t) => {
  const { target, night } = openNight(t);
  assert.throws(() => openScratchCopies(target.directory, 1, join(target.directory, 'lib')), /must not contain/);
  openScratchCopies(target.directory, 1, night);
  writeFileSync(join(night, 'scratch/owner.pid'), String(process.ppid));
  assert.throws(() => openScratchCopies(target.directory, 1, night), /is already working in/);
});

test('the suite hash follows the tests and the command, not the source', (t) => {
  const { target } = openNight(t);
  const hash = (): string => hashTestSuite(target.directory, TEST_COMMAND);
  const first = hash();
  writeFileSync(join(target.directory, UTILS), '');
  assert.equal(hash(), first);
  assert.notEqual(hashTestSuite(target.directory, ['npm', 'test']), first);
  writeFileSync(join(target.directory, 'test/more.js'), '');
  assert.notEqual(hash(), first);
});
