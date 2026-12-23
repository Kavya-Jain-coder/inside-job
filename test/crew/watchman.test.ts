import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { RESTART_CAUSE_VARIABLE, watchNight } from '../../src/crew/watchman.ts';
import type { WatchOptions } from '../../src/crew/watchman.ts';
import { Ledger } from '../../src/ledger.ts';
import type { LedgerEvent } from '../../src/ledger.ts';
import { EVENTS_FILE, READABLE_FILE, openLog } from '../../src/log.ts';
import type { LogData } from '../../src/log.ts';
import { temporaryDirectory } from '../helpers.ts';

const NIGHTFALL = new Date(2026, 11, 22, 22, 0, 0);
const source = (file: string): string => JSON.stringify(new URL(`../../src/${file}`, import.meta.url).href);

/**
 * A stand-in for the crew. STAND_IN_PLAN has one word for each launch: an exit code, `job` to work on a job
 * until it is told to stop, or `survey` to do the same without a job.
 */
const STAND_IN_CREW = `
import { writeSync } from 'node:fs';
import { Ledger } from ${source('ledger.ts')};
import { openLog } from ${source('log.ts')};
const args = process.argv.slice(2);
const directory = args[args.indexOf('--run-dir') + 1];
const ledger = new Ledger(directory + '/ledger.db');
const earlier = ledger.boots().length;
const boot = ledger.recordBoot(earlier === 0 ? 'clock-in' : 'restart');
const log = openLog(ledger, directory);
const cause = process.env.${RESTART_CAUSE_VARIABLE} ?? 'crash';
log('crew', 'stand-in crew, launch ' + boot, { kind: earlier === 0 ? 'clock-in' : 'restart', cause, args });
writeSync(1, 'printed by the stand-in crew\\n');
writeSync(2, '2026-12-22 22:00:00  crew       a log line that the crew prints as well\\n');
const step = process.env.STAND_IN_PLAN.split(',')[earlier];
if (step === 'job' || step === 'survey') {
  process.on('SIGTERM', () => setTimeout(() => {
    log('crew', 'finished the step', { kind: 'clock-out', reason: 'stopped' });
    process.exit(0);
  }, 150));
  if (step === 'job') log('crew', 'working', { kind: earlier === 0 ? 'job-started' : 'step-started', job: 'job-1' });
  else log('burglar', 'surveying', { kind: 'survey-started' });
  setInterval(() => {}, 1000);
} else {
  process.exit(Number(step));
}
`;

function standInCrew(t: TestContext) {
  const parent = temporaryDirectory(t);
  const script = join(parent, 'stand-in-crew.mjs');
  const runs = join(parent, 'runs');
  writeFileSync(script, STAND_IN_CREW);
  mkdirSync(runs);
  const environment = (plan: string) => ({ ...process.env, STAND_IN_PLAN: plan });
  let shown = '';

  const read = <T>(night: string, look: (ledger: Ledger) => T): T => {
    const ledger = new Ledger(join(runs, night, 'ledger.db'));
    try {
      return look(ledger);
    } finally {
      ledger.close();
    }
  };
  return {
    runs,
    script,
    environment,
    shown: () => shown,
    nights: () => readdirSync(runs).sort(),
    boots: (night = '2026-12-22-1') => read(night, (ledger) => ledger.boots()),
    events: (night = '2026-12-22-1') => read(night, (ledger) => ledger.events()),
    /** Writes a line as the crew of the first night. */
    log: (message: string, data: LogData) =>
      read('2026-12-22-1', (ledger) => openLog(ledger, join(runs, '2026-12-22-1'))('crew', message, data)),
    /** Runs the watchman with a crew that follows the plan. */
    watch(plan: string, changes: Partial<WatchOptions> = {}): Promise<number> {
      return watchNight({
        config: { runDir: undefined, drillAt: undefined },
        args: [],
        signal: new AbortController().signal,
        runs,
        crew: [process.execPath, script],
        env: environment(plan),
        screen: { write: (text) => (shown += text) },
        pollMs: 20,
        now: () => NIGHTFALL,
        ...changes,
      });
    },
    /** Waits until the night has an event like this. */
    async until(found: (event: LedgerEvent) => boolean, night = '2026-12-22-1'): Promise<void> {
      for (let waited = 0; waited < 10_000; waited += 25) {
        if (this.nights().includes(night) && this.events(night).some(found)) return;
        await sleep(25);
      }
      assert.fail(`The event never came. The screen shows:\n${shown}`);
    },
    /**
     * Waits until the watchman shows, once more than `before`, that the crew is at work. It decides about a drill
     * right after that, before a test can go on.
     */
    async untilWatched(before = 0): Promise<void> {
      while (timesAtWork(shown) <= before) await sleep(10);
    },
  };
}

/** A wait for a drill that never comes has to fail. */
const LIMIT = { timeout: 240_000 };

const timesAtWork = (shown: string): number => shown.match(/ (?:working|surveying)$/gm)?.length ?? 0;
const working = (event: LedgerEvent): boolean => event.job === 'job-1';
const isDrill = (event: LedgerEvent): boolean => event.kind === 'drill';
const kinds = (events: readonly LedgerEvent[]): string[] => events.map((event) => event.kind);
const launches = (events: readonly LedgerEvent[]) =>
  events.filter((event) => event.kind === 'clock-in' || event.kind === 'restart').map((event) => event.data);
const lastMessage = (events: readonly LedgerEvent[]): string => events.at(-1)?.message ?? '';

test('a killed crew is started again, with the same flags', async (t) => {
  const night = standInCrew(t);
  const watching = night.watch('job,0', { args: ['--hours', '3'] });
  await night.until(working);
  process.kill(night.boots()[0]?.pid ?? assert.fail('no crew'), 'SIGKILL');
  assert.equal(await watching, 0);

  assert.equal(night.boots().length, 2);
  const args = ['--run-dir', join(night.runs, '2026-12-22-1'), '--hours', '3'];
  assert.deepEqual(launches(night.events()), [{ cause: 'crash', args }, { cause: 'crash', args }]);
  assert.match(night.shown(), /The crew died from SIGKILL\. Starting it again\./);
});

test('five quick deaths stop the crew, and the log says why', async (t) => {
  const night = standInCrew(t);
  assert.equal(await night.watch('1,1,1,1,1,0'), 1);
  assert.equal(night.boots().length, 5);
  assert.match(lastMessage(night.events()), /died with exit code 1, for the 5th time within ten minutes/);
});

test('deaths that are far apart do not stop the crew', async (t) => {
  const night = standInCrew(t);
  // Three minutes pass with every launch, so no ten minutes hold five deaths.
  const now = (): Date => new Date(NIGHTFALL.getTime() + (night.nights().length && night.boots().length) * 180_000);
  assert.equal(await night.watch('1,1,1,1,1,1,0', { now }), 0);
  assert.equal(night.boots().length, 7);
});

test('a crew that cannot be started counts as dead', async (t) => {
  const night = standInCrew(t);
  assert.equal(await night.watch('', { crew: [join(night.runs, 'no-such-program')] }), 1);
  assert.match(lastMessage(night.events()), /died before it started \(.*ENOENT\)/);
});

test('exit codes 0 and 3 are final', async (t) => {
  for (const code of [0, 3]) {
    const night = standInCrew(t);
    assert.equal(await night.watch(`${code},0`), code);
    assert.equal(night.boots().length, 1);
  }
});

test('the drill happens once, also when the watchman is started again', LIMIT, async (t) => {
  const night = standInCrew(t);
  const config = { runDir: undefined, drillAt: '22:00' };
  assert.equal(await night.watch('job,3', { config }), 3);
  const first = night.events();
  assert.deepEqual(kinds(first).filter((kind) => kind !== 'note'), ['clock-in', 'job-started', 'drill', 'restart']);
  const drill = first.find((event) => event.kind === 'drill');
  assert.equal(drill?.job, 'job-1');
  assert.deepEqual(drill?.data, { boot: 1 });
  assert.deepEqual(launches(first).map((data) => (data as { cause: string }).cause), ['crash', 'drill']);

  const stop = new AbortController();
  t.after(() => stop.abort());
  const before = timesAtWork(night.shown());
  const again = night.watch('job,3,job,job', { config, signal: stop.signal });
  await night.untilWatched(before);
  stop.abort();
  assert.equal(await again, 0);
  const all = night.events();
  assert.equal(kinds(all).filter((kind) => kind === 'drill').length, 1);
  assert.equal((launches(all)[2] as { cause: string }).cause, 'crash');
});

test('a drill waits for its time and for a job', LIMIT, async (t) => {
  const cases = [
    { plan: 'survey,0', drillAt: '22:00', comesAt: NIGHTFALL },
    { plan: 'job,0', drillAt: '22:01', comesAt: new Date(2026, 11, 22, 22, 1) },
    { plan: 'job,0', drillAt: '21:59', comesAt: new Date(2026, 11, 23, 21, 59) },
  ];
  for (const { plan, drillAt, comesAt } of cases) {
    const night = standInCrew(t);
    const stop = new AbortController();
    t.after(() => stop.abort());
    let now = NIGHTFALL;
    const config = { runDir: undefined, drillAt };
    const watching = night.watch(plan, { config, signal: stop.signal, now: () => now });
    await night.untilWatched();
    assert.ok(!night.events().some(isDrill), `${plan} at ${drillAt} is too early`);

    now = comesAt;
    if (plan === 'survey,0') night.log('working', { kind: 'job-started', job: 'job-1' });
    assert.equal(await watching, 0, `${plan} at ${drillAt}`);
    assert.equal(night.events().filter(isDrill).length, 1, `${plan} at ${drillAt}`);
  }
});

test('a night without a clock-out is continued, and any other start is a new night', async (t) => {
  const night = standInCrew(t);
  assert.equal(await night.watch('3'), 3);
  assert.match(night.events()[0]?.message ?? '', /^Starting night 2026-12-22-1\.$/);

  const stop = new AbortController();
  const continued = night.watch('3,job', { signal: stop.signal });
  await night.until(working);
  stop.abort();
  assert.equal(await continued, 0);
  assert.deepEqual(night.nights(), ['2026-12-22-1']);
  assert.ok(night.events().some((event) => event.message.startsWith('Continuing night 2026-12-22-1')));

  assert.equal(await night.watch('0'), 0);
  assert.deepEqual(night.nights(), ['2026-12-22-1', '2026-12-22-2']);
});

test('the tenth night of a day is newer than the ninth', async (t) => {
  const night = standInCrew(t);
  for (const number of [9, 10]) {
    const ledger = new Ledger(join(night.runs, `2026-12-22-${number}`, 'ledger.db'));
    openLog(ledger, join(night.runs, `2026-12-22-${number}`))('crew', 'done', { kind: 'clock-out', reason: 'time' });
    ledger.close();
  }
  await night.watch('0');
  assert.ok(night.nights().includes('2026-12-22-11'));
});

for (const log of [EVENTS_FILE, READABLE_FILE]) {
  test(`a night that was only published, with its ${log}, is over and stays as it is`, async (t) => {
    const night = standInCrew(t);
    const published = join(night.runs, '2026-12-22-3');
    const files = { [log]: 'A stand-in for a published log.\n', 'morning.md': 'A stand-in for a newspaper.\n' };
    mkdirSync(published);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(published, name), text);
    const filesNow = () => Object.fromEntries(readdirSync(published).map((name) => [name, readFileSync(join(published, name), 'utf8')]));

    const config = { runDir: published, drillAt: undefined };
    await assert.rejects(night.watch('0', { config }), { name: 'ConfigError', message: /^The night in .*2026-12-22-3 is over\. Leave out / });
    assert.deepEqual([night.nights(), filesNow()], [['2026-12-22-3'], files]);

    assert.equal(await night.watch('0'), 0);
    assert.deepEqual([night.nights(), filesNow()], [['2026-12-22-3', '2026-12-22-4'], files]);
    assert.match(night.events('2026-12-22-4')[0]?.message ?? '', /^Starting night 2026-12-22-4\.$/);
    assert.doesNotMatch(night.shown(), /2026-12-22-3/);
  });
}

test('a night that was killed before it had a ledger or a log is continued', async (t) => {
  const night = standInCrew(t);
  mkdirSync(join(night.runs, '2026-12-22-1'));
  assert.equal(await night.watch('0'), 0);
  assert.deepEqual(night.nights(), ['2026-12-22-1']);
  assert.match(night.events()[0]?.message ?? '', /^Continuing night 2026-12-22-1, /);
});

test('a newest night whose ledger is damaged does not keep the next one from starting', async (t) => {
  const night = standInCrew(t);
  mkdirSync(join(night.runs, '2026-12-22-1'));
  writeFileSync(join(night.runs, '2026-12-22-1', 'ledger.db'), 'This is no ledger. '.repeat(400));
  assert.equal(await night.watch('0'), 0);
  assert.deepEqual(night.nights(), ['2026-12-22-1', '2026-12-22-2']);
  assert.match(night.shown(), /^Starts a new night, because the ledger in .*2026-12-22-1 cannot be used: file is not a database$/m);
});

test('a given run directory is used, unless its night is over', async (t) => {
  const night = standInCrew(t);
  const config = { runDir: join(night.runs, 'mine'), drillAt: undefined };
  const stop = new AbortController();
  const watching = night.watch('job', { config, signal: stop.signal });
  await night.until(working, 'mine');
  stop.abort();
  assert.equal(await watching, 0);
  assert.deepEqual(night.nights(), ['mine']);
  await assert.rejects(night.watch('0', { config }), { name: 'ConfigError', message: /is over/ });
});

test('a stop signal reaches the crew, and the watchman waits for it', async (t) => {
  const night = standInCrew(t);
  const stop = new AbortController();
  const watching = night.watch('job,0', { signal: stop.signal });
  await night.until(working);
  stop.abort();
  assert.equal(await watching, 0);
  assert.equal(night.boots().length, 1);
  assert.equal(kinds(night.events()).at(-1), 'clock-out');
});

test('a crew that outlived its watchman is watched and stopped, not doubled', async (t) => {
  const night = standInCrew(t);
  const directory = join(night.runs, '2026-12-22-1');
  const args = [night.script, '--run-dir', directory];
  const orphan = spawn(process.execPath, args, { env: night.environment('job'), stdio: 'ignore' });
  t.after(() => orphan.kill('SIGKILL'));
  await night.until(working);

  const stop = new AbortController();
  const watching = night.watch('job', { signal: stop.signal, now: () => new Date() });
  await night.until((event) => /outlived the last watchman/.test(event.message));
  stop.abort();
  assert.equal(await watching, 0);
  assert.equal(night.boots().length, 1);
  assert.equal(kinds(night.events()).at(-1), 'clock-out');
});

test('one terminal shows the log and the words of the crew, each line once', async (t) => {
  const night = standInCrew(t);
  await night.watch('0');
  const lines = night.shown().trimEnd().split('\n');
  assert.equal(lines.filter((line) => line === 'printed by the stand-in crew').length, 1);
  assert.equal(lines.filter((line) => /^2026-\S+ \S+ {2}crew {7}stand-in crew, launch 1$/.test(line)).length, 1);
  assert.ok(!night.shown().includes('prints as well'));
  assert.ok(!night.shown().includes('\u001b'));
});

test('a terminal gets one colour per role, unless NO_COLOR is set', async (t) => {
  for (const noColour of ['', '1']) {
    const night = standInCrew(t);
    let shown = '';
    const stop = new AbortController();
    const watching = night.watch('survey', {
      signal: stop.signal,
      env: { ...night.environment('survey'), NO_COLOR: noColour },
      screen: { isTTY: true, write: (text) => (shown += text) },
    });
    await night.until((event) => event.role === 'burglar');
    stop.abort();
    await watching;
    const colours = shown.split('\n').map((line) => /^\u001b\[\d+m/.exec(line)?.[0]);
    const seen = new Set(colours.filter((colour) => colour !== undefined));
    assert.equal(seen.size, noColour === '' ? 2 : 0, shown);
  }
});
