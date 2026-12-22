import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import type { BreakIn, Ledger, Verdict } from '../ledger.ts';
import type { Log } from '../log.ts';

export type WayInKind =
  | 'comparison'
  | 'logic'
  | 'arithmetic'
  | 'boolean'
  | 'negated-if'
  | 'number'
  | 'skipped-line'
  | 'swapped-branches'
  | 'lost-not'
  | 'wrong-step';

/**
 * What a `skipped-line` bug puts in the place of its statement, because `if (a)` needs something after it. No other
 * bug has this replacement, so whoever puts a bug into words can tell that a statement was left out.
 */
export const LEFT_OUT = ';';

/** One small bug that can be planted: replace `original` at `start` with `replacement`. */
export type WayIn = Readonly<{
  key: string;
  /** Relative to the target, with forward slashes. */
  file: string;
  kind: WayInKind;
  /** Offsets into the file's text, as string indexes. */
  start: number;
  end: number;
  original: string;
  replacement: string;
  line: number;
  /** From 1. It tells apart the operators of `a && b && c`. */
  column: number;
  /** Null when the bug sits outside any function. */
  function: FunctionPlace | null;
  /**
   * Which one it is, from 1, of the bugs in functions of this name that change the same code in the same way.
   * A night that was planned before this was recorded does not have it.
   */
  twin?: Readonly<{ number: number; of: number }>;
}>;

export type FunctionPlace = Readonly<{ name: string; startLine: number; endLine: number }>;

export type ScratchCopy = Readonly<{ directory: string }>;

export type BreakInOptions = Readonly<{
  /** The target's test command as an argument array. */
  testCommand: readonly string[];
  /** How long the tests take on the real code. */
  baselineMs: number;
  signal?: AbortSignal | undefined;
}>;

export type SurveyOptions = Readonly<{
  copies: readonly ScratchCopy[];
  testCommand: readonly string[];
  ledger: Ledger;
  boot: number;
  log: Log;
  /** Stops the survey. The break-ins under way are undone and not recorded. */
  signal?: AbortSignal | undefined;
  /** Logs the end even when no bug is left to plant, for a survey that was killed just before that line. */
  logEnd?: boolean;
}>;

export type SurveyResult = Readonly<{
  planted: number;
  /** Includes the bugs that made the tests run past the limit. */
  caught: number;
  missed: number;
  /** Every break-in the ledger holds for the surveyed ways in, in their order. */
  breakIns: readonly BreakIn[];
}>;

export type ConfirmOptions = Readonly<{
  testCommand: readonly string[];
  signal?: AbortSignal | undefined;
}>;

export type Confirmation = Readonly<{
  key: string;
  verdict: Verdict;
  durationMs: number;
  /** The end of what the tests printed with the bug in place. It can name the test that caught it. */
  output: string;
}>;

/** What came of one planted bug. */
type Trial = Omit<Confirmation, 'key'>;

/** The Burglar cannot start or go on, for a reason the user can act on. */
export class SurveyError extends Error {
  override readonly name = 'SurveyError';
}

const SHORTEST_LIMIT_MS = 5_000;
const BASELINE_LIMIT_MS = 10 * 60_000;
/** How many times slower the untouched tests must be before the machine is to blame. */
const SLOWER = 2;
const OUTPUT_TAIL = 4_000;

/** Tools write their caches here, so these are left out of the link to the target. */
const MODULE_CACHES = new Set(['.cache', '.vite', '.vitest']);
const NOT_SUITE = new Set(['node_modules', '.git', '.night', 'coverage']);
const TEST_DIRECTORY = /(?:^|\/)(?:tests?|specs?|__tests__|__mocks__|__snapshots__)\//;
const TEST_FILE = /[._-](?:test|spec)\.[cm]?[jt]sx?$/;
const SUITE_SETTINGS = /^(?:package\.json|\.mocharc\..+|[^/]+\.config\.[^/]+)$/;

/** Hashes the tests, their settings and the command, so that a changed suite is surveyed afresh. */
export function hashTestSuite(target: string, testCommand: readonly string[]): string {
  const hash = createHash('sha256').update(JSON.stringify(testCommand));
  const files = filesBelow(target, '').filter(
    (file) => TEST_DIRECTORY.test(file) || TEST_FILE.test(file) || SUITE_SETTINGS.test(file),
  );
  for (const file of files.toSorted(byCodeUnits)) {
    const contents = createHash('sha256').update(readFileSync(join(target, file))).digest('hex');
    hash.update(JSON.stringify([file, contents]));
  }
  return hash.digest('hex');
}

/** Not `localeCompare`: its order depends on the language of the computer, and the hash must not. */
function byCodeUnits(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

function filesBelow(root: string, directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = directory === '' ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory()) return NOT_SUITE.has(entry.name) ? [] : filesBelow(root, path);
    return entry.isFile() ? [path] : [];
  });
}

/**
 * Makes fresh working copies of the target under `<nightDir>/scratch`, replacing
 * the ones an earlier run left there. Only the copies are ever written to.
 */
export function openScratchCopies(target: string, count: number, nightDir: string = resolve('.night')): ScratchCopy[] {
  mkdirSync(nightDir, { recursive: true });
  const source = realpathSync(target);
  const scratch = join(realpathSync(nightDir), 'scratch');
  if (isInside(source, scratch) || isInside(scratch, source)) {
    throw new SurveyError(`The night directory ${nightDir} and the target ${target} must not contain each other.`);
  }
  claimScratch(scratch);
  return Array.from({ length: count }, (_, index) => {
    const directory = join(scratch, `copy-${index + 1}`);
    copyTarget(source, directory);
    return { directory };
  });
}

export function closeScratchCopies(nightDir: string): void {
  rmSync(join(nightDir, 'scratch'), { recursive: true, force: true, maxRetries: 3 });
}

/** Leaves room for test suites that use several processes themselves. */
export function defaultCopyCount(): number {
  return Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
}

/** Two surveys in one scratch directory would spoil each other's verdicts. */
function claimScratch(scratch: string): void {
  const ownerFile = join(scratch, 'owner.pid');
  const owner = existsSync(ownerFile) ? Number(readFileSync(ownerFile, 'utf8')) : process.pid;
  // A crash can leave the file empty, which reads as 0.
  if (owner > 0 && owner !== process.pid && isRunning(owner)) {
    throw new SurveyError(`Process ${owner} is already working in ${scratch}. Stop it, or use another night directory.`);
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(scratch, { recursive: true });
  writeFileSync(ownerFile, String(process.pid));
}

function copyTarget(source: string, directory: string): void {
  mkdirSync(directory);
  for (const name of readdirSync(source)) {
    // A worktree's .git leads back to the real repository, so no copy gets one.
    if (name === '.git' || name === 'node_modules') continue;
    cpSync(join(source, name), join(directory, name), {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
  }
  if (existsSync(join(source, 'node_modules'))) linkModules(source, directory, 'node_modules');
}

/** Links each package on its own, so that new files in `node_modules` stay in the copy. */
function linkModules(source: string, directory: string, folder: string): void {
  mkdirSync(join(directory, folder));
  for (const name of readdirSync(join(source, folder))) {
    const path = join(folder, name);
    if (MODULE_CACHES.has(name)) continue;
    if (name.startsWith('@') && !lstatSync(join(source, path)).isSymbolicLink()) linkModules(source, directory, path);
    else if (existsSync(join(source, path))) symlinkSync(moduleHome(source, directory, path), join(directory, path));
  }
}

/** A workspace package lives in the target itself, so its link must lead to the copy. */
function moduleHome(source: string, directory: string, path: string): string {
  const home = realpathSync(join(source, path));
  const isWorkspace = isInside(source, home) && !relative(source, home).split(sep).includes('node_modules');
  return isWorkspace ? join(directory, relative(source, home)) : home;
}

function isInside(parent: string, path: string): boolean {
  const way = relative(parent, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

/** Plants one bug in the copy, runs the tests, and puts the file back whatever happens. */
export async function breakIn(
  copy: ScratchCopy,
  wayIn: WayIn,
  options: BreakInOptions,
): Promise<Trial> {
  const path = realpathSync(join(copy.directory, wayIn.file));
  if (!isInside(realpathSync(copy.directory), path)) {
    throw new SurveyError(`${wayIn.file} is a link that leaves the target, so no bug is planted in it.`);
  }
  const before = readFileSync(path);
  const text = before.toString('utf8');
  if (text.slice(wayIn.start, wayIn.end) !== wayIn.original) {
    throw new SurveyError(`${wayIn.file}:${wayIn.line} is not the code that was surveyed. Start the survey again.`);
  }
  const limitMs = Math.max(SHORTEST_LIMIT_MS, 4 * options.baselineMs);
  try {
    writeFileSync(path, text.slice(0, wayIn.start) + wayIn.replacement + text.slice(wayIn.end));
    const { ending, durationMs, output } = await runTests(copy, options.testCommand, limitMs, options.signal);
    return { verdict: VERDICTS[ending], durationMs, output };
  } finally {
    writeFileSync(path, before);
  }
}

/**
 * Breaks in, and makes sure that a slow machine does not pass for an alarm.
 * Past the limit, the untouched tests are timed again in the same copy. When
 * they have become much slower too, the bug gets another try with a new limit.
 * That ends, because the baseline more than doubles each time and has a limit.
 */
async function breakInFairly(
  copy: ScratchCopy,
  wayIn: WayIn,
  options: BreakInOptions,
): Promise<Trial & Readonly<{ baselineMs: number }>> {
  const { testCommand, baselineMs, signal } = options;
  const result = await breakIn(copy, wayIn, options);
  if (result.verdict !== 'timed-out') return { ...result, baselineMs };
  const { durationMs: nowMs } = await measureBaseline([copy], testCommand, signal);
  if (nowMs <= SLOWER * baselineMs) return { ...result, baselineMs };
  return breakInFairly(copy, wayIn, { ...options, baselineMs: nowMs });
}

/**
 * Tries the given bugs in one copy and returns a verdict for each, in their
 * order, without recording any. Throws a `SurveyError` when the tests are not
 * green on the copy as it is, because then no verdict would mean anything.
 */
export async function confirm(
  copy: ScratchCopy,
  waysIn: readonly WayIn[],
  options: ConfirmOptions,
): Promise<Confirmation[]> {
  if (waysIn.length === 0) return [];
  let { durationMs: baselineMs } = await measureBaseline([copy], options.testCommand, options.signal);
  const confirmations: Confirmation[] = [];
  for (const wayIn of waysIn) {
    const { baselineMs: next, ...trial } = await breakInFairly(copy, wayIn, { ...options, baselineMs });
    baselineMs = next;
    confirmations.push({ key: wayIn.key, ...trial });
  }
  return confirmations;
}

/**
 * Tries every way in that the ledger does not know yet, one per copy at a time,
 * and records each verdict at once. Run again after a crash, it carries on.
 */
export async function survey(waysIn: readonly WayIn[], options: SurveyOptions): Promise<SurveyResult> {
  const { copies, testCommand, ledger, boot, log } = options;
  const waiting = waysIn.filter((wayIn) => !ledger.hasBreakIn(wayIn.key));
  if (waiting.length === 0) {
    const known = tally(waysIn, ledger);
    if (options.logEnd === true) logFinish(known, 0, log);
    return known;
  }

  const failure = new AbortController();
  const signal = AbortSignal.any(options.signal === undefined ? [failure.signal] : [failure.signal, options.signal]);
  const baseline = await measureBaseline(copies, testCommand, signal);
  const started = performance.now();
  logStart(waysIn, waiting.length, baseline.tests, log);

  async function work(copy: ScratchCopy): Promise<void> {
    // Each copy keeps its own, so that a new baseline is always compared with the one that set the limit.
    let baselineMs = baseline.durationMs;
    for (let wayIn = waiting.shift(); wayIn !== undefined; wayIn = waiting.shift()) {
      const result = await breakInFairly(copy, wayIn, { testCommand, baselineMs, signal });
      baselineMs = result.baselineMs;
      const { verdict, durationMs } = result;
      const { key, file, line, original, replacement } = wayIn;
      const name = wayIn.function?.name ?? null;
      ledger.recordBreakIn({ key, file, line, function: name, original, replacement, verdict, durationMs, boot });
      if (verdict === 'got-away') {
        log('burglar', `got in at ${file}:${line}`, { kind: 'break-in', key, original, replacement });
      }
    }
  }

  // Every worker must have put its file back before the survey ends, even when one fails.
  await Promise.all(copies.map((copy) => work(copy).catch((error: unknown) => failure.abort(error))));
  signal.throwIfAborted();
  const result = tally(waysIn, ledger);
  logFinish(result, performance.now() - started, log);
  return result;
}

function logStart(waysIn: readonly WayIn[], waiting: number, tests: number | null, log: Log): void {
  const files = [...new Set(waysIn.map((wayIn) => wayIn.file))];
  const alreadyKnown = waysIn.length - waiting;
  log('burglar', `casing ${files.join(', ')}: ${waysIn.length} ways in, ${alreadyKnown} already known`, {
    kind: 'survey-started',
    files,
    waysIn: waysIn.length,
    alreadyKnown,
    tests,
  });
}

/** Here `caught` leaves out `timedOut`, so that the three verdicts add up to `planted`. */
function logFinish({ planted, breakIns }: SurveyResult, ms: number, log: Log): void {
  const count = (verdict: Verdict): number => breakIns.filter((entry) => entry.verdict === verdict).length;
  const [caught, gotAway, timedOut] = [count('caught'), count('got-away'), count('timed-out')];
  log('burglar', `planted ${planted}: ${caught} caught, ${gotAway} got away, ${timedOut} timed out`, {
    kind: 'survey-finished',
    planted,
    caught,
    gotAway,
    timedOut,
    missed: breakIns.filter((entry) => entry.verdict === 'got-away').map((entry) => entry.key),
    ms,
  });
}

function tally(waysIn: readonly WayIn[], ledger: Ledger): SurveyResult {
  const recorded = new Map(ledger.breakIns().map((entry) => [entry.key, entry]));
  const breakIns = waysIn.flatMap((wayIn) => recorded.get(wayIn.key) ?? []);
  const missed = breakIns.filter((entry) => entry.verdict === 'got-away').length;
  return { planted: breakIns.length, caught: breakIns.length - missed, missed, breakIns };
}

/** Times the untouched tests in the given copies at once, under the same load the break-ins will have. */
async function measureBaseline(
  copies: readonly ScratchCopy[],
  testCommand: readonly string[],
  signal: AbortSignal | undefined,
): Promise<Baseline> {
  if (copies.length === 0) throw new SurveyError('A survey needs at least one scratch copy.');
  const runs = await Promise.all(copies.map((copy) => runTests(copy, testCommand, BASELINE_LIMIT_MS, signal)));
  const red = runs.find((run) => run.ending !== 'passed');
  if (red !== undefined) {
    const problem = red.ending === 'failed' ? 'fail' : `do not finish within ${BASELINE_LIMIT_MS / 60_000} minutes`;
    throw new SurveyError(
      `The target's tests (${testCommand.join(' ')}) ${problem} without any bug planted, ` +
        `so they cannot tell a bug from the real code. The end of their output:\n${red.output.trim()}`,
    );
  }
  return { durationMs: Math.max(...runs.map((run) => run.durationMs)), tests: runs[0]?.tests ?? null };
}

type Baseline = Pick<Run, 'durationMs' | 'tests'>;

type Ending = 'passed' | 'failed' | 'timed-out';
type Run = Readonly<{
  ending: Ending;
  durationMs: number;
  output: string;
  /** How many tests passed, by the runner's own account. Null when the output does not say. */
  tests: number | null;
}>;

/** The line in which each test runner says how many tests passed. Skipped tests stop nobody, so they are left out. */
const PASSED_LINES = [
  // Mocha: `1998 passing (3s)`
  /^(\d+) passing\b/,
  // node:test: `ℹ pass 50`, or `# pass 50` as TAP
  /^[ℹ#] pass +(\d+)$/,
  // Jest: `Tests:  2 skipped, 48 passed, 50 total`. Vitest: `Tests  48 passed | 2 skipped (50)`
  /^Tests:? (?:.*\D)?(\d+) passed\b/,
];

/**
 * Adds up the passed tests while the output streams by, because a coverage
 * table can push the count out of the tail that is kept. A command that runs
 * several suites prints one count for each.
 */
class PassedTests {
  total: number | null = null;
  #line = '';

  read(chunk: string): void {
    const lines = (this.#line + chunk).split('\n');
    this.#line = (lines.pop() ?? '').slice(-OUTPUT_TAIL);
    for (const line of lines) this.#count(line);
  }

  /** Reads the last line, which may lack a line break. */
  end(): void {
    this.#count(this.#line);
    this.#line = '';
  }

  #count(line: string): void {
    const text = stripVTControlCharacters(line).trim();
    const passed = PASSED_LINES.map((pattern) => pattern.exec(text)?.[1]).find((digits) => digits !== undefined);
    if (passed !== undefined) this.total = (this.total ?? 0) + Number(passed);
  }
}

/** Null when neither stream had a count. */
function addUp(counters: readonly PassedTests[]): number | null {
  const totals = counters.map((counter) => counter.total).filter((total) => total !== null);
  return totals.length === 0 ? null : totals.reduce((sum, total) => sum + total, 0);
}

const VERDICTS: Readonly<Record<Ending, Verdict>> = {
  passed: 'got-away',
  failed: 'caught',
  'timed-out': 'timed-out',
};

/**
 * The limit on processor time ends a planted endless loop even when the crew
 * itself is killed and nobody is left to enforce the time limit.
 */
const WITH_CPU_LIMIT = 'ulimit -t "$0"; exec "$@"';

async function runTests(
  copy: ScratchCopy,
  command: readonly string[],
  limitMs: number,
  signal: AbortSignal | undefined,
): Promise<Run> {
  signal?.throwIfAborted();
  const cpuSeconds = Math.ceil(limitMs / 1000) * availableParallelism();
  const started = performance.now();
  const child = spawn('/bin/sh', ['-c', WITH_CPU_LIMIT, String(cpuSeconds), ...command], {
    cwd: copy.directory,
    // Its own process group, so that everything the tests start can be killed together.
    detached: true,
    env: testEnvironment(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>((done) => child.once('close', () => done()));
  let output = '';
  // One counter for each stream, so that neither can break into a line of the other.
  const counters = [child.stdout, child.stderr].map((stream) => {
    const counter = new PassedTests();
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      output = (output + chunk).slice(-OUTPUT_TAIL);
      counter.read(chunk);
    });
    return counter;
  });

  let timedOut = false;
  const kill = (): void => killGroup(child.pid);
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, limitMs);
  signal?.addEventListener('abort', kill, { once: true });
  try {
    const [code] = (await once(child, 'exit')) as [number | null];
    const durationMs = performance.now() - started;
    // Whatever the tests left running would disturb the next break-in.
    kill();
    await Promise.race([closed, wait(1_000, undefined, { ref: false })]);
    signal?.throwIfAborted();
    for (const counter of counters) counter.end();
    const finished = code === 0 ? 'passed' : 'failed';
    return { ending: timedOut ? 'timed-out' : finished, durationMs, output, tests: addUp(counters) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', kill);
    child.stdout.destroy();
    child.stderr.destroy();
  }
}

/** The target's code gets no secrets, and nothing that ties its test runner to ours. */
function testEnvironment(): NodeJS.ProcessEnv {
  const withheld = /(?:TOKEN|SECRET|PASSWORD|API_KEY)$|^NODE_TEST_CONTEXT$|^NODE_V8_COVERAGE$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !withheld.test(name)));
}

function killGroup(pid: number | undefined): void {
  if (pid !== undefined) signalProcess(-pid, 'SIGKILL');
}

function isRunning(pid: number): boolean {
  return signalProcess(pid, 0) !== 'ESRCH';
}

/** Returns the error code when the process is gone or, on macOS, only waiting to be reaped. */
function signalProcess(pid: number, signal: NodeJS.Signals | 0): string | undefined {
  try {
    process.kill(pid, signal);
    return undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH' || code === 'EPERM') return code;
    throw error;
  }
}
