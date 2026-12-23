import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { nextStep } from './crew/job.ts';
import type { Job, Ledger, LedgerEvent } from './ledger.ts';
import { gone, send } from './plug/processes.ts';
import { Site } from './plug/site.ts';
import type { Night } from './plug/site.ts';
import { KINDS, doneTwice, finishedSoFar, inWords } from './plug/twice.ts';
import { dataOf, numberIn } from './report/read.ts';

export type PlugTestOptions = Readonly<{
  /** Lets the real Tirion do the coding. */
  live: boolean;
  signal: AbortSignal;
  print(line: string): void;
  /** Called between the kill and the second start. A test breaks the ledger here, so that a step repeats. */
  whileOut?: (ledgerFile: string) => void;
}>;

const LOOK_MS = 25;
/** A night that hangs has to fail. */
const LIMIT_MS = { standIn: 10 * 60_000, live: 2 * 60 * 60_000 };
const LONGEST_PROBLEM = 300;

const PASSED = 0;
const FAILED = 1;
const WRONG_USAGE = 2;
const STOPPED = 130;

/** Cuts the power in the middle of the second job, starts the night again and counts what is done twice. Returns the exit code. */
export async function plugTest(options: PlugTestOptions): Promise<number> {
  const { live, signal, print } = options;
  print(
    live
      ? 'Plug test. Real: the crew, Tirion, Omega, git, the kill. Stand-ins: GitHub, SonarQube.'
      : 'Plug test. Real: the crew, Omega, git, the kill. Stand-ins: Tirion, GitHub, SonarQube.',
  );
  const limit = AbortSignal.timeout(live ? LIMIT_MS.live : LIMIT_MS.standIn);
  const site = new Site(live);
  let problem = 'Something was done twice.';
  let passed = false;
  try {
    await site.open();
    passed = await new PlugTest(site, options, AbortSignal.any([signal, limit])).run();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    problem = limit.aborted ? 'The night did not end in time.' : reason;
  } finally {
    await site.close();
  }
  if (signal.aborted) {
    print('Stopped. No process and no file is left behind.');
    return STOPPED;
  }
  print(passed ? 'PASS' : `FAIL. ${problem.replaceAll(/\s+/g, ' ').slice(0, LONGEST_PROBLEM)}`);
  return passed ? PASSED : FAILED;
}

class PlugTest {
  readonly #site: Site;
  readonly #options: PlugTestOptions;
  readonly #stop: AbortSignal;

  constructor(site: Site, options: PlugTestOptions, stop: AbortSignal) {
    this.#site = site;
    this.#options = options;
    this.#stop = stop;
  }

  async run(): Promise<boolean> {
    const first = this.#site.startNight();
    this.#say('The night starts on examples/tiny-house.');
    const ledger = await this.#until(first, () => this.#site.ledger());
    const jobs = await this.#until(first, () => plannedJobs(ledger));
    const second = jobs[1];
    if (second === undefined) throw new Error('The night has no second job.');
    await this.#until(first, () => this.#isInTheMiddle(second, ledger) || undefined);
    const cutAt = await this.#cutThePower(first, ledger);

    const before = this.#site.deeds(ledger);
    const place = nextStep(jobNow(ledger, second), ledger.events());
    const at = place === undefined ? 'at its end' : `at step ${place.number} of ${place.of} (${place.step})`;
    this.#say(`Job 2 of ${jobs.length} is ${at}. Finished so far: ${finishedSoFar(ledger.jobs(), before)}.`, cutAt.time);
    this.#say(`kill -9 ${cutAt.pids.join(' ')}: watchman and crew are gone.`);
    const missing = KINDS.find((kind) => before[kind].length === 0);
    // Nobody can say beforehand how far the real Tirion gets.
    if (missing !== undefined && !this.#options.live) throw new Error(`No ${missing} were finished before the kill, so none can be compared.`);
    this.#options.whileOut?.(this.#site.ledgerFile() ?? '');

    const night = this.#site.startNight();
    this.#say('The same command again.');
    await this.#continue(night, ledger, second);
    await this.#stopKindly(night);

    const twice = doneTwice(before, this.#site.deeds(ledger));
    this.#options.print('');
    this.#options.print(`Done twice: ${inWords(twice)}.`);
    return KINDS.every((kind) => twice[kind] === 0);
  }

  /** The pull request is there and the step that opens it has more to do. Without one, the job is about to end. */
  #isInTheMiddle(job: string, ledger: Ledger): boolean {
    if (this.#site.hasPullRequest(job)) return true;
    return ledger.events().some((event) => event.job === job && event.kind === 'step-started' && detail(event, 'step') === 'close');
  }

  async #cutThePower({ child, pid }: Night, ledger: Ledger): Promise<{ time: Date; pids: number[] }> {
    const crew = ledger.boots().at(-1)?.pid;
    if (crew === undefined) throw new Error('The ledger names no crew.');
    const time = new Date();
    child.kill('SIGKILL');
    send(crew, 'SIGKILL');
    // The crew leads a process group. What it had just started, such as git, ends by itself in a moment.
    await gone([pid, -crew]);
    return { time, pids: [pid, crew] };
  }

  /** Follows the second start until every job has ended. */
  async #continue(night: Night, ledger: Ledger, second: string): Promise<void> {
    const restart = await this.#until(night, () => ledger.events().find(({ kind }) => kind === 'restart'));
    const [number, of] = [numberIn(dataOf(restart), 'number'), numberIn(dataOf(restart), 'of')];
    if (number === null || of === null) throw new Error('The new crew did not find the job that was under way.');
    this.#say(`Picked up again at step ${number} of ${of}.`);
    await this.#until(night, () => jobNow(ledger, second).outcome ?? undefined);
    this.#say('Job 2 is finished.');
    const jobs = await this.#until(night, () => allFinished(ledger));
    this.#say(`${jobs.length} of ${jobs.length} jobs are finished.`);
  }

  /** Lets the crew clock out and write its report. */
  async #stopKindly({ child, lastWords }: Night): Promise<void> {
    child.kill('SIGTERM');
    while (child.exitCode === null && child.signalCode === null) await sleep(LOOK_MS, undefined, { signal: this.#stop });
    if (child.exitCode !== 0) throw new Error(`The night did not end well: ${lastWords()}`);
  }

  /** Looks again and again until there is an answer, and fails when the night ends before. */
  async #until<T>({ child, lastWords }: Night, look: () => T | undefined): Promise<T> {
    for (;;) {
      this.#stop.throwIfAborted();
      const hasEnded = child.exitCode !== null || child.signalCode !== null;
      const answer = look();
      if (answer !== undefined) return answer;
      if (hasEnded) throw new Error(`The night ended too early: ${lastWords()}`);
      await sleep(LOOK_MS, undefined, { signal: this.#stop });
    }
  }

  #say(text: string, time = new Date()): void {
    this.#options.print(`${time.toTimeString().slice(0, 8)}  ${text}`);
  }
}

/** In the order in which they are done. */
function plannedJobs(ledger: Ledger): string[] | undefined {
  const plan = ledger.events().find(({ kind }) => kind === 'plan');
  return plan === undefined ? undefined : (detail(plan, 'jobs') as string[]);
}

function jobNow(ledger: Ledger, id: string): Job {
  const job = ledger.job(id);
  if (job === undefined) throw new Error(`The job ${id} is not in the ledger.`);
  return job;
}

/** Every job, once all have ended and the crew has found nothing else to do. */
function allFinished(ledger: Ledger): Job[] | undefined {
  const events = ledger.events();
  const last = events.findLast(({ kind }) => kind === 'job-finished')?.id ?? Infinity;
  const isIdle = events.some(({ id, kind }) => kind === 'watching' && id > last);
  const jobs = ledger.jobs();
  return isIdle && jobs.every(({ outcome }) => outcome !== null) ? jobs : undefined;
}

function detail(event: LedgerEvent, name: string): unknown {
  return (event.data as Readonly<Record<string, unknown>>)[name];
}

async function main(args: string[]): Promise<number> {
  let live: boolean;
  try {
    live = parseArgs({ args, options: { live: { type: 'boolean', default: false } } }).values.live;
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\nUsage: npm run plug-test [-- --live]`);
    return WRONG_USAGE;
  }
  const stop = new AbortController();
  // Not `once`: with Ctrl-C under `npm run`, both the terminal and npm send the signal, and a second one would kill.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => stop.abort());
  return plugTest({ live, signal: stop.signal, print: (line) => console.log(line) });
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
