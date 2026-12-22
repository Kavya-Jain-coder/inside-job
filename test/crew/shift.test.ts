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
import { runCrew } from '../../src/crew/shift.ts';
import type { CrewOptions } from '../../src/crew/shift.ts';
import { Ledger } from '../../src/ledger.ts';
import type { Job, LedgerEvent } from '../../src/ledger.ts';
import { nightFacts } from '../../src/report/facts.ts';
import { temporaryDirectory } from '../helpers.ts';
import type { Moment, ShiftOrder } from './shift-process.ts';
import { MORE, PROJECT, RULES, TOWN_TESTS, buildTown, git } from './town.ts';
import type { OpenIssue, Script, Town } from './town.ts';

/** Every test here starts processes, so a hang has to fail. */
const TEST_LIMIT_MS = 240_000;

function test(name: string, body: (t: TestContext) => Promise<void> | void): void {
  void nodeTest(name, { timeout: TEST_LIMIT_MS }, body);
}

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const SHIFT_PROCESS = fileURLToPath(new URL('shift-process.ts', import.meta.url));
const NAMING: OpenIssue = { key: 'issue-1', rule: 'javascript:S117', message: 'Rename this.', line: 3, until: '(number)' };
const BRACES: OpenIssue = { key: 'issue-2', rule: 'javascript:S121', message: 'Add braces.', line: 4, until: '{ return false; }' };

function flagsOf(town: Town): string[] {
  const { target, nightDir, repo } = town;
  return ['--target', target, '--night-dir', nightDir, '--repo', repo, '--test-command', TOWN_TESTS.join(' '), '--gate-wait-minutes', '0.5'];
}

function readNight(town: Town) {
  const ledger = new Ledger(join(town.runDir, 'ledger.db'));
  const read = { events: ledger.events(), jobs: ledger.jobs(), boots: ledger.boots(), breakIns: ledger.breakIns(), facts: nightFacts(ledger) };
  ledger.close();
  return read;
}

const dataOf = (event: LedgerEvent | undefined): Record<string, unknown> => (event?.data ?? {}) as Record<string, unknown>;
const ofKind = (events: readonly LedgerEvent[], kind: string): LedgerEvent[] => events.filter((event) => event.kind === kind);

const environmentOf = ({ sonarUrl }: Town) => ({ SONAR_HOST_URL: sonarUrl, SONAR_PROJECT: PROJECT });

const optionsFor = ({ bin }: Town): CrewOptions => ({ tirion: join(bin, 'tirion'), gh: join(bin, 'gh'), firstWaitMs: 50, pollMs: 10 });

/** Works a shift in a process of its own until it is killed at that moment. */
async function workUntilKilled(t: TestContext, town: Town, moment: Moment, options: CrewOptions = {}, flags: readonly string[] = []): Promise<void> {
  const order: ShiftOrder = {
    moment,
    flags: ['--run-dir', town.runDir, ...flagsOf(town), ...flags],
    environment: environmentOf(town),
    options: { ...optionsFor(town), ...options },
  };
  const crew = spawn(process.execPath, [SHIFT_PROCESS, JSON.stringify(order)], { stdio: ['ignore', 'ignore', 'inherit'] });
  t.after(() => crew.kill('SIGKILL'));
  assert.deepEqual(await once(crew, 'exit'), [null, 'SIGKILL']);
}

/** Works a shift in this process, and ends it when a line for which `isEnough` holds is in the log. */
async function workShift(
  town: Town,
  isEnough: (event: LedgerEvent) => boolean,
  options: CrewOptions = {},
  flags: readonly string[] = [],
) {
  const { runDir } = town;
  const config = loadConfig(['--run-dir', runDir, ...flagsOf(town), ...flags], environmentOf(town));
  const stop = new AbortController();
  const crew = runCrew(config, stop.signal, { ...optionsFor(town), ...options });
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
  const { code, events, jobs, facts } = await workShift(town, isIdle);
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
    // The second opinions, on the three harmless bugs of the new line and on those of `clamp`.
    'wire isSmall in lib/rules.js: harmless',
    'wire clamp in lib/rules.js: harmless',
  ]);
  // Both jobs for `isSmall` put their alarms in one file.
  const alarms = git(town.remote, 'ls-tree', '--name-only', 'main', 'test/').split('\n').filter((file) => file.includes('alarm.'));
  assert.deepEqual(alarms, ['test/alarm.more.isBig.js', 'test/alarm.rules.isSmall.js']);
  assert.equal(town.merged('test/alarm.rules.isSmall.js').match(/^\/\/ Written on launch \d+ by a stand-in for wire-isSmall/gm)?.length, 2);
  assert.match(town.merged(RULES), /if \(number > 1000\) \{ return false; \}\n {2}return number < 10;/);
  assert.deepEqual(ofKind(events, 'harmless').map((event) => dataOf(event)['opinion'] ?? 1), [1, 1, 1, 1, 1, 2, 2, 2, 2, 2]);
  assert.ok(town.github().pulls.some(({ body }) => /^- `lib\/rules\.js:4` `return false;` was left out: both sides/m.test(body)));
  assert.ok(!events.some(({ message }) => message.includes('cannot be found')));

  // The second renovation is judged by the bugs of the new code.
  const renovations = jobs.filter(({ kind }) => kind === 'renovate').map(({ payload }) => payload as JobPayload);
  assert.deepEqual(renovations.map(({ bugs, harmless }) => [bugs.length, harmless.length]), [[3, 0], [8, 0]]);

  const surveys = ofKind(events, 'survey-started').map((event) => dataOf(event)['last']);
  assert.deepEqual(surveys, [undefined, true], 'a look at one function is not a survey of the file');
  assert.deepEqual(ofKind(events, 'look-finished').map((event) => dataOf(event)['function']), ['isSmall', 'isSmall']);
  assert.deepEqual(ofKind(events, 'last-look').map(dataOf), [{ jobs: [] }]);
  // Only the bugs called harmless are left.
  assert.deepEqual([facts.bugs.missedBefore, facts.bugs.missedNow], [{ known: true, value: 6 }, { known: true, value: 5 }]);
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

/** Five jobs: `isBig`, `isOld` and `isZero` in files of their own, and then `isSmall` and `clamp`. */
async function buildLargeTown(t: TestContext, script: Script): Promise<Town> {
  const town = await buildTown(t, script, { more: true });
  writeFileSync(join(town.target, 'lib/third.js'), 'exports.isOld = function isOld(n) {\n  return n > 60;\n};\n');
  writeFileSync(join(town.target, 'lib/zero.js'), 'exports.isZero = function isZero(n) {\n  return n > 0;\n};\n');
  git(town.target, 'add', '--all');
  git(town.target, 'commit', '--quiet', '--message=More');
  git(town.target, 'push', '--quiet', 'origin', 'main');
  return town;
}

/** Three tries for each job that fails. */
const lazyFor = (jobs: number) => Array.from({ length: 3 * jobs }, () => 'lazy' as const);
const timeOf = (event: LedgerEvent | undefined): number => Date.parse(event?.time ?? '');

test('three failed jobs in a row lead to a rest, a fourth to a longer one, and a good job closes the breaker', async (t) => {
  const town = await buildLargeTown(t, { locksmith: [...lazyFor(4), 'good'] });
  const { code, events, jobs } = await workShift(town, isIdle, { restMs: 300 });
  assert.equal(code, 0);
  assert.deepEqual(jobs.slice(0, 5).map(({ outcome }) => outcome), [...Array.from({ length: 4 }, () => 'needs-human'), 'harmless']);
  const rests = ofKind(events, 'breaker');
  assert.deepEqual(rests.map(dataOf), [{ failures: 3, ms: 300 }, { failures: 4, ms: 600 }]);
  const starts = ofKind(events, 'job-started');
  assert.ok(timeOf(starts[3]) - timeOf(rests[0]) >= 300);
  assert.ok(timeOf(starts[4]) - timeOf(rests[1]) >= 600);
  // The jobs that failed stay with the human, and the last look makes no new ones of them.
  assert.deepEqual(ofKind(events, 'last-look').map(dataOf), [{ jobs: [] }]);
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'stopped');
  const page = readFileSync(join(town.runDir, 'morning.html'), 'utf8');
  assert.match(page, /3 jobs in a row had failed, so the crew rested for under a minute\. All of them stopped at the step “prove”\./);
});

test('a crew that is killed during a rest finishes that rest and takes no second one', async (t) => {
  const town = await buildLargeTown(t, { locksmith: ['lazy'] });
  const options = { restMs: 6000 };
  await workUntilKilled(t, town, 'rest', options);
  let started = 0;
  const { events } = await workShift(town, ({ kind, id }) => {
    if (kind === 'restart') started = id;
    return kind === 'job-started' && started > 0 && id > started;
  }, options);
  const [rest, ...others] = ofKind(events, 'breaker');
  assert.deepEqual([dataOf(rest), others], [{ failures: 3, ms: 6000 }, []]);
  const next = ofKind(events, 'job-started')[3];
  assert.ok(timeOf(next) - timeOf(rest) >= 6000);
  assert.ok(ofKind(events, 'restart').length === 1 && (next?.id ?? 0) > (ofKind(events, 'restart')[0]?.id ?? 0));
});

test('a shift that ends during a rest says so, and takes its last look all the same', async (t) => {
  const town = await buildLargeTown(t, { locksmith: ['lazy'] });
  // One bad job after another until the time is up, whatever the speed of this machine.
  const { code, events, facts } = await workShift(town, () => false, { restMs: 3_600_000, lookMarginMs: 5000 }, ['--hours', '0.012']);
  assert.equal(code, 0);
  const [rest] = ofKind(events, 'breaker');
  const [out] = ofKind(events, 'clock-out');
  assert.equal(dataOf(out)['reason'], 'breaker');
  assert.ok(Number(dataOf(rest)['ms']) < 0.012 * 3_600_000, 'a rest never goes past the end of the shift');
  assert.ok((ofKind(events, 'last-look')[0]?.id ?? 0) > (rest?.id ?? Infinity));
  assert.deepEqual(facts.rests.map(({ failures }) => failures), [3]);
  assert.equal((await workShift(town, () => false)).code, 0, 'a night that is over stays over');
});

test('the last look finds an alarm that got lost, and the hole is closed again', async (t) => {
  const loses = { pull: 2, file: 'test/alarm.more.isBig.js' };
  const town = await buildTown(t, { loses }, { more: true });
  const { events, jobs, facts } = await workShift(town, isIdle);
  assert.deepEqual(inShort(jobs, events), [
    'wire isBig in lib/more.js: merged',
    'wire isSmall in lib/rules.js: merged',
    'wire clamp in lib/rules.js: harmless',
    'wire clamp in lib/rules.js: harmless',
    'wire isBig in lib/more.js: merged',
  ]);
  assert.equal((dataOf(ofKind(events, 'last-look')[0])['jobs'] as string[]).length, 1);
  assert.match(town.merged(loses.file), /isBig/);
  assert.deepEqual(facts.bugs.missedNow, { known: true, value: 2 });
  assert.ok(facts.lastLook !== null && 'at' in facts.lastLook);
  assert.match(readFileSync(join(town.runDir, 'morning.html'), 'utf8'), /comes from the last look at every file/);
});

test('the last look is taken in time while a job waits for quota all night', async (t) => {
  const town = await buildTown(t, { locksmith: ['quota'] });
  const options = { firstWaitMs: 1000, lookMarginMs: 5000 };
  const { code, events, jobs, facts } = await workShift(town, () => false, options, ['--hours', '0.006']);
  assert.equal(code, 0);
  const [look] = ofKind(events, 'last-look');
  const [out] = ofKind(events, 'clock-out');
  const planned = jobs.filter(({ id }) => (dataOf(look)['jobs'] as string[]).includes(id));
  const names = planned.map(({ payload }) => (payload as JobPayload).function);
  assert.deepEqual(names, ['clamp'], 'the holes of the job that waits get no second job');
  assert.ok(timeOf(out) - timeOf(look) >= 3000);
  assert.equal(dataOf(out)['reason'], 'time');
  assert.equal(facts.jobs[0]?.outcome, 'unfinished');
});

test('a second opinion proves one reason wrong and agrees with the other', async (t) => {
  const town = await buildTown(t, { locksmith: ['shy', 'good'] });
  const { events, jobs, facts } = await workShift(town, isIdle, {}, ['--second-model', 'strong-1']);
  assert.deepEqual(inShort(jobs, events), [
    'wire isSmall in lib/rules.js: harmless',
    'wire clamp in lib/rules.js: harmless',
    'wire isSmall in lib/rules.js: merged',
    'wire clamp in lib/rules.js: harmless',
  ]);
  const launches = town.launches();
  assert.deepEqual(launches.map(({ model }) => model), [null, null, 'strong-1', 'strong-1']);
  assert.match(launches[2]?.task ?? '', /This is the second opinion[\s\S]*nobody would ask about ten/);
  assert.doesNotMatch(launches[0]?.task ?? '', /second opinion/);

  assert.deepEqual(facts.holes.slice(0, 4).map(({ function: name, opinions, alarm }) => [name, opinions, alarm !== null]).sort(), [
    ['clamp', 2, false],
    ['clamp', 2, false],
    ['isSmall', 1, true],
    ['isSmall', 1, true],
  ]);
  const [pull] = town.github().pulls;
  assert.equal(pull?.title, 'Catch 2 bugs the tests missed in isSmall() near line 4');
  assert.match(pull?.body ?? '', /Asked for a second opinion, it found an input/);
  const page = readFileSync(join(town.runDir, 'morning.html'), 'utf8');
  assert.match(page, /after a second opinion on a first/);
  assert.match(page, /Check 2 bugs that Tirion calls harmless<\/strong> .* it called all of them harmless again/);
});

test('a crew that is killed during a look at a renovated function carries on with that look', async (t) => {
  const town = await buildTown(t, { openIssues: [NAMING], renovator: ['grows'] });
  await workUntilKilled(t, town, 'look');
  assert.equal(ofKind(readNight(town).events, 'look-finished').length, 0);
  const { code, events, jobs, facts } = await workShift(town, isIdle);
  assert.equal(code, 0);
  assert.deepEqual([ofKind(events, 'look-started').length, ofKind(events, 'look-finished').length], [2, 1]);
  const keys = ofKind(events, 'break-in').map((event) => dataOf(event)['key']);
  assert.equal(new Set(keys).size, keys.length, 'no break-in was made twice');
  assert.deepEqual(inShort(jobs, events).slice(0, 3), [
    'wire isSmall in lib/rules.js: merged',
    'renovate isSmall in lib/rules.js: merged',
    'wire isSmall in lib/rules.js: merged',
  ]);
  assert.deepEqual(facts.repeated.finished, []);
});

test('a crew that is killed while it writes the report writes it again, and does nothing else', async (t) => {
  const town = await buildTown(t);
  await workUntilKilled(t, town, 'report', {}, ['--hours', '0.003']);
  const files = (): string[] => readdirSync(town.runDir).filter((name) => /^(?:morning|bulletin)/.test(name)).sort();
  assert.deepEqual(files(), ['morning.html', 'morning.md.draft']);
  const before = readNight(town).events.length;
  const { code, events } = await workShift(town, () => false);
  assert.equal(code, 0);
  assert.equal(events.length, before);
  assert.deepEqual(files(), ['bulletin.txt', 'morning.html', 'morning.md']);
});

test('a lost connection at clock-in is waited out', async (t) => {
  const town = await buildTown(t);
  town.setGitHub({ outages: 2 });
  const { code, events } = await workShift(town, ({ kind }) => kind === 'clock-in');
  assert.equal(code, 0);
  const kinds = events.map(({ kind }) => kind).filter((kind) => kind === 'wait' || kind === 'clock-in');
  assert.deepEqual(kinds, ['wait', 'wait', 'clock-in']);
  assert.deepEqual(ofKind(events, 'wait').map((event) => dataOf(event)['why']), ['connection', 'connection']);
});

test('a crew removes the git locks of an earlier boot before it touches its clone', async (t) => {
  const town = await buildTown(t);
  const isClockIn = ({ kind }: LedgerEvent): boolean => kind === 'clock-in';
  await workShift(town, isClockIn);
  const lock = join(town.nightDir, 'house', '.git', 'index.lock');
  writeFileSync(lock, '');
  const { code, events } = await workShift({ ...town, runDir: join(town.directory, 'runs', 'next') }, isClockIn);
  assert.equal(code, 0);
  assert.ok(!existsSync(lock));
  assert.ok(events.some(({ message }) => message.endsWith('left behind: .git/index.lock')));
});

test('the Burglar surveys the next file while Tirion is out of quota', async (t) => {
  const town = await buildTown(t, { locksmith: ['quota', 'good'] }, { more: true });
  const { code, events, jobs } = await workShift(town, isIdle, { firstWaitMs: 8000, bugsPerBatch: 1 });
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
  const { code, events, jobs, facts } = await workShift(town, () => false, {}, ['--files', MORE, '--hours', '0.006']);
  assert.equal(code, 0);
  assert.ok(Date.now() - started < 60_000);
  assert.deepEqual(jobs.map(({ payload }) => (payload as JobPayload).file), [MORE]);
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'time');
  assert.deepEqual(facts.lastLook, { skipped: 'the shift is too short for one' });
  assert.equal(ofKind(events, 'survey-started').length, 1);
  assert.match(readFileSync(join(town.runDir, 'morning.html'), 'utf8'), /There was no last look at every file, because the shift is too short/);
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
  const surveys = ofKind(events, 'survey-started').map((event) => dataOf(event)['last']);
  assert.deepEqual(surveys, [undefined, true], 'the first survey is not made again');
  assert.equal(ofKind(events, 'clock-in').length, 1);
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'stopped');
  assert.ok(existsSync(join(town.runDir, 'morning.html')));
});

test('a lease that runs out is taken again, and one of a dead crew is waited for', async (t) => {
  // The clock is a mock, so a busy machine cannot make a lease run out, and no timer outlives the test.
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.UTC(2026, 11, 22) });
  const queue = createWorkQueue({ filePath: join(temporaryDirectory(t), 'queue.jsonl'), leaseVisibilityMs: 20_000 });
  const stop = new AbortController();
  enqueue(queue, { id: 'job-1', kind: 'wire' });
  const holder = (): string | undefined => queue.listEvents().findLast(({ type }) => type === 'leased')?.workerId;
  const leases = (): number => queue.listEvents().filter(({ type }) => type === 'leased').length;
  const dead = new JobLease(queue, 'job-1', 'dead', () => undefined);
  await dead.take(1_000_000, stop.signal);

  let lost = 0;
  const next = new JobLease(queue, 'job-1', 'next', () => (lost += 1));
  const taking = next.take(5000, stop.signal);
  await sleep(300);
  assert.equal(holder(), 'dead');
  t.mock.timers.setTime(Date.now() + 20_001);
  await taking;
  assert.equal(holder(), 'next');

  // One long tick would show every timer the time at its end.
  for (let step = 0; step < 12; step += 1) t.mock.timers.tick(5000);
  assert.deepEqual([lost, leases()], [0, 2], 'it is renewed in time');
  // While the computer sleeps the clock goes on and no timer fires.
  t.mock.timers.setTime(Date.now() + 3_600_000);
  t.mock.timers.tick(5000);
  assert.deepEqual([lost, leases(), holder()], [1, 3, 'next']);
  next.complete();
  assert.equal(queue.getLiveByIdempotencyKey('job-1', 'night')?.state, 'done');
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
