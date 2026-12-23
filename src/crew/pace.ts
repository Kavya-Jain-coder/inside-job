import { setTimeout as sleep } from 'node:timers/promises';
import type { Config } from '../config.ts';
import type { BreakIn, LedgerEvent } from '../ledger.ts';
import type { Log } from '../log.ts';

/** When the crew works, rests and looks back. Everything here is worked out from the log, so a restart changes nothing. */

const TICK_MS = 1000;
/** Below the ten minutes that the log may be silent. */
const LONGEST_SILENCE_MS = 9 * 60_000;
/** A timer stands still while the computer sleeps, so the clock on the wall is read at least this often. */
const LONGEST_NAP_MS = 60_000;
const FAILURES_IN_A_ROW = 3;

/** Logs for the crew, says when nothing else has for a while, and tells when the shift is over. */
export class Heartbeat {
  readonly log: Log;
  /** What the crew is at, for the line that breaks a silence. */
  doing = 'getting ready';
  readonly #endsAt: number;
  readonly #onEnd: () => void;
  #lastLineAt = Date.now();
  #timer: NodeJS.Timeout | undefined;

  constructor(write: Log, endsAt: number, onEnd: () => void) {
    this.#endsAt = endsAt;
    this.#onEnd = onEnd;
    this.log = (role, message, data) => {
      this.#lastLineAt = Date.now();
      write(role, message, data);
    };
  }

  start(): void {
    this.#timer = setInterval(() => this.#tick(), TICK_MS);
    this.#tick();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  #tick(): void {
    if (Date.now() >= this.#endsAt) this.#onEnd();
    if (Date.now() - this.#lastLineAt >= LONGEST_SILENCE_MS) {
      this.log('crew', `still ${this.doing}`, { kind: 'watching', why: this.doing });
    }
  }
}

/** The earlier of `hours` after the start and the next time the clock shows `until`. */
export function endOfShift(start: Date, { hours, until }: Pick<Config, 'hours' | 'until'>): number {
  const byHours = hours === undefined ? Infinity : start.getTime() + hours * 3_600_000;
  if (until === undefined) return byHours;
  const [hour = 0, minute = 0] = until.split(':').map(Number);
  const time = new Date(start);
  time.setHours(hour, minute, 0, 0);
  if (time <= start) time.setDate(time.getDate() + 1);
  return Math.min(byHours, time.getTime());
}

/** Sleeps until the clock shows `time`. An abort ends it early, and the caller has to look why. */
export async function sleepUntil(time: number, signal: AbortSignal): Promise<void> {
  while (Date.now() < time && !signal.aborted) {
    await sleep(Math.min(time - Date.now(), LONGEST_NAP_MS), undefined, { signal }).catch(() => undefined);
  }
}

export type Breaker = Readonly<{
  /** How many jobs in a row have failed. */
  failures: number;
  /** How many rests there were since a job last went well. */
  rests: number;
  /** True when a failure since the last rest calls for the next one. */
  isDue: boolean;
  /** The end of the rest that no job has followed yet, or `-Infinity`. */
  restsUntil: number;
}>;

/**
 * `counts` tells which jobs say something about the state of the world. The others leave the breaker as it is, and so
 * does a refusal: Tirion found that an issue cannot be fixed here, which is neither a failure nor a job that went well.
 */
export function breakerOf(events: readonly LedgerEvent[], counts: (job: string) => boolean): Breaker {
  let failures = 0;
  let rests = 0;
  let failuresAtRest = 0;
  let restsUntil = -Infinity;
  for (const event of events) {
    const data = dataOf(event);
    if (event.kind === 'breaker') {
      rests += 1;
      failuresAtRest = failures;
      restsUntil = Date.parse(event.time) + Number(data['ms'] ?? 0);
    }
    if (event.kind !== 'job-finished' || data['refused'] === true || !counts(event.job ?? '')) continue;
    restsUntil = -Infinity;
    const hasFailed = data['outcome'] === 'needs-human';
    failures = hasFailed ? failures + 1 : 0;
    if (!hasFailed) [rests, failuresAtRest] = [0, 0];
  }
  return { failures, rests, isDue: failures >= FAILURES_IN_A_ROW && failures > failuresAtRest, restsUntil };
}

/**
 * How long it takes to survey the files of the night again. Undefined when none has been surveyed. A survey that was
 * killed logs only the time after its restart, so the time its break-ins took counts when that is more.
 */
export function lookMs(events: readonly LedgerEvent[], breakIns: readonly BreakIn[], copies: number): number | undefined {
  const surveys = events.filter((event) => event.kind === 'survey-finished').map(dataOf);
  if (surveys.length === 0) return undefined;
  const logged = surveys.reduce((sum, { ms }) => sum + Number(ms ?? 0), 0);
  const planted = breakIns.reduce((sum, { durationMs }) => sum + durationMs, 0);
  return Math.max(logged, planted / copies);
}

/** The work in the slowest merged job so far. Waiting for quota or the network says nothing about the next job. */
export function slowestJobMs(events: readonly LedgerEvent[]): number {
  const merged = new Set(events.filter((event) => event.kind === 'merged').map((event) => event.job));
  return Math.max(0, ...[...merged].map((job) => workIn(events, job)));
}

function workIn(events: readonly LedgerEvent[], job: string | null): number {
  const isOwn = (event: LedgerEvent): boolean => event.job === job;
  const during = events.slice(events.findIndex(isOwn), events.findLastIndex(isOwn));
  const sum = (chosen: readonly LedgerEvent[]): number => chosen.reduce((ms, event) => ms + Number(dataOf(event)['ms'] ?? 0), 0);
  const steps = sum(during.filter((event) => isOwn(event) && event.kind === 'step-finished'));
  return Math.max(0, steps - sum(during.filter((event) => event.kind === 'wait')));
}

export function dataOf(event: LedgerEvent): Readonly<Record<string, unknown>> {
  return (event.data ?? {}) as Readonly<Record<string, unknown>>;
}
