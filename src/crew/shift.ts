import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { FileAgentMailboxStore, createWorkQueue } from '@future-agi/omega-core';
import type { WorkQueue } from '@future-agi/omega-core';
import {
  SurveyError,
  closeScratchCopies,
  defaultCopyCount,
  hashTestSuite,
  openScratchCopies,
  survey,
} from '../burglar/breakin.ts';
import type { WayIn } from '../burglar/breakin.ts';
import { findWaysIn } from '../burglar/mutate.ts';
import { Coder } from '../coder.ts';
import type { SonarIssue } from '../coder.ts';
import { ConfigError } from '../config.ts';
import type { Config } from '../config.ts';
import { House } from '../house.ts';
import type { Workbench } from '../house.ts';
import { GitHub } from '../inspector/github.ts';
import { SonarClient } from '../inspector/sonar.ts';
import { Ledger } from '../ledger.ts';
import type { Job, LedgerEvent } from '../ledger.ts';
import { openLog } from '../log.ts';
import type { Log } from '../log.ts';
import { writeReport } from '../report/edition.ts';
import { createThinkers } from './agents.ts';
import type { Thinkers } from './agents.ts';
import { ShiftOver, nextStep, runJob, whyWait } from './job.ts';
import type { JobPayload, JobTools, WaitReason } from './job.ts';
import { JobLease, enqueue, lockOut } from './lease.ts';
import { breaksTheRules, bugsToLookAt, jobsAfterLook, jobsInOrder, nextIssue, sortFindings } from './plan.ts';
import type { PlannedJob, Refusal, SurveyedFile } from './plan.ts';
import { RESTART_CAUSE_VARIABLE } from './watchman.ts';

/** Tests put stand-ins and short times here. */
export type CrewOptions = Readonly<{
  tirion?: string;
  gh?: string;
  /** How long a job stays reserved for a crew that no longer answers. */
  leaseMs?: number;
  /** The first of the growing delays. */
  firstWaitMs?: number;
  pollMs?: number;
  bugsPerBatch?: number;
}>;

/** The exit codes that the watchman reads. Any other one is a crash. */
const DONE = 0;
const STAY_DOWN = 3;

const LEASE_MS = 20_000;
const RENEWALS_PER_LEASE = 4;
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS: Readonly<Record<WaitReason, number>> = { quota: 30 * 60_000, connection: 5 * 60_000 };
const TICK_MS = 1000;
/** Below the ten minutes that the log may be silent. */
const LONGEST_SILENCE_MS = 9 * 60_000;
const FAILURES_IN_A_ROW = 3;
/** About as many bugs as a small library has. More files are surveyed once these are dealt with. */
const BUGS_PER_BATCH = 1500;

const SCRIPT = /\.[cm]?[jt]sx?$/;
const NOT_SOURCE = /\.d\.[cm]?ts$|[._-](?:test|spec)\.[cm]?[jt]sx?$|\.config\.[cm]?[jt]s$/;
const NOT_SOURCE_FOLDERS: ReadonlySet<string> = new Set([
  'node_modules',
  'test',
  'tests',
  'spec',
  'specs',
  '__tests__',
  '__mocks__',
  'fixtures',
  'bench',
  'benchmark',
  'benchmarks',
  'example',
  'examples',
  'docs',
  'dist',
  'build',
  'coverage',
]);

type Settings = Readonly<{ target: string; runDir: string; repo: string; project: string }>;
type EndReason = 'time' | 'breaker' | 'stopped';
type EventData = Readonly<Record<string, unknown>>;
/** The files of one survey, chosen once, so that a restarted crew carries on with the same ones. */
type Batch = Readonly<{ batch: number; files: readonly string[]; issues: readonly SonarIssue[] }>;

/** Works one shift, or continues it, and returns the exit code. */
export async function runCrew(config: Config, signal: AbortSignal, options: CrewOptions = {}): Promise<number> {
  const unlock: Array<() => void> = [];
  try {
    const settings = settingsOf(config);
    for (const directory of [settings.runDir, config.nightDir]) {
      const release = lockOut(directory);
      if (release === undefined) throw new ConfigError(`Another crew is at work in ${directory}.`);
      unlock.push(release);
    }
    const ledger = new Ledger(join(settings.runDir, 'ledger.db'));
    try {
      return await new Shift(config, settings, ledger, signal, options).run();
    } finally {
      ledger.close();
    }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(error.message);
    return STAY_DOWN;
  } finally {
    for (const release of unlock) release();
  }
}

function settingsOf({ target, runDir, repo, sonar: { project } }: Config): Settings {
  if (target === undefined) throw new ConfigError('The crew needs INSIDE_JOB_TARGET (--target).');
  if (runDir === undefined) throw new ConfigError('The crew needs INSIDE_JOB_RUN_DIR (--run-dir).');
  if (repo === undefined) throw new ConfigError('The crew needs INSIDE_JOB_REPO (--repo).');
  if (project === undefined) throw new ConfigError('The crew needs SONAR_PROJECT.');
  return { target, runDir, repo, project };
}

class Shift {
  readonly #config: Config;
  readonly #settings: Settings;
  readonly #ledger: Ledger;
  readonly #signal: AbortSignal;
  readonly #options: CrewOptions;
  readonly #log: Log;
  readonly #house: House;
  readonly #coder: Coder;
  readonly #github: GitHub;
  readonly #sonar: SonarClient;
  readonly #thinkers: Thinkers;
  readonly #stop = new AbortController();
  readonly #boot: number;
  /** Tells this night's jobs from those of every other night. */
  readonly #night: string;
  readonly #endsAt: number;
  readonly #queue: WorkQueue;
  readonly #tools: JobTools;
  #endReason: EndReason = 'time';
  #lastLineAt = Date.now();
  #doing = 'getting ready';
  #nothingLeft = false;

  constructor(config: Config, settings: Settings, ledger: Ledger, signal: AbortSignal, options: CrewOptions) {
    const { nightDir, testCommand, checkCommand, gateWaitMinutes } = config;
    const { runDir, repo, project } = settings;
    this.#config = config;
    this.#settings = settings;
    this.#ledger = ledger;
    this.#signal = signal;
    this.#options = options;
    const log = openLog(ledger, runDir);
    this.#log = (role, message, data) => {
      this.#lastLineAt = Date.now();
      log(role, message, data);
    };
    this.#house = new House(nightDir);
    const tirion = options.tirion === undefined ? {} : { command: options.tirion };
    this.#coder = new Coder({ nightDir, worker: config.coder, ...tirion });
    this.#github = new GitHub(repo, options.gh === undefined ? {} : { gh: options.gh });
    this.#sonar = new SonarClient(config.sonar);
    this.#thinkers = createThinkers({ model: config.model, nightDir, ...tirion });

    this.#boot = ledger.recordBoot(ledger.boots().length === 0 ? 'clock-in' : 'restart');
    const startedAt = ledger.boots()[0]?.startedAt ?? new Date().toISOString();
    this.#night = createHash('sha256').update(`${runDir}\0${startedAt}`).digest('hex').slice(0, 10);
    this.#endsAt = endOfShift(new Date(startedAt), config);
    const papers = join(nightDir, 'nights', this.#night);
    this.#queue = createWorkQueue({
      filePath: join(papers, 'queue.jsonl'),
      leaseVisibilityMs: options.leaseMs ?? LEASE_MS,
    });
    this.#tools = {
      project,
      testCommand,
      checkCommand,
      nightDir,
      gateWaitMinutes,
      ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
      ledger,
      log: this.#log,
      house: this.#house,
      coder: this.#coder,
      github: this.#github,
      sonar: this.#sonar,
      thinkers: this.#thinkers,
      mailbox: new FileAgentMailboxStore(join(papers, 'mailbox.json')),
      stop: this.#stop.signal,
      wait: (why, tries, detail) => this.#wait(why, tries, detail),
    };
  }

  async run(): Promise<number> {
    const clockOut = this.#eventsOf('clock-out').at(-1);
    // Killed between the last line of the log and the report.
    if (clockOut !== undefined) return this.#report(dataOf(clockOut)['reason'] === 'breaker' ? 'breaker' : 'time');

    const stopped = (): void => this.#end('stopped');
    this.#signal.addEventListener('abort', stopped, { once: true });
    if (this.#signal.aborted) stopped();
    const timer = setInterval(() => this.#tick(), TICK_MS);
    try {
      this.#tick();
      this.#logRestart();
      await this.#clockIn();
      await this.#work();
    } catch (error) {
      if (error instanceof ConfigError) this.#log('crew', `cannot go on. ${error.message}`, {});
      if (!(error instanceof ShiftOver)) throw error;
    } finally {
      clearInterval(timer);
      this.#signal.removeEventListener('abort', stopped);
      this.#coder.dispose();
    }
    return this.#clockOut();
  }

  #end(reason: EndReason): void {
    if (this.#stop.signal.aborted) return;
    this.#endReason = reason;
    this.#stop.abort(new ShiftOver());
  }

  /** Looks at the clock on the wall, because a timer stands still while the computer sleeps. */
  #tick(): void {
    if (Date.now() >= this.#endsAt) this.#end('time');
    if (Date.now() - this.#lastLineAt >= LONGEST_SILENCE_MS) {
      this.#log('crew', `still ${this.#doing}`, { kind: 'watching', why: this.#doing });
    }
  }

  #logRestart(): void {
    if (this.#ledger.boots().length === 1) return;
    const cause = process.env[RESTART_CAUSE_VARIABLE] === 'drill' ? 'drill' : 'crash';
    const running = this.#plannedJobs().find(({ state, outcome }) => state === 'running' && outcome === null);
    const place = running === undefined ? undefined : nextStep(running, this.#ledger.events());
    const message =
      place === undefined ? 'back at work; no job was under way' : `picked up again at step ${place.number} of ${place.of}`;
    const job = place === undefined || running === undefined ? {} : { job: running.id };
    this.#log('crew', message, { kind: 'restart', boot: this.#boot, cause, ...job, ...place });
  }

  async #clockIn(): Promise<void> {
    await this.#coder.sweep();
    const { commit } = await this.#patiently(async () => {
      try {
        await this.#github.checkAccess();
        return await this.#house.prepare(this.#settings.target);
      } catch (error) {
        if (whyWait(error) !== undefined) throw error;
        // Neither a repository that refuses the crew nor a target that cannot be installed gets better by itself.
        throw new ConfigError(`The shift cannot start: ${messageOf(error)}`, { cause: error });
      }
    });
    if (this.#eventsOf('clock-in').length > 0) return;
    const { hours = null, until = null } = this.#config;
    const { repo, runDir } = this.#settings;
    this.#log('crew', `clocks in to work on ${repo} at ${commit.slice(0, 9)}`, {
      kind: 'clock-in',
      night: nightNumber(runDir),
      hours,
      until,
      repo,
      baseCommit: commit,
      openIssues: await this.#countIssues(),
    });
  }

  /** Works until the shift is over, which arrives as `ShiftOver`. */
  async #work(): Promise<void> {
    for (;;) {
      this.#stop.signal.throwIfAborted();
      if (this.#hasTripped()) return;
      await this.#followUp();
      const job = this.#plannedJobs().find(({ outcome }) => outcome === null);
      if (job !== undefined) await this.#runJob(job);
      else if (this.#nothingLeft || !(await this.#surveyNext())) await this.#idle();
    }
  }

  async #idle(): Promise<void> {
    this.#doing = 'watching: every job has ended and no file is left to survey';
    this.#log('crew', this.#doing, { kind: 'watching', why: 'every job has ended and no file is left to survey' });
    await sleep(Math.max(0, this.#endsAt - Date.now()), undefined, { signal: this.#stop.signal }).catch(() => undefined);
    // The timer can be early by a moment, and then the clock decides.
    this.#end('time');
  }

  // Jobs

  async #runJob(job: Job): Promise<void> {
    this.#doing = `at work on: ${job.title}`;
    enqueue(this.#queue, job);
    const lease = new JobLease(this.#queue, job.id, `crew-${process.pid}`, () => {
      this.#log('crew', 'the hold on the job ran out, as it does when the computer sleeps; took the same job again', { job: job.id });
    });
    const leaseMs = this.#options.leaseMs ?? LEASE_MS;
    await lease.take(leaseMs / RENEWALS_PER_LEASE, this.#stop.signal);
    let settle = (): void => lease.release();
    try {
      const ending = await runJob(job, this.#tools);
      if (ending === undefined) this.#stop.signal.throwIfAborted();
      if (ending === undefined) throw new Error(`The job ${job.id} stopped without an ending.`);
      settle = ending.outcome === 'needs-human' ? () => lease.fail(ending.reason) : () => lease.complete();
    } finally {
      settle();
    }
  }

  /** The planned jobs in the order they are done. What follows a renovation goes before everything that was planned earlier. */
  #plannedJobs(): Job[] {
    const order = this.#ledger.events().reduce<string[]>((ids, event) => {
      const { jobs, after } = dataOf(event);
      if (event.role !== 'scout' || !Array.isArray(jobs)) return ids;
      return after === undefined ? [...ids, ...(jobs as string[])] : [...(jobs as string[]), ...ids];
    }, []);
    const rows = new Map(this.#ledger.jobs().map((job) => [job.id, job]));
    return order.flatMap((id) => rows.get(id) ?? []);
  }

  #hasTripped(): boolean {
    const failures = this.#failuresInARow();
    if (failures < FAILURES_IN_A_ROW) return false;
    if (this.#eventsOf('breaker').length === 0) {
      this.#log('crew', `${failures} jobs in a row failed, so no new work is started`, { kind: 'breaker', failures });
    }
    this.#end('breaker');
    return true;
  }

  #failuresInARow(): number {
    const jobs = new Map(this.#plannedJobs().map((job) => [job.id, job]));
    let failures = 0;
    for (const event of this.#eventsOf('job-finished')) {
      const job = jobs.get(event.job ?? '');
      // A renovation that had to be refused because its alarms failed is the same failure, not another one.
      if (job === undefined || (job.kind === 'renovate' && this.#hasFailedAlarm(job))) continue;
      failures = job.outcome === 'needs-human' ? failures + 1 : 0;
    }
    return failures;
  }

  #hasFailedAlarm({ payload }: Job): boolean {
    const { file, function: name } = payload as JobPayload;
    return this.#ledger.jobs().some((job) => {
      const other = job.payload as JobPayload;
      return job.kind === 'wire' && job.outcome === 'needs-human' && other.file === file && other.function === name;
    });
  }

  // Planning

  /** Queues the jobs, and then logs their order. Until that line is written the plan does not exist and is made again. */
  #queueJobs(jobs: readonly PlannedJob[]): string[] {
    for (const job of jobs) {
      this.#ledger.addJob(job);
      enqueue(this.#queue, job);
    }
    return jobs.map(({ id }) => id);
  }

  /** Plans what comes after each renovation that has ended. */
  async #followUp(): Promise<void> {
    const followed = new Set(this.#ledger.events().map((event) => dataOf(event)['after']));
    const ended = this.#plannedJobs().filter(({ id, kind, outcome }) => kind === 'renovate' && outcome !== null && !followed.has(id));
    for (const job of ended) {
      const payload = job.payload as JobPayload;
      const isMerged = job.outcome === 'merged';
      const unchanged = this.#hasFailedAlarm(job) ? [] : nextIssue(payload, this.#night);
      const jobs = this.#queueJobs(isMerged ? await this.#lookAgain(job.id, payload) : unchanged);
      const next = jobs.length === 0 ? 'nothing follows' : `${jobs.length} more to do there first`;
      this.#log('scout', `after "${job.title}": ${next}`, { jobs, after: job.id });
      if (isMerged) await this.#house.closeWorkbench(lookName(job.id));
    }
  }

  /** A renovation is new code, and new code can have new holes. */
  async #lookAgain(id: string, payload: JobPayload): Promise<PlannedJob[]> {
    const { file } = payload;
    this.#doing = `looking again at ${payload.function ?? file}`;
    try {
      return await this.#patiently(async () => {
        const bench = await this.#house.openWorkbench(lookName(id));
        const whole = this.#readFile(bench, file);
        const keys = new Set(whole.waysIn.map(({ key }) => key));
        const before = this.#ledger.breakIns().filter((entry) => entry.file === file && !keys.has(entry.key));
        const known = new Set(before.flatMap((entry) => entry.function ?? []));
        const waysIn = bugsToLookAt(payload, whole.waysIn, whole.text, known);
        // To the report, a survey is a look at a whole file, after which its other holes no longer count.
        const log: Log = (role, message, data = {}) => {
          const isSurvey = data.kind?.startsWith('survey-') === true;
          this.#log(role, message, isSurvey ? { ...data, kind: 'note', function: payload.function } : data);
        };
        const missed = await this.#plant(bench, waysIn, this.#stop.signal, log);
        return jobsAfterLook(payload, { ...whole, waysIn, missed }, this.#calledHarmless(file), this.#night);
      });
    } catch (error) {
      if (!(error instanceof SurveyError)) throw error;
      this.#log('burglar', `could not look at ${file} again: ${error.message}`, { file });
      return [];
    }
  }

  #calledHarmless(file: string): WayIn[] {
    const payloads = this.#ledger.jobs().map((job) => job.payload as JobPayload);
    const told = this.#eventsOf('harmless').map((event) => String(dataOf(event)['key']));
    const keys = new Set([...told, ...payloads.flatMap(({ harmless }) => harmless)]);
    return payloads.filter((payload) => payload.file === file).flatMap(({ bugs }) => bugs.filter(({ key }) => keys.has(key)));
  }

  async #plan({ batch, issues }: Batch, files: readonly SurveyedFile[]): Promise<void> {
    const found = sortFindings(files, issues, this.#night);
    const units = [...found.renovations, ...found.rests].map(({ unit }) => unit);
    const { order, source } = await this.#thinkers.planShift(units);
    // The Scout's own fallback starts with the most holes. The crew starts with the fewest.
    const picked = source === 'model' ? order.map(({ id }) => id) : [];
    if (breaksTheRules(found, picked)) {
      this.#log('crew', 'the Scout put other holes before a SonarQube issue; the issues stay first', { picked });
    }
    const jobs = this.#queueJobs(jobsInOrder(found, picked, this.#night));
    for (const refusal of found.refusals) this.#leaveAlone(refusal);
    const summary = `${count(jobs.length, 'job')} planned: ${count(found.renovations.length, 'function')} with SonarQube issues first`;
    this.#log('scout', summary, { kind: 'plan', jobs, source, batch });
  }

  /** An issue that no job may touch. The human reads about a function that is too complex in the report. */
  #leaveAlone({ issue, why, job }: Refusal): void {
    if (job === undefined) {
      this.#log('scout', `leaves ${issue.rule} at ${issue.file}:${issue.line ?? '-'} alone. ${why}`, { issue: issue.key, why });
      return;
    }
    if (!this.#ledger.addJob(job) && this.#ledger.job(job.id)?.outcome !== null) return;
    const { id, kind, title, payload } = job;
    const { file, function: name } = payload;
    const data = { job: id, jobKind: kind, title, file, function: name, holes: [], issue };
    this.#log('crew', `leaves a job to the human: ${title}`, { kind: 'job-started', ...data });
    this.#log('crew', `${title}: needs-human. ${why}`, { kind: 'job-finished', job: id, outcome: 'needs-human', reason: why });
    this.#ledger.updateJob(id, { state: 'finished', outcome: 'needs-human', reason: why });
  }

  // Surveys

  /** Surveys the next files and plans their jobs. Returns false when there are none left. */
  async #surveyNext(): Promise<boolean> {
    this.#doing = 'surveying';
    const batch = this.#openBatch() ?? (await this.#patiently(() => this.#chooseBatch()));
    if (batch === undefined) return false;
    const files = await this.#surveyTwice(batch);
    if (files === undefined) {
      this.#log('burglar', `gave up on ${batch.files.join(', ')}`, { batch: batch.batch, givenUp: true });
    } else {
      await this.#plan(batch, files);
    }
    await this.#house.closeWorkbench(this.#surveyName(batch.batch));
    return true;
  }

  /** Tests that fail once by chance must not end the night. When they fail again, nothing can be learned from them. */
  async #surveyTwice(batch: Batch): Promise<SurveyedFile[] | undefined> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#patiently(() => this.#surveyBatch(batch, this.#stop.signal));
      } catch (error) {
        if (!(error instanceof SurveyError)) throw error;
        this.#log('burglar', `the survey stopped: ${error.message}`, { attempt });
        if (attempt === 1) continue;
        if (batch.batch > 1) return undefined;
        // The files stay to be surveyed, for when the human has repaired the target and starts the night again.
        this.#log('burglar', 'gave up on the first survey', { batch: batch.batch, givenUp: true, tryAgain: true });
        throw new ConfigError(`Nothing can be surveyed. ${error.message}`, { cause: error });
      }
    }
  }

  /** The batch that was chosen and is not planned yet. */
  #openBatch(): Batch | undefined {
    const events = this.#ledger.events().map((event) => ({ kind: event.kind, data: dataOf(event) }));
    const last = events.findLast(({ data }) => data['batch'] !== undefined);
    const isOpen = last !== undefined && last.kind !== 'plan' && last.data['givenUp'] !== true;
    return isOpen ? (last.data as Batch) : undefined;
  }

  #surveyedFiles(): Set<string> {
    const events = this.#ledger.events().map(dataOf);
    const notDone = new Set(events.filter(({ tryAgain }) => tryAgain === true).map(({ batch }) => batch));
    const chosen = events.filter(({ batch, files }) => Array.isArray(files) && batch !== undefined && !notDone.has(batch));
    return new Set(chosen.flatMap(({ files }) => files as string[]));
  }

  /** Files with a SonarQube issue come first, and then the smallest. */
  async #chooseBatch(): Promise<Batch | undefined> {
    const numbers = this.#ledger.events().map((event) => Number(dataOf(event)['batch'] ?? 0));
    const batch = numbers.reduce((highest, number) => Math.max(highest, number), 0) + 1;
    const bench = await this.#house.openWorkbench(this.#surveyName(batch));
    const surveyed = this.#surveyedFiles();
    const waiting = this.#candidates(bench).filter((file) => !surveyed.has(file));
    const bugs = new Map(waiting.flatMap((file) => this.#countBugs(bench, file)));
    if (bugs.size === 0) {
      await this.#house.closeWorkbench(this.#surveyName(batch));
      this.#nothingLeft = true;
      return undefined;
    }
    const reported = await this.#sonar.openIssues(this.#settings.project);
    const issues = reported.flatMap(({ file, line, key, rule, severity, message }) =>
      file === null || !bugs.has(file) ? [] : [{ key, rule, severity, message, file, line: line ?? undefined }],
    );
    const hasIssue = (file: string): boolean => issues.some((issue) => issue.file === file);
    const sizeOf = (file: string): number => bugs.get(file) ?? 0;
    const sorted = [...bugs.keys()].toSorted((a, b) => Number(hasIssue(b)) - Number(hasIssue(a)) || sizeOf(a) - sizeOf(b));
    let total = 0;
    const files = sorted.filter((file, index) => {
      total += sizeOf(file);
      return index === 0 || total <= (this.#options.bugsPerBatch ?? BUGS_PER_BATCH);
    });
    const chosen = { batch, files, issues: issues.filter((issue) => files.includes(issue.file)) };
    this.#log('burglar', `picks ${files.join(', ')} for tonight's round ${batch}`, chosen);
    return chosen;
  }

  #candidates(bench: Workbench): string[] {
    const wanted = this.#config.files.map((file) => posix.normalize(file));
    const missing = wanted.find((file) => !existsSync(join(bench.path, file)));
    if (missing !== undefined) throw new ConfigError(`INSIDE_JOB_FILES (--files) names ${missing}, which the target does not have.`);
    return wanted.length === 0 ? sourceFiles(bench.path, '') : [...new Set(wanted)];
  }

  #countBugs(bench: Workbench, file: string): Array<[string, number]> {
    try {
      const bugs = findWaysIn(file, readFileSync(join(bench.path, file), 'utf8'), '').length;
      return bugs === 0 ? [] : [[file, bugs]];
    } catch (error) {
      if (!(error instanceof SurveyError)) throw error;
      this.#log('burglar', `skips ${file}: ${error.message}`, { file });
      return [];
    }
  }

  async #surveyBatch({ batch, files }: Batch, signal: AbortSignal): Promise<SurveyedFile[]> {
    // Its commit is kept, so merges in the meantime do not change the bugs that were planted already.
    const bench = await this.#house.openWorkbench(this.#surveyName(batch));
    const read = files.map((file) => this.#readFile(bench, file));
    const missed = await this.#plant(bench, read.flatMap(({ waysIn }) => waysIn), signal, this.#log);
    return read.map((file) => ({ ...file, missed }));
  }

  #readFile(bench: Workbench, file: string): Omit<SurveyedFile, 'missed'> {
    const text = readFileSync(join(bench.path, file), 'utf8');
    const suiteHash = hashTestSuite(bench.path, this.#config.testCommand);
    return { file, text, suiteHash, waysIn: findWaysIn(file, text, suiteHash) };
  }

  /** Returns the keys of the bugs that the tests missed. Those the ledger knows already are not planted again. */
  async #plant(bench: Workbench, waysIn: readonly WayIn[], signal: AbortSignal, log: Log): Promise<Set<string>> {
    const { nightDir, testCommand } = this.#config;
    const copies = openScratchCopies(bench.path, defaultCopyCount(), nightDir);
    try {
      const { breakIns } = await survey(waysIn, { copies, testCommand, ledger: this.#ledger, boot: this.#boot, log, signal });
      return new Set(breakIns.filter(({ verdict }) => verdict === 'got-away').map(({ key }) => key));
    } finally {
      closeScratchCopies(nightDir);
    }
  }

  #surveyName(batch: number): string {
    return `survey-${this.#night}-${batch}`;
  }

  // Waiting

  async #patiently<T>(work: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries += 1) {
      try {
        return await work();
      } catch (error) {
        const why = whyWait(error);
        if (why === undefined) throw error;
        await this.#wait(why, tries, messageOf(error));
      }
    }
  }

  async #wait(why: WaitReason, tries: number, detail: string): Promise<void> {
    this.#stop.signal.throwIfAborted();
    const growing = (this.#options.firstWaitMs ?? FIRST_WAIT_MS) * 2 ** tries;
    const ms = Math.max(0, Math.min(growing, LONGEST_WAIT_MS[why], this.#endsAt - Date.now()));
    const what = why === 'quota' ? 'Tirion is out of quota' : 'no connection';
    this.#log('crew', `${what}, next try in ${Math.ceil(ms / 1000)} s: ${detail}`, { kind: 'wait', why, ms });
    const until = Date.now() + ms;
    // The Burglar needs no model, so it goes on while Tirion cannot.
    if (why === 'quota') await this.#surveyMeanwhile(ms);
    await sleep(Math.max(0, until - Date.now()), undefined, { signal: this.#stop.signal }).catch(() => undefined);
    this.#stop.signal.throwIfAborted();
  }

  async #surveyMeanwhile(ms: number): Promise<void> {
    if (this.#nothingLeft) return;
    const waited = AbortSignal.timeout(Math.round(ms));
    try {
      const batch = this.#openBatch() ?? (await this.#chooseBatch());
      if (batch !== undefined) await this.#surveyBatch(batch, AbortSignal.any([waited, this.#stop.signal]));
    } catch (error) {
      const canWait = error instanceof SurveyError || whyWait(error) !== undefined;
      if (canWait) this.#log('burglar', `the survey can wait: ${messageOf(error)}`, {});
      else if (!waited.aborted && !this.#stop.signal.aborted) throw error;
    }
  }

  // The end

  async #clockOut(): Promise<number> {
    const reason = this.#endReason;
    const openIssues = await this.#countIssues();
    this.#log('crew', `clocks out: ${reason}`, { kind: 'clock-out', reason, openIssues });
    return this.#report(reason);
  }

  async #report(reason: EndReason): Promise<number> {
    await writeReport(this.#ledger, this.#settings.runDir, (facts) => this.#thinkers.writeEdition(facts));
    return reason === 'breaker' ? STAY_DOWN : DONE;
  }

  /** SonarQube's total on the default branch. Null when it does not answer, which must never read as zero. */
  async #countIssues(): Promise<number | null> {
    try {
      return (await this.#sonar.openIssues(this.#settings.project)).length;
    } catch (error) {
      this.#log('inspector', `could not count SonarQube's open issues: ${messageOf(error)}`, {});
      return null;
    }
  }

  #eventsOf(kind: string): LedgerEvent[] {
    return this.#ledger.events().filter((event) => event.kind === kind);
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

function sourceFiles(root: string, folder: string): string[] {
  const entries = readdirSync(join(root, folder), { withFileTypes: true }).filter(({ name }) => !name.startsWith('.'));
  return entries.flatMap((entry) => {
    const path = posix.join(folder, entry.name);
    if (entry.isDirectory()) return NOT_SOURCE_FOLDERS.has(entry.name) ? [] : sourceFiles(root, path);
    return entry.isFile() && SCRIPT.test(entry.name) && !NOT_SOURCE.test(entry.name) ? [path] : [];
  });
}

/** The 7 of `runs/2026-12-22-7`, or the whole name of any other directory. */
function nightNumber(runDir: string): number | string {
  const number = /^\d{4}-\d\d-\d\d-(\d+)$/.exec(basename(runDir))?.[1];
  return number === undefined ? basename(runDir) : Number(number);
}

function lookName(job: string): string {
  return `look-${job}`;
}

function dataOf(event: LedgerEvent): EventData {
  return (event.data ?? {}) as EventData;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function count(number: number, word: string): string {
  return `${number} ${word}${number === 1 ? '' : 's'}`;
}
