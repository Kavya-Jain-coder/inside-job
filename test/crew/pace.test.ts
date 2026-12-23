import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Heartbeat, breakerOf, endOfShift, lookMs, slowestJobMs } from '../../src/crew/pace.ts';
import type { BreakIn, LedgerEvent } from '../../src/ledger.ts';

const START = Date.UTC(2026, 11, 22, 22);
const MINUTE = 60_000;

type Entry = readonly [kind: string, job: string | null, data?: object];

/** Made-up events, one minute apart. */
function eventsOf(...entries: Entry[]): LedgerEvent[] {
  return entries.map(([kind, job, data = {}], index) => ({
    id: index + 1,
    time: new Date(START + index * MINUTE).toISOString(),
    role: 'crew',
    job,
    kind,
    message: '',
    data,
  }));
}

const failed = (job: string) => ['job-finished', job, { outcome: 'needs-human' }] as const;
const refused = (job: string) => ['job-finished', job, { outcome: 'needs-human', refused: true }] as const;
const merged = (job: string) => ['job-finished', job, { outcome: 'merged' }] as const;
const rested = (ms: number) => ['breaker', null, { failures: 3, ms }] as const;

test('the shift ends at the earlier of its two limits', () => {
  const start = new Date(2026, 11, 22, 22, 30);
  const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime();
  assert.equal(endOfShift(start, { hours: 8, until: undefined }), at(23, 6, 30));
  assert.equal(endOfShift(start, { hours: 8, until: '06:00' }), at(23, 6));
  assert.equal(endOfShift(start, { hours: 1, until: '06:00' }), at(22, 23, 30));
  assert.equal(endOfShift(start, { hours: undefined, until: '23:00' }), at(22, 23));
  assert.equal(endOfShift(start, { hours: undefined, until: '22:30' }), at(23, 22, 30));
});

test('there are never ten minutes without a line in the log', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: START });
  const lines: number[] = [Date.now()];
  const kinds: unknown[] = [];
  let ends = 0;
  const pulse = new Heartbeat((_role, _message, data) => {
    lines.push(Date.now());
    kinds.push(data?.kind);
  }, START + 8 * 60 * MINUTE, () => (ends += 1));
  pulse.start();
  const seconds = (count: number): void => {
    for (let second = 0; second < count; second += 1) t.mock.timers.tick(1000);
  };
  seconds(3 * 3600);
  pulse.log('crew', 'a line of its own');
  seconds(5 * 3600 - 1);
  assert.equal(ends, 0);
  seconds(1);
  assert.ok(ends > 0);
  lines.push(Date.now());
  const gaps = lines.slice(1).map((line, index) => line - (lines[index] ?? 0));
  assert.ok(Math.max(...gaps) < 10 * MINUTE, `${Math.max(...gaps)} ms`);
  assert.ok(kinds.length > 48 && kinds.every((kind) => kind === 'watching' || kind === undefined));

  // After a sleep of the computer the first tick says something at once.
  const before = lines.length;
  t.mock.timers.setTime(Date.now() + 3 * 3600_000);
  t.mock.timers.tick(1000);
  assert.equal(lines.length, before + 1);
  pulse.stop();
});

test('the breaker is due after three failures in a row, then after each one, until a job goes well', () => {
  const state = (...entries: Entry[]) => {
    const { failures, rests, isDue } = breakerOf(eventsOf(...entries), (job) => job !== 'ignored');
    return [failures, rests, isDue];
  };
  const three = [failed('a'), failed('b'), failed('c')] as const;
  assert.deepEqual(state(failed('a'), failed('b'), failed('ignored')), [2, 0, false]);
  assert.deepEqual(state(failed('a'), merged('x'), failed('b'), failed('c')), [2, 0, false]);
  assert.deepEqual(state(...three), [3, 0, true]);
  assert.deepEqual(state(...three, rested(5)), [3, 1, false]);
  assert.deepEqual(state(...three, rested(5), failed('d')), [4, 1, true]);
  assert.deepEqual(state(...three, rested(5), failed('d'), rested(10), failed('e')), [5, 2, true]);
  assert.deepEqual(state(...three, rested(5), merged('d')), [0, 0, false]);
  assert.deepEqual(state(...three, rested(5), merged('d'), ...three), [3, 0, true]);
  // A refusal is no failure and no success.
  assert.deepEqual(state(refused('a'), refused('b'), refused('c'), refused('d')), [0, 0, false]);
  assert.deepEqual(state(failed('a'), failed('b'), refused('c')), [2, 0, false]);
  assert.deepEqual(state(failed('a'), failed('b'), refused('c'), failed('d')), [3, 0, true]);
  assert.deepEqual(state(...three, rested(5), refused('d')), [3, 1, false]);
});

test('a rest lasts until its time or the end of the next job', () => {
  const three = [failed('a'), failed('b'), failed('c')] as const;
  const until = (...entries: Entry[]): number => breakerOf(eventsOf(...entries), () => true).restsUntil;
  assert.equal(until(...three), -Infinity);
  assert.equal(until(...three, rested(30 * MINUTE)), START + 33 * MINUTE);
  assert.equal(until(...three, rested(30 * MINUTE), failed('d')), -Infinity);
});

test('the times that the plan rests on come from the ledger', () => {
  const breakIn = (durationMs: number): BreakIn => ({
    key: String(durationMs), file: 'a.js', line: 1, function: null, original: '<', replacement: '<=', verdict: 'caught', durationMs, boot: 1,
  });
  assert.equal(lookMs(eventsOf(['survey-started', null]), [breakIn(9)], 1), undefined);
  const surveys = eventsOf(['survey-finished', null, { ms: 100 }], ['survey-finished', null, { ms: 50 }]);
  assert.equal(lookMs(surveys, [breakIn(200)], 2), 150);
  assert.equal(lookMs(surveys, [breakIn(200), breakIn(400)], 2), 300, 'a survey that was killed logs less than it took');

  const step = (job: string, ms: number) => ['step-finished', job, { ms }] as const;
  const jobs = [
    ['job-started', 'a'], step('a', 70), ['merged', 'a'], step('a', 5), merged('a'),
    ['job-started', 'b'], step('b', 20), ['wait', null, { ms: 900 }], step('b', 990), ['merged', 'b'], merged('b'),
    ['job-started', 'c'], step('c', 5000), failed('c'),
  ] as const;
  assert.equal(slowestJobMs(eventsOf(...jobs)), 110);
  assert.equal(slowestJobMs([]), 0);
});
