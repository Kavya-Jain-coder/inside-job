import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { uptime } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { styleText } from 'node:util';
import { ConfigError } from '../config.ts';
import type { Config, Environment } from '../config.ts';
import { Ledger } from '../ledger.ts';
import type { LedgerEvent } from '../ledger.ts';
import { EVENTS_FILE, READABLE_FILE, openLog } from '../log.ts';
import type { Log, LogData, Role } from '../log.ts';

/** Set to `drill` for a crew that is started after a drill, and not set after a crash. */
export const RESTART_CAUSE_VARIABLE = 'INSIDE_JOB_RESTART_CAUSE';

/** Where the lines of the night are shown. */
export type Screen = Readonly<{ write(text: string): unknown; isTTY?: boolean }>;

export type WatchOptions = Readonly<{
  config: Pick<Config, 'runDir' | 'drillAt'>;
  /** The flags that `night` got. The crew gets them too. */
  args: readonly string[];
  /** Stops the crew after its current step. */
  signal: AbortSignal;
  /** Asked before a new night gets its directory. When the answer is no, it does not begin, which is no error. */
  mayBegin?(directory: string): Promise<boolean>;
  /** Holds one directory for each night. */
  runs?: string;
  /** The program to run as the crew. Tests put a stand-in here. */
  crew?: readonly [string, ...string[]];
  env?: Environment;
  screen?: Screen;
  pollMs?: number;
  now?: () => Date;
}>;

type Night = Readonly<{ directory: string; continued: boolean }>;

/** `how` completes the sentence "The crew died …". */
type End = Readonly<{ code: number | null; how: string }>;

type Crew = {
  readonly ended: Promise<End>;
  readonly send: (signal: NodeJS.Signals) => void;
  /** The last event that was logged before this crew started. */
  readonly startedAfter: number;
  drilled: boolean;
};

/**
 * Omega warns that a workflow without a tool journal runs its tool calls again on resume. Here that is the plan:
 * every step of a job is safe to repeat, and a journal would refuse to repeat the step that a crash interrupted.
 * Only this one warning is turned off.
 */
const CREW: readonly [string, ...string[]] = [
  process.execPath,
  '--disable-warning=OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT',
  fileURLToPath(new URL('../cli.ts', import.meta.url)),
  'crew',
];
export const LEDGER_FILE = 'ledger.db';
const STAY_DOWN = 3;
const TOO_MANY_DEATHS = 5;
const DEATH_WINDOW_MS = 10 * 60_000;
/** A crew at work logs something at least every ten minutes. */
const LONGEST_SILENCE_MS = 11 * 60_000;
const LAST_WORDS_MS = 1000;
/** Such as `2026-12-22-1`: the date, and which night of that date it is. */
export const NIGHT_NAME = /^(\d{4}-\d\d-\d\d)-(\d+)$/;
const LOG_LINE = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d {2}([a-z]+) /;

const COLOURS: Readonly<Record<Role, Parameters<typeof styleText>[0]>> = {
  crew: 'gray',
  scout: 'cyan',
  burglar: 'red',
  locksmith: 'yellow',
  renovator: 'magenta',
  inspector: 'blue',
  editor: 'green',
};

/** Starts the crew, and starts it again when it dies. Returns the exit code for `night`. */
export async function watchNight(options: WatchOptions): Promise<number> {
  const now = options.now ?? (() => new Date());
  const { runDir } = options.config;
  const screen = options.screen ?? process.stdout;
  const night = runDir === undefined ? chooseNight(resolve(options.runs ?? 'runs'), now(), screen) : givenNight(runDir);
  if ((await options.mayBegin?.(night.directory)) === false) return 0;
  const ledger = new Ledger(join(night.directory, LEDGER_FILE));
  try {
    return await new Watchman(options, night, ledger, now).run();
  } finally {
    ledger.close();
  }
}

/** Continues the newest night when it never clocked out, and otherwise names a new one. */
function chooseNight(runs: string, today: Date, screen: Screen): Night {
  const nights = nightsIn(runs);
  const newest = nights.at(-1);
  if (newest !== undefined) {
    const directory = join(runs, newest.name);
    if (!isOverOrUnusable(directory, screen)) return { directory, continued: true };
  }
  const date = localDate(today);
  const last = nights.findLast((night) => night.date === date)?.number ?? 0;
  return { directory: join(runs, `${date}-${last + 1}`), continued: false };
}

/** A ledger that is damaged or from another version of this code must not keep the next night from starting. */
function isOverOrUnusable(directory: string, screen: Screen): boolean {
  try {
    return isOver(directory);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Somebody is writing in it, so it is neither damaged nor over.
    if (/database is locked/.test(reason)) throw error;
    screen.write(`Starts a new night, because the ledger in ${directory} cannot be used: ${reason}\n`);
    return true;
  }
}

function givenNight(directory: string): Night {
  if (isOver(directory)) {
    throw new ConfigError(`The night in ${directory} is over. Leave out INSIDE_JOB_RUN_DIR (--run-dir) to start a new one.`);
  }
  return { directory, continued: existsSync(join(directory, LEDGER_FILE)) };
}

/** Oldest first. */
export function nightsIn(runs: string): Array<{ name: string; date: string; number: number }> {
  if (!existsSync(runs)) return [];
  const nights = readdirSync(runs).flatMap((name) => {
    const [, date, number] = NIGHT_NAME.exec(name) ?? [];
    return date === undefined ? [] : [{ name, date, number: Number(number) }];
  });
  return nights.toSorted((one, other) => one.date.localeCompare(other.date) || one.number - other.number);
}

function isOver(directory: string): boolean {
  const file = join(directory, LEDGER_FILE);
  if (!existsSync(file)) return hasLog(directory);
  const ledger = new Ledger(file);
  try {
    return hasClockOut(ledger);
  } finally {
    ledger.close();
  }
}

/** The ledger of a night exists before its log, so a folder with only a log was published, and nobody goes on with it. */
function hasLog(directory: string): boolean {
  return [EVENTS_FILE, READABLE_FILE].some((file) => existsSync(join(directory, file)));
}

function hasClockOut(ledger: Ledger): boolean {
  return ledger.events().some((event) => event.kind === 'clock-out');
}

class Watchman {
  readonly #night: Night;
  readonly #ledger: Ledger;
  readonly #log: Log;
  readonly #command: readonly [string, ...string[]];
  readonly #env: Environment;
  readonly #screen: Screen;
  readonly #signal: AbortSignal;
  readonly #pollMs: number;
  readonly #now: () => Date;
  readonly #newLines: () => string[];
  /** Undefined when no drill is planned, or when it already happened. */
  #drillAt: Date | undefined;
  #lastProblem = '';

  constructor(options: WatchOptions, night: Night, ledger: Ledger, now: () => Date) {
    const [program, ...words] = options.crew ?? CREW;
    this.#night = night;
    this.#ledger = ledger;
    this.#command = [program, ...words, '--run-dir', night.directory, ...options.args];
    this.#env = options.env ?? process.env;
    this.#screen = options.screen ?? process.stdout;
    this.#signal = options.signal;
    this.#pollMs = options.pollMs ?? 500;
    this.#now = now;
    this.#newLines = follow(join(night.directory, READABLE_FILE));
    this.#log = openLog(ledger, night.directory, now);
    this.#drillAt = options.config.drillAt === undefined ? undefined : nextTime(options.config.drillAt, now());
  }

  async run(): Promise<number> {
    // Looked up first, because the watchman's own lines would make a silent crew look alive.
    const leftBehind = this.#crewLeftBehind();
    const name = basename(this.#night.directory);
    this.#note(this.#night.continued ? `Continuing night ${name}, which never clocked out.` : `Starting night ${name}.`);
    if (leftBehind !== undefined) this.#note('Its crew outlived the last watchman and is still at work.');

    let crew = leftBehind ?? this.#start();
    let deaths: number[] = [];
    for (;;) {
      const { code, how } = await this.#watch(crew);
      if (code === 0) return code;
      if (code === STAY_DOWN) {
        this.#note(`The crew ended with exit code ${STAY_DOWN}, which means: do not start it again.`);
        return code;
      }
      if (this.#signal.aborted) {
        this.#note(`The crew died ${how} while it was stopping. Run night again to continue.`);
        return 1;
      }
      const time = this.#now().getTime();
      // A drill is planned, so it says nothing about the crew's health.
      if (!crew.drilled) deaths = [...deaths.filter((death) => time - death < DEATH_WINDOW_MS), time];
      if (deaths.length >= TOO_MANY_DEATHS) {
        this.#note(`The crew died ${how}, for the ${TOO_MANY_DEATHS}th time within ten minutes. It stays down.`);
        return 1;
      }
      this.#note(`The crew died ${how}. Starting it again.`);
      crew = this.#start();
    }
  }

  #start(): Crew {
    const events = this.#ledger.events();
    const [program, ...args] = this.#command;
    const child = spawn(program, args, {
      env: { ...this.#env, [RESTART_CAUSE_VARIABLE]: isAfterDrill(events) ? 'drill' : undefined },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Ctrl-C reaches a whole process group. In its own, the crew and Tirion can finish the current step.
      detached: true,
    });
    for (const input of [child.stdout, child.stderr]) {
      createInterface({ input }).on('line', (line) => this.#relay(line));
    }
    return {
      ended: endOf(child),
      send: (signal) => child.kill(signal),
      startedAfter: events.at(-1)?.id ?? 0,
      drilled: false,
    };
  }

  /** A crew keeps working when only its watchman dies. A second one would be refused, so this one is watched. */
  #crewLeftBehind(): Crew | undefined {
    const boot = this.#ledger.boots().at(-1);
    if (boot === undefined || !isRunning(boot.pid)) return undefined;
    // The number may belong to another process by now: after a restart of the computer, or a long time.
    const startedAt = Date.parse(boot.startedAt);
    const lastSign = Math.max(startedAt, Date.parse(this.#ledger.events().at(-1)?.time ?? boot.startedAt));
    const computerStartedAt = Date.now() - uptime() * 1000;
    if (startedAt < computerStartedAt || this.#now().getTime() - lastSign > LONGEST_SILENCE_MS) return undefined;
    return {
      ended: this.#endOfStranger(boot.pid),
      send: (signal) => {
        if (isRunning(boot.pid)) process.kill(boot.pid, signal);
      },
      startedAfter: 0,
      drilled: false,
    };
  }

  /** Only a parent learns the exit code, so the ledger has to say whether this was a normal end. */
  async #endOfStranger(pid: number): Promise<End> {
    while (isRunning(pid)) await sleep(this.#pollMs);
    return { code: hasClockOut(this.#ledger) ? 0 : null, how: 'without clocking out' };
  }

  async #watch(crew: Crew): Promise<End> {
    const stop = (): void => {
      this.#note('Asked to stop. The crew finishes its current step first.');
      crew.send('SIGTERM');
    };
    if (this.#signal.aborted) stop();
    this.#signal.addEventListener('abort', stop, { once: true });
    const timer = setInterval(() => this.#tick(crew), this.#pollMs);
    try {
      return await crew.ended;
    } finally {
      clearInterval(timer);
      this.#signal.removeEventListener('abort', stop);
      this.#attempt(() => this.#showNewLines());
    }
  }

  #tick(crew: Crew): void {
    this.#attempt(() => {
      this.#showNewLines();
      this.#drillWhenDue(crew);
    });
  }

  #drillWhenDue(crew: Crew): void {
    if (this.#drillAt === undefined || this.#now() < this.#drillAt || this.#signal.aborted) return;
    const events = this.#ledger.events();
    if (events.some((event) => event.kind === 'drill')) {
      this.#drillAt = undefined;
      return;
    }
    const job = jobAtWork(events, crew.startedAfter);
    if (job === undefined) return;
    const boot = this.#ledger.boots().at(-1)?.id;
    // Without its line in the log, the kill would look like a crash.
    if (!this.#note('Drill: killing the crew now, as planned.', { kind: 'drill', job, boot })) return;
    crew.drilled = true;
    crew.send('SIGKILL');
  }

  /** Returns whether the line was written. */
  #note(message: string, data?: LogData): boolean {
    return this.#attempt(() => {
      this.#log('crew', message, data);
      this.#showNewLines();
    });
  }

  /** A full disk or a locked ledger must not take the watchman down with the crew. */
  #attempt(action: () => void): boolean {
    try {
      action();
      return true;
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      // The same problem can come back twice a second.
      if (problem !== this.#lastProblem) this.#screen.write(`The watchman has a problem: ${problem}\n`);
      this.#lastProblem = problem;
      return false;
    }
  }

  #showNewLines(): void {
    for (const line of this.#newLines()) this.#screen.write(`${this.#coloured(line)}\n`);
  }

  /** Passes on what the crew prints. Lines of the log are shown from its file, so a crew that prints them too is not heard twice. */
  #relay(line: string): void {
    if (!LOG_LINE.test(line)) this.#screen.write(`${line}\n`);
  }

  #coloured(line: string): string {
    const role = LOG_LINE.exec(line)?.[1] ?? '';
    const plain = this.#screen.isTTY !== true || Boolean(this.#env['NO_COLOR']) || !Object.hasOwn(COLOURS, role);
    return plain ? line : styleText(COLOURS[role as Role], line, { validateStream: false });
  }
}

/** The crew logs its own restart, so a drill without one after it is what the next crew recovers from. */
function isAfterDrill(events: readonly LedgerEvent[]): boolean {
  return events.findLast((event) => event.kind === 'drill' || event.kind === 'restart')?.kind === 'drill';
}

/** An unfinished job that the crew has worked on since it started. */
function jobAtWork(events: readonly LedgerEvent[], startedAfter: number): string | undefined {
  const finished = new Set(events.filter((event) => event.kind === 'job-finished').map((event) => event.job));
  const latest = events.findLast((event) => event.id > startedAfter && event.job !== null && !finished.has(event.job));
  return latest?.job ?? undefined;
}

function endOf(child: ChildProcessByStdio<null, Readable, Readable>): Promise<End> {
  return new Promise((done) => {
    child.once('error', (error) => {
      // The same event also reports a signal that could not be sent.
      if (child.pid === undefined) done({ code: null, how: `before it started (${error.message})` });
    });
    child.once('exit', (code, signal) => {
      const finish = (): void => {
        clearTimeout(timer);
        child.stdout.destroy();
        child.stderr.destroy();
        done({ code, how: signal === null ? `with exit code ${code}` : `from ${signal}` });
      };
      // What the crew started may outlive it and hold its output open, so the wait for the last words is short.
      const timer = setTimeout(finish, LAST_WORDS_MS);
      child.once('close', finish);
    });
  });
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    // It is gone, or it belongs to another user and so is not the crew.
    return false;
  }
}

/** Returns a function that gives the complete lines added to the file since the last call. */
function follow(file: string): () => string[] {
  const size = (): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  let position = size();
  return () => {
    const bytes = readPart(file, position, size());
    const complete = bytes.subarray(0, bytes.lastIndexOf('\n') + 1);
    position += complete.length;
    return complete.toString('utf8').split('\n').slice(0, -1);
  };
}

function readPart(file: string, start: number, end: number): Buffer {
  if (end <= start) return Buffer.alloc(0);
  const bytes = Buffer.alloc(end - start);
  const descriptor = openSync(file, 'r');
  try {
    return bytes.subarray(0, readSync(descriptor, bytes, 0, bytes.length, start));
  } finally {
    closeSync(descriptor);
  }
}

/** The next time the local clock shows `clock`, the current minute included. */
function nextTime(clock: string, now: Date): Date {
  const [hours = 0, minutes = 0] = clock.split(':').map(Number);
  const time = new Date(now);
  time.setHours(hours, minutes, 0, 0);
  const thisMinute = new Date(now).setSeconds(0, 0);
  if (time.getTime() < thisMinute) time.setDate(time.getDate() + 1);
  return time;
}

function localDate(date: Date): string {
  return [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join('-');
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}
