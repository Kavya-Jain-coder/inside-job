import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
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
import type { SurveyOptions, WayIn } from '../burglar/breakin.ts';
import { findWaysIn } from '../burglar/mutate.ts';
import { Coder } from '../coder.ts';
import type { SonarIssue } from '../coder.ts';
import { ConfigError } from '../config.ts';
import type { Config } from '../config.ts';
import { House } from '../house.ts';
import type { Workbench } from '../house.ts';
import { GitHub, GitHubError } from '../inspector/github.ts';
import { SonarClient } from '../inspector/sonar.ts';
import type { Issue } from '../inspector/sonar.ts';
import { Ledger } from '../ledger.ts';
import type { Job, LedgerEvent } from '../ledger.ts';
import { openLog } from '../log.ts';
import type { Log } from '../log.ts';
import { writeReport } from '../report/edition.ts';
import { textsIn } from '../report/read.ts';
import { createThinkers } from './agents.ts';
import type { Thinkers } from './agents.ts';
import { mayBegin } from './human.ts';
import { lineNow, reportedIssues } from './issues.ts';
import { ShiftOver, nextStep, runJob, whyWait } from './job.ts';
import type { JobPayload, JobTools, WaitReason } from './job.ts';
import { askSonar, commentOn, lastWords, logLastWord, noAnswer, openQuestions } from './last-word.ts';
import type { LastWord, Question } from './last-word.ts';
import { JobLease, enqueue, lockOut } from './lease.ts';
import { NightPull, nightBranchIn, nightBranchName } from './night-pull.ts';
import type { NightBranch } from './night-pull.ts';
import { Heartbeat, breakerOf, dataOf, endOfShift, lookMs, sleepUntil, slowestJobMs } from './pace.ts';
import type { Breaker } from './pace.ts';
import { limitReached } from './limit.ts';
import type { LimitReached } from './limit.ts';
import { readPast } from './past.ts';
import type { Past } from './past.ts';
import {
  breaksTheRules,
  bugsToLookAt,
  jobsAfterLastLook,
  jobsAfterLook,
  jobsInOrder,
  nextIssue,
  onceMore,
  refuseThird,
  secondOpinions,
  sortFindings,
} from './plan.ts';
import type { Claim, Night, PlannedJob, Refusal, SurveyedFile } from './plan.ts';
import { LEDGER_FILE, RESTART_CAUSE_VARIABLE } from './watchman.ts';
import { finishPullRequests, forgetClosedNights, recallFiles, tellWhatWaits, withPast } from './yesterday.ts';
import type { YesterdayTools } from './yesterday.ts';

/** Tests put stand-ins and short times here. */
export type CrewOptions = Readonly<{
  tirion?: string;
  gh?: string;
  /** The first of the growing delays. */
  firstWaitMs?: number;
  pollMs?: number;
  bugsPerBatch?: number;
  /** The first rest after too many failures. */
  restMs?: number;
  /** What the last look may take on top of the time the first one took. */
  lookMarginMs?: number;
  /** How long a job with an open pull request may go on after the end of the shift. */
  overtimeMs?: number;
}>;

/** The exit codes that the watchman reads. Any other one is a crash. */
const DONE = 0;
const STAY_DOWN = 3;

/** How long a job stays reserved for a crew that no longer answers. */
const LEASE_MS = 20_000;
const RENEWALS_PER_LEASE = 4;
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS: Readonly<Record<WaitReason, number>> = { quota: 30 * 60_000, connection: 5 * 60_000 };
const FIRST_REST_MS = 30 * 60_000;
const LOOK_MARGIN_MS = 10 * 60_000;
const OVERTIME_MS = 10 * 60_000;
/** More than a small library has: picomatch has 1,933. More files are surveyed once these are dealt with. */
const BUGS_PER_BATCH = 3000;

const TIME_IS_UP = 'the time is up';

/** What the events of a survey are called when it looks at one function only. */
const LOOK_KINDS: Readonly<Record<string, string>> = { 'survey-started': 'look-started', 'survey-finished': 'look-finished' };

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
/** Who merges into the default branch, and why it is a human when it is one. */
type Merging = Readonly<{ merge: 'crew' } | { merge: 'human'; why: string }>;
/** What the night starts with: a commit, and a branch of its own when a human merges. */
type Start = Readonly<{ commit: string }> & (Readonly<{ merge: 'crew' }> | (NightBranch & Readonly<{ merge: 'human'; why: string }>));
type EndReason = 'time' | 'breaker' | 'stopped';
/** `ahead` until the last look at all files was taken, or there was no time for it. */
type LastLook = 'ahead' | 'taken' | 'skipped';
/** The files of one survey, chosen once, so that a restarted crew carries on with the same ones. */
type Batch = Readonly<{ batch: number; files: readonly string[]; issues: readonly SonarIssue[] }>;

/** Works one shift, or continues it, and returns the exit code. */
export async function runCrew(config: Config, signal: AbortSignal, options: CrewOptions = {}): Promise<number> {
  const unlock: Array<() => void> = [];
  try {
    const settings = settingsOf(config);
    const { gh, firstWaitMs } = options;
    const door = { ...(gh === undefined ? {} : { gh }), ...(firstWaitMs === undefined ? {} : { firstWaitMs }) };
    if (!(await mayBegin(config, settings.runDir, signal, door))) return DONE;
    for (const directory of [settings.runDir, config.nightDir]) {
      const release = lockOut(directory);
      if (release === undefined) throw new ConfigError(`Another crew is at work in ${directory}.`);
      unlock.push(release);
    }
    const ledger = new Ledger(join(settings.runDir, LEDGER_FILE));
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
  /** Fires when the overtime is up as well. */
  readonly #cutOff = new AbortController();
  readonly #boot: number;
  readonly #night: Night;
  readonly #pulse: Heartbeat;
  readonly #endsAt: number;
  readonly #overtimeEndsAt: number;
  readonly #queue: WorkQueue;
  readonly #tools: JobTools;
  readonly #past: Past;
  /** Undefined when the crew merges into the default branch itself. */
  #nightPull: NightPull | undefined;
  #endReason: EndReason = 'time';
  #toldOvertime = false;
  #nothingLeft = false;
  #isLooking = false;

  constructor(config: Config, settings: Settings, ledger: Ledger, signal: AbortSignal, options: CrewOptions) {
    const { nightDir, testCommand, checkCommand, secondModel, holesPerJob, gateWaitMinutes } = config;
    const { runDir, repo, project } = settings;
    this.#config = config;
    this.#settings = settings;
    this.#ledger = ledger;
    this.#signal = signal;
    this.#options = options;
    this.#house = new House(nightDir);
    const tirion = options.tirion === undefined ? {} : { command: options.tirion };
    this.#coder = new Coder({ nightDir, worker: config.coder, ...tirion });
    this.#github = new GitHub(repo, options.gh === undefined ? {} : { gh: options.gh });
    this.#sonar = new SonarClient(config.sonar);
    this.#thinkers = createThinkers({ model: config.model, nightDir, ...tirion });

    this.#boot = ledger.recordBoot(ledger.boots().length === 0 ? 'clock-in' : 'restart');
    const startedAt = ledger.boots()[0]?.startedAt ?? new Date().toISOString();
    this.#night = { id: createHash('sha256').update(`${runDir}\0${startedAt}`).digest('hex').slice(0, 10), holesPerJob };
    this.#endsAt = endOfShift(new Date(startedAt), config);
    this.#overtimeEndsAt = this.#endsAt + (options.overtimeMs ?? OVERTIME_MS);
    this.#pulse = new Heartbeat(openLog(ledger, runDir), this.#endsAt, () => this.#timeIsUp());
    this.#log = this.#pulse.log;
    this.#past = readPast({ runDir, repo, before: startedAt, ...this.#nightsToRead() });
    for (const night of this.#eventsOf('earlier-nights').flatMap((event) => textsIn(dataOf(event), 'thrownAway'))) this.#past.throwAway(night);
    const papers = join(nightDir, 'nights', this.#night.id);
    this.#queue = createWorkQueue({
      filePath: join(papers, 'queue.jsonl'),
      leaseVisibilityMs: LEASE_MS,
    });
    this.#tools = {
      project,
      testCommand,
      checkCommand,
      secondModel,
      nightDir,
      gateWaitMinutes,
      ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
      isForHuman: () => this.#nightPull !== undefined,
      ledger,
      log: this.#log,
      house: this.#house,
      coder: this.#coder,
      github: this.#github,
      sonar: this.#sonar,
      thinkers: this.#thinkers,
      mailbox: new FileAgentMailboxStore(join(papers, 'mailbox.json')),
      isOver: (hasPassed) => this.#isOver(hasPassed),
      cutOff: this.#cutOff.signal,
      wait: (why, tries, detail) => this.#wait(why, tries, detail),
    };
    const night = nightBranchIn(ledger.events());
    if (night !== undefined) this.#workOnBranch(night);
  }

  async run(): Promise<number> {
    // Killed between the last line of the log and the end of the report.
    if (this.#eventsOf('clock-out').length > 0) return this.#report();

    const stopped = (): void => this.#end('stopped');
    this.#signal.addEventListener('abort', stopped, { once: true });
    if (this.#signal.aborted) stopped();
    this.#pulse.start();
    try {
      this.#logRestart();
      await this.#clockIn();
      await this.#lookBack();
      await this.#work();
    } catch (error) {
      if (error instanceof ConfigError) this.#log('crew', `cannot go on. ${error.message}`, {});
      if (!(error instanceof ShiftOver)) throw error;
    } finally {
      this.#pulse.stop();
      this.#signal.removeEventListener('abort', stopped);
      this.#coder.dispose();
    }
    return this.#clockOut();
  }

  #end(reason: EndReason): void {
    if (this.#stop.signal.aborted) return;
    const endsInARest = reason === 'time' && this.#breaker().restsUntil >= this.#endsAt;
    this.#endReason = endsInARest ? 'breaker' : reason;
    this.#stop.abort(new ShiftOver());
    this.#tellOvertime();
  }

  /** Says once that a job goes on. Its pull request can also be opened at the very moment in which the time runs out. */
  #tellOvertime(): void {
    const minutes = Math.ceil((this.#overtimeEndsAt - Date.now()) / 60_000);
    const isDue = this.#endReason !== 'stopped' && !this.#signal.aborted && minutes > 0;
    if (this.#toldOvertime || !isDue || !this.#hasOpenPullRequest()) return;
    this.#toldOvertime = true;
    // An earlier boot can have said it.
    if (this.#ledger.events().some(({ message }) => message.startsWith(TIME_IS_UP))) return;
    this.#log('crew', `${TIME_IS_UP}; the job with the open pull request may finish, for up to ${minutes} min`, {});
  }

  #timeIsUp(): void {
    this.#end('time');
    this.#tellOvertime();
    if (Date.now() >= this.#overtimeEndsAt) this.#cutOff.abort();
  }

  /**
   * True when nothing more may be done. A timer can be early or late, so the clock decides. A job whose pull request
   * is open goes on into the overtime, because otherwise somebody has to press the last button in the morning. When
   * only the merge is left, not even the end of the overtime stops it. A stop by signal allows neither.
   */
  #isOver(hasPassed = false): boolean {
    if (Date.now() >= this.#endsAt) this.#end('time');
    if (!this.#stop.signal.aborted) return false;
    if (this.#signal.aborted || !this.#hasOpenPullRequest()) return true;
    this.#tellOvertime();
    return !hasPassed && Date.now() >= this.#overtimeEndsAt;
  }

  #checkClock(): void {
    if (this.#isOver()) throw new ShiftOver();
  }

  #jobUnderWay(): Job | undefined {
    return this.#plannedJobs().find(({ state, outcome }) => state === 'running' && outcome === null);
  }

  #hasOpenPullRequest(): boolean {
    const job = this.#jobUnderWay();
    return job !== undefined && job.pullRequest !== null;
  }

  #logRestart(): void {
    if (this.#ledger.boots().length === 1) return;
    const cause = process.env[RESTART_CAUSE_VARIABLE] === 'drill' ? 'drill' : 'crash';
    const running = this.#jobUnderWay();
    const place = running === undefined ? undefined : nextStep(running, this.#ledger.events());
    const message =
      place === undefined ? 'back at work; no job was under way' : `picked up again at step ${place.number} of ${place.of}`;
    const job = place === undefined || running === undefined ? {} : { job: running.id };
    this.#log('crew', message, { kind: 'restart', boot: this.#boot, cause, ...job, ...place });
  }

  async #clockIn(): Promise<void> {
    await this.#coder.sweep();
    const locks = await this.#house.removeStaleLocks();
    if (locks.length > 0) this.#log('crew', `removed git locks that an earlier boot left behind: ${locks.join(', ')}`, { paths: locks });
    const isBack = this.#eventsOf('clock-in').length > 0;
    // Whoever has merged the night by now may also have deleted its branch.
    if (isBack) await this.#keepNight();
    const start = await this.#patiently(async () => {
      try {
        await this.#github.checkAccess();
        if (!isBack) return await this.#start();
        await this.#house.prepare(this.#settings.target);
        return undefined;
      } catch (error) {
        if (whyWait(error) !== undefined) throw error;
        // Neither a repository that refuses the crew nor a target that cannot be installed gets better by itself.
        throw new ConfigError(`The shift cannot start: ${messageOf(error)}`, { cause: error });
      }
    });
    if (start === undefined) return;
    const { commit, ...merging } = start;
    const { hours = null, until = null } = this.#config;
    const { repo, project, runDir } = this.#settings;
    const where = merging.merge === 'human' ? `. ${merging.why}, so everything goes into ${merging.branch}, and only a human merges that` : '';
    this.#log('crew', `clocks in to work on ${repo} at ${commit.slice(0, 9)}${where}`, {
      kind: 'clock-in',
      night: nightNumber(runDir),
      hours,
      until,
      repo,
      project,
      baseCommit: commit,
      openIssues: await this.#countIssues(),
      confirmsFixes: true,
      ...merging,
    });
    if (merging.merge === 'human') this.#workOnBranch(merging);
  }

  /** Chooses who merges before anything else, and makes the branch of the night when it is a human. */
  async #start(): Promise<Start> {
    const merging = await this.#chooseMerging();
    const { name: into, commit } = await this.#house.prepare(this.#settings.target);
    if (merging.merge === 'crew') return { commit, ...merging };
    const branch = nightBranchName(this.#settings.runDir, this.#night.id);
    // A crew that was killed right here finds its branch again, at the commit it was made from.
    const base = await this.#github.createNightBranch(this.#house.path, branch, commit);
    return { commit: base, ...merging, branch, into };
  }

  async #chooseMerging(): Promise<Merging> {
    const { merge } = this.#config;
    if (merge === 'human') return { merge, why: 'INSIDE_JOB_MERGE says human' };
    const { branch, approvals } = await this.#github.approvalsWanted();
    if (approvals === 0) return { merge: 'crew' };
    const why = `${branch} wants ${count(approvals, 'approval')}`;
    if (merge === undefined) return { merge: 'human', why };
    throw new ConfigError(`INSIDE_JOB_MERGE (--merge) is crew, but ${why}, so GitHub would refuse every merge. Use human, or leave it out.`);
  }

  // The night's own branch

  /** From now on it is the base of everything. */
  #workOnBranch(night: NightBranch): void {
    this.#house.workOn(night.branch);
    this.#github.workInto(night.branch);
    this.#nightPull = new NightPull(night, this.#tools);
  }

  /** Keeps the night's pull request up to date. The shift is over once somebody has merged or closed it. */
  async #keepNight(): Promise<void> {
    const nightPull = this.#nightPull;
    if (nightPull === undefined) return;
    const found = await this.#patiently(async () => {
      try {
        return await nightPull.keep();
      } catch (error) {
        if (whyWait(error) !== undefined || !(error instanceof GitHubError)) throw error;
        // The work can go on, and the next job or the end of the night tries again.
        this.#log('inspector', `could not look after the pull request of the night: ${error.message}`, {});
        return undefined;
      }
    });
    if (found !== 'decided') return;
    this.#end('stopped');
    throw new ShiftOver();
  }

  // Earlier nights

  /** A crew that was killed goes on with the nights it knew at clock-in. */
  #nightsToRead(): Readonly<{ only?: readonly string[] }> {
    const [known] = this.#eventsOf('earlier-nights');
    if (known !== undefined) return { only: textsIn(dataOf(known), 'nights') };
    return this.#config.fresh ? { only: [] } : {};
  }

  /** Finishes what earlier nights left open and tells what still waits for the human, before anything new begins. */
  async #lookBack(): Promise<void> {
    if (this.#eventsOf('earlier-nights').length > 0) return;
    const { nights, unreadable } = this.#past;
    this.#pulse.doing = 'looking at what earlier nights left';
    for (const { night, why } of unreadable) this.#log('crew', `goes on without the ledger of ${night}: ${why}`, { night });
    const { project, ledger, log, github, sonar, gateWaitMinutes, pollMs } = this.#tools;
    const tools: YesterdayTools = {
      project,
      ledger,
      log,
      github,
      sonar,
      gateWaitMinutes,
      ...(pollMs === undefined ? {} : { pollMs }),
      patiently: (work) => this.#patiently(work),
      checkClock: () => this.#checkClock(),
    };
    const thrownAway = await forgetClosedNights(this.#past, tools);
    await finishPullRequests(this.#past, tools);
    await tellWhatWaits(this.#past, (files) => this.#patiently(() => this.#textsNow(files)), tools);
    const { fresh } = this.#config;
    const message = fresh ? 'starts afresh and reads no earlier night' : `knows ${count(nights.length, 'earlier night')}`;
    const { totals } = this.#past;
    this.#log('crew', message, { kind: 'earlier-nights', nights, unreadable: unreadable.map(({ night }) => night), fresh, totals, thrownAway });
  }

  /** The files as they are on the default branch, after the pull requests of earlier nights were merged. */
  async #textsNow(files: readonly string[]): Promise<Map<string, string>> {
    const name = `before-${this.#night.id}`;
    const { path } = await this.#house.openWorkbench(name);
    const there = files.filter((file) => existsSync(join(path, file)));
    const texts = new Map(there.map((file) => [file, readFileSync(join(path, file), 'utf8')]));
    await this.#house.closeWorkbench(name);
    return texts;
  }

  /** Works until the shift is over, which arrives as `ShiftOver`. */
  async #work(): Promise<void> {
    for (;;) {
      this.#checkClock();
      await this.#keepNight();
      const begun = this.#jobUnderWay();
      if (begun !== undefined) await this.#runJob(begun);
      else if (this.#isLookDue()) await this.#takeLastLook();
      // Without a next job there is nothing to rest for.
      else if (this.#limitReached() !== undefined || !(await this.#rest())) await this.#goOn();
    }
  }

  /** The next job, or else the next thing that can bring new jobs: more files, second opinions, and the last look. */
  async #goOn(): Promise<void> {
    // The time for the last look can come while SonarQube has no answer yet.
    if (!(await this.#askAgain())) return;
    const lastLook = this.#lastLook();
    if (lastLook !== 'taken') await this.#followUp();
    const reached = this.#limitReached();
    if (reached !== undefined) return this.#takeNoMoreJobs(reached, lastLook);
    const job = this.#nextJob();
    if (job !== undefined && this.#hasTimeForAJob()) return this.#runJob(job);
    if (lastLook === 'taken') return this.#idle(job);
    if (job === undefined) {
      if (this.#hasTimeToSurvey() && (await this.#surveyNext())) return;
      if (this.#askForSecondOpinions()) return;
    }
    return lastLook === 'ahead' ? this.#takeLastLook() : this.#idle(job);
  }

  async #idle(job: Job | undefined): Promise<void> {
    await this.#watch(job === undefined ? 'every job has ended and no file is left to survey' : 'no job that is left would end in time');
  }

  async #watch(why: string): Promise<void> {
    this.#pulse.doing = `watching: ${why}`;
    this.#log('crew', this.#pulse.doing, { kind: 'watching', why });
    await sleepUntil(this.#endsAt, this.#stop.signal);
  }

  // The spending limit

  #limitReached(): LimitReached | undefined {
    return limitReached(this.#ledger.events(), this.#config.maxCostUsd);
  }

  /** Goes on as if no job were left. More files are not surveyed, because the Scout's plan for them needs a model. */
  async #takeNoMoreJobs(reached: LimitReached, lastLook: LastLook): Promise<void> {
    // An earlier boot can have said it. A human can start the night again with another limit.
    if (!this.#eventsOf('spending-limit').some((event) => dataOf(event)['maxCostUsd'] === reached.maxCostUsd)) {
      const jobsLeft = this.#plannedJobs().filter(({ state, outcome }) => outcome === null && state !== 'replaced').length;
      const message = `takes no new job: ${reached.why}; ${count(jobsLeft, 'job')} left`;
      this.#log('crew', message, { kind: 'spending-limit', ...reached, jobsLeft });
    }
    if (lastLook === 'ahead') return this.#takeLastLook();
    return this.#watch('the spending limit lets no new job begin');
  }

  // SonarQube's last word

  /**
   * Asks what came of each merged renovation. Returns false when the last look has to come before the answer. It says
   * nothing about the branch of a night, so then nobody asks.
   */
  async #askAgain(): Promise<boolean> {
    if (this.#nightPull !== undefined) return true;
    for (const question of openQuestions(this.#ledger)) {
      this.#pulse.doing = `asking SonarQube what came of: ${question.job.title}`;
      const patienceMs = this.#config.gateWaitMinutes * 60_000;
      const lookInMs = Math.max(0, this.#lookBy() - Date.now());
      const word = await this.#answerTo(question, Math.min(patienceMs, lookInMs));
      if (word === undefined) {
        this.#checkClock();
        if (lookInMs < patienceMs) return false;
        const why = `SonarQube did not analyse the merge within ${this.#config.gateWaitMinutes} minutes`;
        logLastWord(question, noAnswer(question), this.#log, why);
      }
    }
    await this.#patiently(() => this.#passOnAnswers(false));
    return true;
  }

  /** Logs the answer when there is one. Returns undefined when it is worth asking again, or too late. */
  async #answerTo(question: Question, limitMs: number): Promise<LastWord | undefined> {
    const { project, sonar, house, pollMs } = this.#tools;
    const tools = { project, sonar, house, ledger: this.#ledger, signal: this.#stop.signal, ...(pollMs === undefined ? {} : { pollMs }) };
    let why = '';
    const word = await this.#patiently(async () => {
      try {
        return await askSonar(question, limitMs, tools);
      } catch (error) {
        if (whyWait(error) !== undefined) throw error;
        // Something is wrong with this one question, which is no reason to lose the night.
        why = messageOf(error);
        return noAnswer(question);
      }
    });
    if (word !== undefined) logLastWord(question, word, this.#log, why);
    return word;
  }

  /** Tells the pull requests, and leaves to the human what two repairs did not solve. */
  async #passOnAnswers(isLast: boolean): Promise<void> {
    const told = new Set(this.#ledger.events().map((event) => dataOf(event)['told']));
    for (const word of lastWords(this.#ledger.events())) {
      if (word.gone !== null && !told.has(word.renovation)) await this.#comment(word, isLast);
      if (word.gone === false) await this.#refuseThird(word);
    }
  }

  async #comment(word: LastWord, isLast: boolean): Promise<void> {
    const { number, renovation } = word;
    try {
      await this.#github.comment(number, commentOn(word));
      this.#log('inspector', `told pull request ${number} what SonarQube says now`, { told: renovation });
    } catch (error) {
      if (!(error instanceof GitHubError) || (error.outage && !isLast)) throw error;
      this.#log('inspector', `could not comment on pull request ${number}: ${error.message}`, { told: renovation });
    }
  }

  async #refuseThird({ renovation, number, url, current, analysed }: LastWord): Promise<void> {
    const payload = this.#ledger.job(renovation)?.payload as JobPayload | undefined;
    if (payload === undefined || current?.repaired === undefined || analysed === null) return;
    const text = await this.#house.textAt(analysed, payload.file);
    this.#leaveAlone({ ...refuseThird(payload, current, text, number, this.#night), pullRequest: url });
  }

  /** The issue as it is now, when one more repair of it is due after this renovation. */
  #dueOnceMore(renovation: string): SonarIssue | undefined {
    const word = lastWords(this.#ledger.events()).find((candidate) => candidate.renovation === renovation);
    const current = word?.current ?? undefined;
    if (word === undefined || current === undefined || current.repaired !== undefined) return undefined;
    return withRepair(current, word);
  }

  /** Nobody asks any more once the shift is over. */
  async #closeQuestions(): Promise<void> {
    if (this.#nightPull !== undefined) return;
    for (const question of openQuestions(this.#ledger)) {
      logLastWord(question, noAnswer(question), this.#log, 'the shift was over before SonarQube had an answer');
    }
    await this.#passOnAnswers(true);
  }

  // Rests

  /** Rests when too many jobs in a row have failed. Returns false when there is no need to. */
  async #rest(): Promise<boolean> {
    const breaker = this.#breaker();
    if (breaker.isDue) this.#startRest(breaker);
    const { restsUntil } = this.#breaker();
    if (Date.now() >= restsUntil) return false;
    this.#pulse.doing = 'resting, because too many jobs in a row failed';
    await this.#pause(restsUntil);
    return true;
  }

  #startRest({ failures, rests }: Breaker): void {
    const growing = (this.#options.restMs ?? FIRST_REST_MS) * 2 ** rests;
    const ms = Math.max(0, Math.min(growing, this.#endsAt - Date.now()));
    const message = `${failures} jobs in a row failed; rests for ${Math.ceil(ms / 60_000)} min before the next one`;
    this.#log('crew', message, { kind: 'breaker', failures, ms });
  }

  #breaker(): Breaker {
    const jobs = new Map(this.#plannedJobs().map((job) => [job.id, job]));
    return breakerOf(this.#ledger.events(), (id) => {
      const job = jobs.get(id);
      // A renovation that had to be refused because its alarms failed is the same failure, not another one.
      return job !== undefined && !(job.kind === 'renovate' && this.#hasFailedAlarm(job));
    });
  }

  /** Sleeps until then, and takes the last look when its time comes: the Burglar needs neither a model nor a rest. */
  async #pause(until: number): Promise<void> {
    // The end of the shift does not wake a job that may go on after it.
    const signal = this.#hasOpenPullRequest() ? this.#signal : this.#stop.signal;
    for (;;) {
      const lookBy = this.#isLooking || this.#stop.signal.aborted ? Infinity : this.#lookBy();
      await sleepUntil(Math.min(until, lookBy), signal);
      this.#checkClock();
      if (Date.now() >= until) return;
      const { doing } = this.#pulse;
      await this.#takeLastLook();
      this.#pulse.doing = doing;
    }
  }

  // Jobs

  async #runJob(job: Job): Promise<void> {
    this.#pulse.doing = `at work on: ${job.title}`;
    enqueue(this.#queue, job);
    const lease = new JobLease(this.#queue, job.id, this.#boot, () => {
      this.#log('crew', 'the hold on the job ran out, as it does when the computer sleeps; took the same job again', { job: job.id });
    });
    await lease.take(LEASE_MS / RENEWALS_PER_LEASE, () => this.#isOver());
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

  /** After the last look only its own jobs are left: they hold the same holes in the code as it is now. */
  #nextJob(): Job | undefined {
    const [look] = this.#eventsOf('last-look');
    const wanted = this.#lastLook() === 'taken' && look !== undefined ? (dataOf(look)['jobs'] as string[]) : undefined;
    return this.#plannedJobs().find(({ id, outcome }) => outcome === null && (wanted === undefined || wanted.includes(id)));
  }

  /** A job must end before the last look has to begin, or before the shift ends when that look was taken. */
  #hasTimeForAJob(): boolean {
    const lastLook = this.#lastLook();
    // Without a last look nothing needs the time that is left.
    if (lastLook === 'skipped') return true;
    const limit = lastLook === 'taken' ? this.#endsAt : this.#lookBy();
    return Date.now() + slowestJobMs(this.#ledger.events()) <= limit;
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
    const { file, function: name } = payload;
    this.#pulse.doing = `looking again at ${name ?? file}`;
    try {
      return await this.#patiently(async () => {
        const bench = await this.#house.openWorkbench(lookName(id));
        const whole = this.#readFile(bench, file);
        const keys = new Set(whole.waysIn.map(({ key }) => key));
        const before = this.#ledger.breakIns().filter((entry) => entry.file === file && !keys.has(entry.key));
        const known = new Set(before.flatMap((entry) => entry.function ?? []));
        const again = this.#dueOnceMore(id);
        const next = again === undefined ? payload : onceMore(payload, again, whole.text);
        const wanted = new Set([payload, next].flatMap((about) => bugsToLookAt(about, whole.waysIn, whole.text, known)));
        const waysIn = whole.waysIn.filter((bug) => wanted.has(bug));
        // To the report, a survey is a look at a whole file, after which its other holes no longer count.
        const log: Log = (role, message, { files: _, ...data } = {}) => {
          const kind = LOOK_KINDS[data.kind ?? ''];
          const place = { file, function: name, renovation: id };
          const more = data.kind === 'survey-finished' ? { replaces: this.#missedAmong(payload.bugs) } : this.#breakInsBefore();
          this.#log(role, message, kind === undefined ? data : { ...data, kind, ...place, ...more });
        };
        const logEnd = !this.#eventsOf('look-finished').some((event) => dataOf(event)['renovation'] === id);
        const missed = await this.#plant(bench, waysIn, { signal: this.#stop.signal, log, logEnd });
        const called = this.#calledHarmless().filter((bug) => bug.file === file);
        return jobsAfterLook(next, { ...whole, waysIn, missed }, called, this.#night);
      });
    } catch (error) {
      if (!(error instanceof SurveyError)) throw error;
      this.#log('burglar', `could not look at ${file} again: ${error.message}`, { file });
      return [];
    }
  }

  /** Tells the break-ins of a planned look from the earlier ones, which can have planted the very same bugs. */
  #breakInsBefore(): { breakInsBefore: number } {
    return { breakInsBefore: this.#ledger.breakIns().length };
  }

  #missedAmong(bugs: readonly WayIn[]): string[] {
    const keys = new Set(bugs.map(({ key }) => key));
    return this.#ledger.breakIns().filter(({ key, verdict }) => verdict === 'got-away' && keys.has(key)).map(({ key }) => key);
  }

  /** Each in the code it was found in. A bug that a second opinion found a test for is not among them. */
  #calledHarmless(): WayIn[] {
    const jobs = this.#ledger.jobs();
    const merged = new Set(jobs.filter(({ outcome }) => outcome === 'merged').map(({ id }) => id));
    const proofs = this.#eventsOf('proof').filter((event) => merged.has(event.job ?? '') && dataOf(event)['green'] === true);
    const caught = new Set(proofs.flatMap((event) => dataOf(event)['caught'] as string[]));
    const payloads = jobs.map((job) => job.payload as JobPayload);
    const told = this.#eventsOf('harmless').map((event) => String(dataOf(event)['key']));
    const keys = new Set([...told, ...payloads.flatMap(({ harmless }) => harmless)].filter((key) => !caught.has(key)));
    return payloads.flatMap(({ bugs }) => bugs.filter(({ key }) => keys.has(key)));
  }

  /** Plans one more job for every harmless bug, once a night. Returns false when there is nothing to ask. */
  #askForSecondOpinions(): boolean {
    if (this.#ledger.events().some((event) => event.role === 'scout' && dataOf(event)['opinion'] === 2)) return false;
    const claims = this.#eventsOf('harmless').flatMap((event): Claim[] => {
      const { key, reason } = dataOf(event);
      const payload = this.#ledger.job(event.job ?? '')?.payload as JobPayload | undefined;
      const bug = payload?.bugs.find((candidate) => candidate.key === key);
      return payload === undefined || bug === undefined ? [] : [{ payload, bug, reason: String(reason) }];
    });
    const jobs = this.#queueJobs(secondOpinions(claims, this.#night));
    this.#log('scout', `${count(claims.length, 'bug')} called harmless, ${count(jobs.length, 'job')} for a second opinion`, { jobs, opinion: 2 });
    return jobs.length > 0;
  }

  async #plan({ batch, issues }: Batch, files: readonly SurveyedFile[]): Promise<void> {
    const recalled = recallFiles(files, this.#past, { ledger: this.#ledger, log: this.#log });
    const found = sortFindings(recalled, issues, this.#night);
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
  #leaveAlone({ issue, why, job, pullRequest }: Refusal): void {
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
    this.#ledger.updateJob(id, { state: 'finished', outcome: 'needs-human', reason: why, ...(pullRequest === undefined ? {} : { pullRequest }) });
  }

  // Surveys

  /** Surveys the next files and plans their jobs. Returns false when there are none left. */
  async #surveyNext(): Promise<boolean> {
    if (this.#nothingLeft) return false;
    this.#pulse.doing = 'surveying';
    const batch = this.#openBatch() ?? (await this.#patiently(() => this.#chooseBatch()));
    if (batch === undefined) return false;
    const files = await this.#tryTwice(() => this.#surveyBatch(batch, this.#stop.signal));
    if (files instanceof SurveyError) this.#giveUpOn(batch, files);
    else await this.#plan(batch, files);
    await this.#house.closeWorkbench(this.#surveyName(batch.batch));
    return true;
  }

  /** Tests that fail once by chance must not end the night. When they fail again, nothing can be learned from them. */
  async #tryTwice<T>(look: () => Promise<T>): Promise<T | SurveyError> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#patiently(look);
      } catch (error) {
        if (!(error instanceof SurveyError)) throw error;
        this.#log('burglar', `the survey stopped: ${error.message}`, { attempt });
        if (attempt > 1) return error;
      }
    }
  }

  #giveUpOn({ batch, files }: Batch, error: SurveyError): void {
    const isFirst = batch === 1;
    // The first files stay to be surveyed, for when the human has repaired the target and starts the night again.
    this.#log('burglar', `gave up on ${files.join(', ')}`, { batch, givenUp: true, ...(isFirst ? { tryAgain: true } : {}) });
    if (isFirst) throw new ConfigError(`Nothing can be surveyed. ${error.message}`, { cause: error });
  }

  // The last look

  #lastLook(): LastLook {
    const [event] = this.#eventsOf('last-look');
    if (event === undefined) return 'ahead';
    return dataOf(event)['skipped'] === undefined ? 'taken' : 'skipped';
  }

  /** How long the last look takes, or undefined when no file has been surveyed yet. */
  #lookMs(): number | undefined {
    return lookMs(this.#ledger.events(), this.#ledger.breakIns(), defaultCopyCount());
  }

  get #lookMarginMs(): number {
    return this.#options.lookMarginMs ?? LOOK_MARGIN_MS;
  }

  /** When the last look has to begin at the latest. `Infinity` when there is none ahead. */
  #lookBy(): number {
    const ms = this.#lastLook() === 'ahead' ? this.#lookMs() : undefined;
    return ms === undefined ? Infinity : this.#endsAt - ms - this.#lookMarginMs;
  }

  /** Also when a killed crew was in the middle of it. */
  #isLookDue(): boolean {
    return Date.now() >= this.#lookBy() || (this.#lastLook() === 'ahead' && this.#lastSurveyEvents().length > 0);
  }

  #lastSurveyEvents(): LedgerEvent[] {
    return this.#ledger.events().filter(({ kind, data }) => kind.startsWith('survey-') && (data as { last?: unknown }).last === true);
  }

  /** More files take about as long as those so far, and make the last look longer by the same time. */
  #hasTimeToSurvey(): boolean {
    return Date.now() + 2 * (this.#lookMs() ?? 0) <= this.#lookBy();
  }

  /** Measures the night with the yardstick it started with: every file of the first surveys, in the code as it is now. */
  async #takeLastLook(): Promise<void> {
    const skipped = this.#whyNoLastLook();
    if (skipped !== undefined) {
      this.#log('scout', `no last look at the files: ${skipped}`, { kind: 'last-look', jobs: [], skipped });
      return;
    }
    this.#pulse.doing = 'taking the last look';
    this.#isLooking = true;
    try {
      const files = await this.#tryTwice(() => this.#lookAtAll());
      if (files instanceof SurveyError) {
        const why = 'the tests were not green on the code as it is now';
        this.#log('scout', `gave up on the last look: ${why}`, { kind: 'last-look', jobs: [], skipped: why });
      } else {
        this.#planAfterLastLook(files);
      }
      await this.#house.closeWorkbench(this.#lastLookName());
    } finally {
      this.#isLooking = false;
    }
  }

  #whyNoLastLook(): string | undefined {
    const ms = this.#lookMs();
    if (ms === undefined) return 'no file was surveyed';
    if (this.#lastSurveyEvents().length > 0) return undefined;
    const [plan] = this.#eventsOf('plan');
    // Its time had come before the first job could begin.
    if (plan !== undefined && Date.parse(plan.time) >= this.#lookBy()) return 'the shift is too short for one';
    return this.#endsAt - Date.now() < ms ? 'the work before it took too long' : undefined;
  }

  async #lookAtAll(): Promise<SurveyedFile[]> {
    const bench = await this.#house.openWorkbench(this.#lastLookName());
    const files = this.#plannedFiles().filter((file) => existsSync(join(bench.path, file)));
    const read = files.map((file) => this.#readFile(bench, file));
    const log: Log = (role, message, data = {}) => {
      const more = data.kind === 'survey-started' ? this.#breakInsBefore() : {};
      this.#log(role, message, data.kind?.startsWith('survey-') === true ? { ...data, last: true, ...more } : data);
    };
    const logEnd = this.#lastSurveyEvents().at(-1)?.kind === 'survey-started';
    const waysIn = read.flatMap((file) => file.waysIn);
    const missed = await this.#plant(bench, waysIn, { signal: this.#stop.signal, log, logEnd });
    return read.map((file) => ({ ...file, missed }));
  }

  #planAfterLastLook(files: readonly SurveyedFile[]): void {
    const jobs = this.#ledger.jobs();
    const settled = jobs.filter((job) => job.kind === 'wire' && isSettled(job)).flatMap((job) => (job.payload as JobPayload).bugs);
    const recalled = files.map((file) => withPast(file, this.#past, this.#ledger));
    const ids = this.#queueJobs(jobsAfterLastLook(recalled, [...this.#calledHarmless(), ...settled], this.#night));
    for (const { id, kind, state, outcome } of jobs) {
      // Its holes are in the new jobs, as they are in today's code.
      if (kind === 'wire' && state === 'queued' && outcome === null && !ids.includes(id)) this.#ledger.updateJob(id, { state: 'replaced' });
    }
    const summary = `took a last look at ${count(files.length, 'file')}: ${count(ids.length, 'job')} for the holes nobody has dealt with`;
    this.#log('scout', summary, { kind: 'last-look', jobs: ids });
  }

  /** The files of every survey that was finished and planned. */
  #plannedFiles(): string[] {
    const planned = new Set(this.#eventsOf('plan').map((event) => dataOf(event)['batch']));
    const chosen = this.#ledger.events().map(dataOf).filter(({ batch, files }) => planned.has(batch) && Array.isArray(files));
    return [...new Set(chosen.flatMap(({ files }) => files as string[]))];
  }

  #lastLookName(): string {
    return `last-${this.#night.id}`;
  }

  // More files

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
    const reported = await this.#openIssuesIn(bench);
    // Issues of earlier nights whose repair this night merged. One that got its second repair is not tried again.
    const words = new Map(lastWords(this.#ledger.events()).map((word) => [word.current?.key, word]));
    const issues = reported.flatMap(({ file, line, key, rule, severity, message }): SonarIssue[] => {
      const word = words.get(key);
      if (file === null || !bugs.has(file) || word?.current?.repaired !== undefined) return [];
      const issue = { key, rule, severity, message, file, line: line ?? undefined };
      return [word === undefined ? issue : withRepair(issue, word)];
    });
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

  /** The open issues, at their lines in the workbench. One whose line is not there any more is left out. */
  async #openIssuesIn(bench: Workbench): Promise<readonly Issue[]> {
    const { project } = this.#settings;
    if (this.#nightPull === undefined) return this.#sonar.openIssues(project);
    const { issues, textOf } = await reportedIssues({ ...this.#tools, signal: this.#stop.signal, events: this.#ledger.events() });
    const files = new Set(issues.flatMap(({ file }) => file ?? []));
    const texts = new Map<string, string>();
    for (const file of files) texts.set(file, await textOf(file));
    return issues.flatMap((issue) => {
      const { file, line } = issue;
      if (file === null || line === null) return [issue];
      const path = join(bench.path, file);
      const now = lineNow(file, line, texts.get(file) ?? '', existsSync(path) ? readFileSync(path, 'utf8') : '');
      return now === undefined ? [] : [{ ...issue, line: now }];
    });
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
    const last = this.#ledger.events().findLast(({ kind }) => kind.startsWith('survey-'));
    const logEnd = last?.kind === 'survey-started' && JSON.stringify(dataOf(last)['files']) === JSON.stringify(files);
    const missed = await this.#plant(bench, read.flatMap(({ waysIn }) => waysIn), { signal, log: this.#log, logEnd });
    return read.map((file) => ({ ...file, missed }));
  }

  #readFile(bench: Workbench, file: string): Omit<SurveyedFile, 'missed'> {
    const text = readFileSync(join(bench.path, file), 'utf8');
    const suiteHash = hashTestSuite(bench.path, this.#config.testCommand);
    return { file, text, suiteHash, waysIn: findWaysIn(file, text, suiteHash) };
  }

  /** Returns the keys of the bugs that the tests missed. Those the ledger knows already are not planted again. */
  async #plant(bench: Workbench, waysIn: readonly WayIn[], how: Pick<SurveyOptions, 'signal' | 'log' | 'logEnd'>): Promise<Set<string>> {
    const { nightDir, testCommand } = this.#config;
    const copies = openScratchCopies(bench.path, defaultCopyCount(), nightDir);
    try {
      const { breakIns } = await survey(waysIn, { copies, testCommand, ledger: this.#ledger, boot: this.#boot, ...how });
      return new Set(breakIns.filter(({ verdict }) => verdict === 'got-away').map(({ key }) => key));
    } finally {
      closeScratchCopies(nightDir);
    }
  }

  #surveyName(batch: number): string {
    return `survey-${this.#night.id}-${batch}`;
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
    this.#checkClock();
    const growing = (this.#options.firstWaitMs ?? FIRST_WAIT_MS) * 2 ** tries;
    const end = this.#hasOpenPullRequest() ? this.#overtimeEndsAt : this.#endsAt;
    const ms = Math.max(0, Math.min(growing, LONGEST_WAIT_MS[why], end - Date.now()));
    const what = why === 'quota' ? 'Tirion is out of quota' : 'no connection';
    this.#log('crew', `${what}, next try in ${Math.ceil(ms / 1000)} s: ${detail}`, { kind: 'wait', why, ms });
    const until = Date.now() + ms;
    // The Burglar needs no model, so it goes on while Tirion cannot.
    if (why === 'quota') await this.#surveyMeanwhile(ms);
    await this.#pause(until);
  }

  async #surveyMeanwhile(ms: number): Promise<void> {
    if (this.#stop.signal.aborted || this.#nothingLeft || this.#lastLook() === 'taken' || !this.#hasTimeToSurvey()) return;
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
    await this.#closeQuestions();
    const isStopped = (): boolean => this.#signal.aborted;
    const firstWaitMs = this.#options.firstWaitMs ?? FIRST_WAIT_MS;
    await this.#nightPull?.finish({ until: this.#overtimeEndsAt, isStopped, firstWaitMs });
    const reason = this.#endReason;
    const openIssues = await this.#countIssues();
    this.#log('crew', `clocks out: ${reason}`, { kind: 'clock-out', reason, openIssues });
    return this.#report();
  }

  async #report(): Promise<number> {
    await writeReport(this.#ledger, this.#settings.runDir, (facts) => this.#thinkers.writeEdition(facts));
    return DONE;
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

function withRepair(issue: SonarIssue, { number, url }: LastWord): SonarIssue {
  return { ...issue, repaired: { number, url } };
}

/** A last look plans no new job for its holes: it waits for the human, or it is still under way. */
function isSettled({ state, outcome }: Job): boolean {
  return outcome === 'needs-human' || (outcome === null && state === 'running');
}

function lookName(job: string): string {
  return `look-${job}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function count(number: number, word: string): string {
  return `${number} ${word}${number === 1 ? '' : 's'}`;
}
