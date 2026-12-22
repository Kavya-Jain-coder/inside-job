import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as nodeTest } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createWorkQueue } from '@future-agi/omega-core';
import { loadConfig } from '../../src/config.ts';
import type { JobPayload } from '../../src/crew/job.ts';
import { JobLease, enqueue, lockOut } from '../../src/crew/lease.ts';
import { endOfShift, runCrew } from '../../src/crew/shift.ts';
import type { CrewOptions } from '../../src/crew/shift.ts';
import { Ledger } from '../../src/ledger.ts';
import type { Job, LedgerEvent } from '../../src/ledger.ts';
import { temporaryDirectory } from '../helpers.ts';
import { MORE, PROJECT, RULES, TOWN_TESTS, buildTown, git } from './town.ts';
import type { OpenIssue, Town } from './town.ts';

/** Every test here starts processes, so a hang has to fail. */
const TEST_LIMIT_MS = 240_000;

function test(name: string, body: (t: TestContext) => Promise<void> | void): void {
  void nodeTest(name, { timeout: TEST_LIMIT_MS }, body);
}

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const NAMING: OpenIssue = { key: 'issue-1', rule: 'javascript:S117', message: 'Rename this.', line: 3, until: '(number)' };
const BRACES: OpenIssue = { key: 'issue-2', rule: 'javascript:S121', message: 'Add braces.', line: 4, until: '{ return false; }' };

function flagsOf(town: Town): string[] {
  const { target, nightDir, repo } = town;
  return ['--target', target, '--night-dir', nightDir, '--repo', repo, '--test-command', TOWN_TESTS.join(' '), '--gate-wait-minutes', '0.5'];
}

function readNight(town: Town) {
  const ledger = new Ledger(join(town.runDir, 'ledger.db'));
  const read = { events: ledger.events(), jobs: ledger.jobs(), boots: ledger.boots() };
  ledger.close();
  return read;
}

const dataOf = (event: LedgerEvent | undefined): Record<string, unknown> => (event?.data ?? {}) as Record<string, unknown>;
const ofKind = (events: readonly LedgerEvent[], kind: string): LedgerEvent[] => events.filter((event) => event.kind === kind);

/** Works a shift in this process, and ends it when a line for which `isEnough` holds is in the log. */
async function workShift(
  town: Town,
  isEnough: (event: LedgerEvent) => boolean,
  options: CrewOptions = {},
  flags: readonly string[] = [],
) {
  const { runDir, bin, sonarUrl } = town;
  const config = loadConfig(['--run-dir', runDir, ...flagsOf(town), ...flags], { SONAR_HOST_URL: sonarUrl, SONAR_PROJECT: PROJECT });
  const stop = new AbortController();
  const crew = runCrew(config, stop.signal, {
    tirion: join(bin, 'tirion'),
    gh: join(bin, 'gh'),
    firstWaitMs: 50,
    pollMs: 10,
    ...options,
  });
  const ended = new AbortController();
  const watching = (async () => {
    while (!ended.signal.aborted) {
      if (existsSync(join(runDir, 'events.jsonl')) && readNight(town).events.some(isEnough)) stop.abort();
      await sleep(100);
    }
  })();
  try {
    return { code: await crew, ...readNight(town) };
  } finally {
    ended.abort();
    await watching;
  }
}

const isIdle = (event: LedgerEvent): boolean => event.kind === 'watching' && String(dataOf(event)['why']).startsWith('every job');

function inShort(jobs: readonly Job[], events: readonly LedgerEvent[]): string[] {
  const rows = new Map(jobs.map((job) => [job.id, job]));
  return ofKind(events, 'job-finished').map((event) => {
    const job = rows.get(event.job ?? '');
    const { file, function: name } = job?.payload as JobPayload;
    return `${job?.kind} ${name} in ${file}: ${job?.outcome}`;
  });
}

test('a night starts with the SonarQube issue, follows its renovation, and ends with the other holes', async (t) => {
  const script = { openIssues: [NAMING, BRACES], renovator: ['grows', 'braces'] } as const;
  const town = await buildTown(t, script, { more: true });
  const { code, events, jobs } = await workShift(town, isIdle);
  assert.equal(code, 0);
  assert.deepEqual(inShort(jobs, events), [
    'wire isSmall in lib/rules.js: merged',
    // The holes of `clamp` in the same file are still open here.
    'renovate isSmall in lib/rules.js: merged',
    // The renovation brought a line that nobody tests.
    'wire isSmall in lib/rules.js: merged',
    'renovate isSmall in lib/rules.js: merged',
    'wire isBig in lib/more.js: merged',
    // The renovations moved these, and they are found again.
    'wire clamp in lib/rules.js: harmless',
  ]);
  // Both jobs for `isSmall` put their alarms in one file.
  const alarms = git(town.remote, 'ls-tree', '--name-only', 'main', 'test/').split('\n').filter((file) => file.includes('alarm.'));
  assert.deepEqual(alarms, ['test/alarm.more.isBig.js', 'test/alarm.rules.isSmall.js']);
  assert.equal(town.merged('test/alarm.rules.isSmall.js').match(/^\/\/ Written on launch \d+ by a stand-in for wire-isSmall/gm)?.length, 2);
  assert.match(town.merged(RULES), /if \(number > 1000\) \{ return false; \}\n {2}return number < 10;/);
  assert.equal(ofKind(events, 'harmless').length, 5);
  assert.ok(town.github().pulls.some(({ body }) => /^- `lib\/rules\.js:4` `return false;` was left out: both sides/m.test(body)));
  assert.ok(!events.some(({ message }) => message.includes('cannot be found')));

  // The second renovation is judged by the bugs of the new code.
  const renovations = jobs.filter(({ kind }) => kind === 'renovate').map(({ payload }) => payload as JobPayload);
  assert.deepEqual(renovations.map(({ bugs, harmless }) => [bugs.length, harmless.length]), [[3, 0], [8, 0]]);

  assert.equal(ofKind(events, 'survey-started').length, 1, 'a look at one function is not a survey of the file');
  assert.equal(dataOf(ofKind(events, 'clock-in')[0])['openIssues'], 2);
  assert.deepEqual(dataOf(ofKind(events, 'clock-out')[0]), { reason: 'stopped', openIssues: 0 });
  assert.equal(dataOf(ofKind(events, 'clock-in')[0])['night'], 7);
  assert.ok('tests' in dataOf(ofKind(events, 'survey-started')[0]));
  assert.match(readFileSync(join(town.runDir, 'morning.html'), 'utf8'), /The Morning After/);
  assert.deepEqual(readdirSync(join(town.nightDir, 'workbenches')), []);
  assert.ok(!existsSync(join(town.nightDir, 'scratch')));
});

test('the Scout may turn the files around, but not invent a job or put an issue last', async (t) => {
  const town = await buildTown(t, { openIssues: [NAMING], scout: 'backwards' }, { more: true });
  const { code, events, jobs } = await workShift(town, ({ kind }) => kind === 'plan');
  assert.equal(code, 0);
  const [plan] = ofKind(events, 'plan');
  const { jobs: ids, source } = dataOf(plan);
  assert.equal(source, 'model');
  const order = (ids as string[]).map((id) => jobs.find((job) => job.id === id));
  assert.deepEqual(order.map((job) => `${job?.kind} ${(job?.payload as JobPayload).function}`), [
    'wire isSmall',
    'renovate isSmall',
    // By itself the crew starts with `isBig`, because its file comes first in the alphabet.
    'wire clamp',
    'wire isBig',
  ]);
  assert.ok(events.some(({ message }) => message.startsWith('the Scout put other holes before a SonarQube issue')));
});

test('three failed jobs in a row stop new work, and the shift must not be started again', async (t) => {
  const town = await buildTown(t, { locksmith: ['lazy'] }, { more: true });
  writeFileSync(join(town.target, 'lib/third.js'), 'exports.isOld = function isOld(n) {\n  return n > 60;\n};\n');
  writeFileSync(join(town.target, 'lib/zero.js'), 'exports.isZero = function isZero(n) {\n  return n > 0;\n};\n');
  git(town.target, 'add', '--all');
  git(town.target, 'commit', '--quiet', '--message=More');
  git(town.target, 'push', '--quiet', 'origin', 'main');
  const { code, events, jobs } = await workShift(town, isIdle);
  assert.equal(code, 3);
  assert.deepEqual(jobs.map(({ outcome }) => outcome).sort(), ['needs-human', 'needs-human', 'needs-human', null, null].sort());
  assert.deepEqual(ofKind(events, 'breaker').map(dataOf), [{ failures: 3 }]);
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'breaker');
  assert.match(readFileSync(join(town.runDir, 'morning.html'), 'utf8'), /3 jobs in a row failed/);
  assert.equal((await workShift(town, isIdle)).code, 3, 'also when it is started again');
});

test('the Burglar surveys the next file while Tirion is out of quota', async (t) => {
  const town = await buildTown(t, { locksmith: ['quota', 'good'] }, { more: true });
  // The wait is longer than this test may take, and over at the moment the second survey is.
  const waitMs = 5 * 60_000;
  let surveys = 0;
  const { now } = Date;
  t.mock.method(Date, 'now', () => now() + (surveys < 2 ? 0 : waitMs));
  const { recordEvent } = Ledger.prototype;
  t.mock.method(Ledger.prototype, 'recordEvent', function (this: Ledger, event: Parameters<typeof recordEvent>[0]) {
    if (event.kind === 'survey-finished') surveys += 1;
    return recordEvent.call(this, event);
  });
  const { code, events, jobs } = await workShift(town, isIdle, { firstWaitMs: waitMs, bugsPerBatch: 1 });
  assert.equal(code, 0);
  assert.ok(jobs.length > 0 && jobs.every(({ outcome }) => outcome !== null && outcome !== 'needs-human'));
  const [wait] = ofKind(events, 'wait');
  assert.equal(dataOf(wait)['why'], 'quota');
  const [, second] = ofKind(events, 'survey-finished');
  const [, retry] = ofKind(events, 'tirion');
  assert.ok(wait && second && retry && wait.id < second.id && second.id < retry.id, 'the second survey fits in the wait');
  assert.equal(dataOf(retry)['attempt'], 1);
});

test('a function that is too complex, a bad setting and a second crew', async (t) => {
  const message = 'Refactor this function to reduce its Cognitive Complexity from 99 to the 15 allowed.';
  const town = await buildTown(t, { openIssues: [{ ...NAMING, message }] });
  const { events, jobs } = await workShift(town, ({ kind }) => kind === 'plan');
  assert.deepEqual(jobs.map(({ kind, outcome }) => [kind, outcome]).sort(), [['renovate', 'needs-human'], ['wire', null], ['wire', null]]);
  assert.equal(ofKind(events, 'breaker').length, 0);
  assert.match(readFileSync(join(town.runDir, 'morning.html'), 'utf8'), /The complexity of isSmall\(\) is 99/);

  const other = { ...town, runDir: join(town.directory, 'runs', 'other') };
  const missing = await workShift(other, isIdle, {}, ['--files', 'lib/nothing.js']);
  assert.equal(missing.code, 3);
  assert.ok(missing.events.some((event) => event.message.includes('names lib/nothing.js')));

  // The watchman keeps the ledger open all night, which is no second crew.
  const ledger = new Ledger(join(other.runDir, 'ledger.db'));
  const unlock = lockOut(other.runDir);
  assert.ok(unlock);
  assert.equal((await workShift(other, isIdle)).code, 3);
  assert.equal(ledger.boots().length, 1);
  unlock();
  ledger.close();
});

test('a rehearsal with one file clocks out in time and writes its report', async (t) => {
  const town = await buildTown(t, {}, { more: true });
  const started = Date.now();
  const { code, events, jobs } = await workShift(town, () => false, {}, ['--files', MORE, '--hours', '0.006']);
  assert.equal(code, 0);
  assert.ok(Date.now() - started < 60_000);
  assert.deepEqual(jobs.map(({ payload }) => (payload as JobPayload).file), [MORE]);
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'time');
  assert.ok(existsSync(join(town.runDir, 'morning.md')));
  const again = await workShift(town, () => false);
  assert.deepEqual([again.code, again.boots.length], [0, 2], 'a night that is over stays over');
});

/** Starts `night` from a directory of its own, as a human would, with the stand-ins in front of the real programs. */
function startNight(t: TestContext, town: Town, ...flags: string[]) {
  const env = {
    ...process.env,
    PATH: `${town.bin}:${process.env['PATH']}`,
    SONAR_HOST_URL: town.sonarUrl,
    SONAR_PROJECT: PROJECT,
  };
  const args = [CLI, 'night', '--run-dir', town.runDir, ...flagsOf(town), ...flags];
  const night = spawn(process.execPath, args, { cwd: town.directory, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [night.stdout, night.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
  t.after(() => {
    night.kill('SIGKILL');
    const pid = existsSync(join(town.runDir, 'ledger.db')) ? readNight(town).boots.at(-1)?.pid : undefined;
    if (night.exitCode === null && pid !== undefined) process.kill(pid, 'SIGKILL');
  });
  return { night, ended: once(night, 'exit') as Promise<[number | null]>, output: () => output };
}

test('the real watchman restarts a crew that was killed in a job, which goes on where it was', async (t) => {
  const town = await buildTown(t);
  const { night, ended, output } = startNight(t, town);
  const until = async (isThere: (events: readonly LedgerEvent[]) => boolean): Promise<void> => {
    while (!existsSync(join(town.runDir, 'events.jsonl')) || !isThere(readNight(town).events)) {
      assert.equal(night.exitCode, null, output());
      await sleep(50);
    }
  };
  await until((events) => events.some((event) => event.kind === 'step-started' && dataOf(event)['step'] === 'prove'));
  process.kill(readNight(town).boots.at(-1)?.pid ?? 0, 'SIGKILL');
  await until((events) => events.some(isIdle));
  night.kill('SIGTERM');
  assert.deepEqual(await ended, [0, null], output());

  const { events, jobs, boots } = readNight(town);
  assert.deepEqual(boots.map(({ kind }) => kind), ['clock-in', 'restart']);
  const { cause, step, number, of } = dataOf(ofKind(events, 'restart')[0]);
  assert.deepEqual({ cause, step, number, of }, { cause: 'crash', step: 'prove', number: 3, of: 7 });
  assert.match(output(), /picked up again at step 3 of 7/);
  assert.doesNotMatch(output(), /OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT/);
  assert.ok(jobs.every(({ outcome }) => outcome === 'merged' || outcome === 'harmless'));
  const finished = ofKind(events, 'step-finished').map((event) => `${event.job} ${String(dataOf(event)['step'])}`);
  assert.equal(new Set(finished).size, finished.length, 'no finished step ran twice');
  assert.equal(ofKind(events, 'survey-started').length, 1, 'the survey is not made again');
  assert.equal(ofKind(events, 'clock-in').length, 1);
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'stopped');
  assert.ok(existsSync(join(town.runDir, 'morning.html')));
});

test('the shift ends at the earlier of its two limits', () => {
  const start = new Date(2026, 11, 22, 22, 30);
  const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime();
  assert.equal(endOfShift(start, { hours: 8, until: undefined }), at(23, 6, 30));
  assert.equal(endOfShift(start, { hours: 8, until: '06:00' }), at(23, 6));
  assert.equal(endOfShift(start, { hours: 1, until: '06:00' }), at(22, 23, 30));
  assert.equal(endOfShift(start, { hours: undefined, until: '23:00' }), at(22, 23));
  assert.equal(endOfShift(start, { hours: undefined, until: '22:30' }), at(23, 22, 30));
});

test('a lease that runs out is taken again, and one of an unknown holder is waited for', async (t) => {
  // The clock is a mock, so a busy machine cannot make a lease run out, and no timer outlives the test.
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.UTC(2026, 11, 22) });
  const queue = createWorkQueue({ filePath: join(temporaryDirectory(t), 'queue.jsonl'), leaseVisibilityMs: 20_000 });
  const stop = new AbortController();
  enqueue(queue, { id: 'job-1', kind: 'wire' });
  const holder = (): string | undefined => queue.listEvents().findLast(({ type }) => type === 'leased')?.workerId;
  const leases = (): number => queue.listEvents().filter(({ type }) => type === 'leased').length;
  queue.lease('unknown', { tenantId: 'night', idempotencyKey: 'job-1' });

  let lost = 0;
  const next = new JobLease(queue, 'job-1', 2, () => (lost += 1));
  const asked = t.mock.method(queue, 'lease').mock;
  const taking = next.take(5000, stop.signal);
  while (holder() === 'unknown' && asked.callCount() < 2) await sleep(20);
  assert.equal(holder(), 'unknown');
  t.mock.timers.setTime(Date.now() + 20_001);
  await taking;
  assert.equal(holder(), 'boot-2');

  // One long tick would show every timer the time at its end.
  for (let step = 0; step < 12; step += 1) t.mock.timers.tick(5000);
  assert.deepEqual([lost, leases()], [0, 2], 'it is renewed in time');
  // While the computer sleeps the clock goes on and no timer fires.
  t.mock.timers.setTime(Date.now() + 3_600_000);
  t.mock.timers.tick(5000);
  assert.deepEqual([lost, leases(), holder()], [1, 3, 'boot-2']);
  next.complete();
  assert.equal(queue.getLiveByIdempotencyKey('job-1', 'night')?.state, 'done');
});

test('a job that an earlier boot still holds is taken over at once, and no other', async (t) => {
  // The clock stands still, so no lease runs out.
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.UTC(2026, 11, 22) });
  const filePath = join(temporaryDirectory(t), 'queue.jsonl');
  const openQueue = () => createWorkQueue({ filePath, leaseVisibilityMs: 20_000 });
  enqueue(openQueue(), { id: 'job-1', kind: 'wire' });
  // A crew that is told to stop gives up instead of waiting.
  const noWaiting = AbortSignal.abort();
  const take = async (boot: number): Promise<JobLease> => {
    const lease = new JobLease(openQueue(), 'job-1', boot, () => undefined);
    await lease.take(5000, noWaiting);
    return lease;
  };
  await take(1);
  await assert.rejects(take(1), { name: 'ShiftOver' }, 'the same boot');
  const second = await take(2);
  await assert.rejects(take(1), { name: 'ShiftOver' }, 'a later boot');
  assert.deepEqual(openQueue().listEvents().map(({ type, workerId }) => workerId ?? type), [
    'enqueued',
    'boot-1',
    'rescheduled',
    'boot-2',
  ]);
  second.complete();
  assert.equal(openQueue().getLiveByIdempotencyKey('job-1', 'night')?.state, 'done');
});

test('only one crew at a time gets into a directory', (t) => {
  const directory = temporaryDirectory(t);
  const unlock = lockOut(directory);
  assert.ok(unlock);
  assert.equal(lockOut(directory), undefined);
  unlock();
  const again = lockOut(directory);
  assert.ok(again);
  again();
});
