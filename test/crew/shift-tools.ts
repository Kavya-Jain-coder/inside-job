import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as nodeTest } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../src/config.ts';
import type { JobPayload } from '../../src/crew/job.ts';
import { runCrew } from '../../src/crew/shift.ts';
import type { CrewOptions } from '../../src/crew/shift.ts';
import { Ledger } from '../../src/ledger.ts';
import type { Job, LedgerEvent } from '../../src/ledger.ts';
import { nightFacts } from '../../src/report/facts.ts';
import type { Moment, ShiftOrder } from './shift-process.ts';
import { PROJECT, TOWN_TESTS } from './town.ts';
import type { Town } from './town.ts';

/** What the tests of whole shifts share. They are in more than one file, because files run side by side. */

/** Every one of these tests starts processes, so a hang has to fail. */
const TEST_LIMIT_MS = 240_000;

export function test(name: string, body: (t: TestContext) => Promise<void> | void): void {
  void nodeTest(name, { timeout: TEST_LIMIT_MS }, body);
}

const SHIFT_PROCESS = fileURLToPath(new URL('shift-process.ts', import.meta.url));

export function flagsOf(town: Town): string[] {
  const { target, nightDir, repo } = town;
  return ['--target', target, '--night-dir', nightDir, '--repo', repo, '--test-command', TOWN_TESTS.join(' '), '--gate-wait-minutes', '0.5'];
}

export function readNight(town: Town) {
  const ledger = new Ledger(join(town.runDir, 'ledger.db'));
  const read = { events: ledger.events(), jobs: ledger.jobs(), boots: ledger.boots(), breakIns: ledger.breakIns(), facts: nightFacts(ledger) };
  ledger.close();
  return read;
}

export const dataOf = (event: LedgerEvent | undefined): Record<string, unknown> => (event?.data ?? {}) as Record<string, unknown>;
export const ofKind = (events: readonly LedgerEvent[], kind: string): LedgerEvent[] => events.filter((event) => event.kind === kind);
export const timeOf = (event: LedgerEvent | undefined): number => Date.parse(event?.time ?? '');

const environmentOf = ({ sonarUrl }: Town) => ({ SONAR_HOST_URL: sonarUrl, SONAR_PROJECT: PROJECT });

const optionsFor = ({ bin }: Town): CrewOptions => ({ tirion: join(bin, 'tirion'), gh: join(bin, 'gh'), firstWaitMs: 50, pollMs: 10 });

/** Works a shift in a process of its own until it is killed at that moment. */
export async function workUntilKilled(
  t: TestContext,
  town: Town,
  moment: Moment,
  options: CrewOptions = {},
  flags: readonly string[] = [],
): Promise<void> {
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
export async function workShift(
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

/** The same town and the same `runs` folder on another night. */
export const onNight = (town: Town, name: string): Town => ({ ...town, runDir: join(town.directory, 'runs', name) });

export const pageOf = ({ runDir }: Town): string => readFileSync(join(runDir, 'morning.html'), 'utf8');

/** By then a night has looked at everything that earlier ones left. */
export const isPlanned = (event: LedgerEvent): boolean => event.kind === 'plan';

export const isIdle = (event: LedgerEvent): boolean => event.kind === 'watching' && String(dataOf(event)['why']).startsWith('every job');

export function inShort(jobs: readonly Job[], events: readonly LedgerEvent[]): string[] {
  const rows = new Map(jobs.map((job) => [job.id, job]));
  return ofKind(events, 'job-finished').map((event) => {
    const job = rows.get(event.job ?? '');
    const { file, function: name } = job?.payload as JobPayload;
    return `${job?.kind} ${name} in ${file}: ${job?.outcome}`;
  });
}
