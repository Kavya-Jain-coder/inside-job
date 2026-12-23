import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import {
  AgentWorkflowRunner,
  CommandSubagentRunner,
  LocalSandbox,
  createOmega,
  createShellSubagentProfile,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
} from '@future-agi/omega-core';
import type { AgentWorkflowCheckpoint, FileAgentMailboxStore } from '@future-agi/omega-core';
import {
  LEFT_OUT,
  SurveyError,
  closeScratchCopies,
  confirm,
  defaultCopyCount,
  openScratchCopies,
} from '../burglar/breakin.ts';
import type { Confirmation, FunctionPlace, WayIn } from '../burglar/breakin.ts';
import { findAgain, functionsIn } from '../burglar/mutate.ts';
import { sayChange } from '../burglar/words.ts';
import { locksmithTask, renovatorTask } from '../coder.ts';
import type { BugVerdict, Coder, Hole, Remark, SonarIssue, WorkerResult, WorkerRole } from '../coder.ts';
import {
  alarmFile,
  alarmThatFailed,
  changes,
  commit,
  enforce,
  onlyAddsLines,
  startAlarmFile,
  supportedNode,
} from '../house.ts';
import type { House, Workbench } from '../house.ts';
import type { CommitChecks } from '../inspector/checks.ts';
import { GitHubError } from '../inspector/github.ts';
import type { GitHub } from '../inspector/github.ts';
import { SonarError } from '../inspector/sonar.ts';
import type { CommitGate, SonarClient } from '../inspector/sonar.ts';
import type { Job, Ledger, LedgerEvent } from '../ledger.ts';
import type { Log, Role } from '../log.ts';
import { codeSpan, inSlug, withoutEnding } from '../text.ts';
import type { Failure, Thinkers } from './agents.ts';
import { lineNow, reportedIssues } from './issues.ts';

export type JobKind = 'wire' | 'renovate';

/** What the shift writes down about a job when it plans it. */
export type JobPayload = Readonly<{
  file: string;
  /** Null when the bugs sit outside any function. */
  function: string | null;
  /** The hash of the file's text that `bugs` point into. */
  fileHash: string;
  /** The hash of the function's own text, by which a later night knows it again. Older ledgers do not have it. */
  functionHash?: string;
  /** The holes of a `wire` job. For a `renovate` job, every bug that can be planted in the function. */
  bugs: readonly WayIn[];
  /** Keys of bugs that Tirion already called harmless before a renovation gave them new keys. */
  harmless: readonly string[];
  /** Only a `renovate` job has one. */
  issue?: SonarIssue;
  /** Other issues in the same function. Each gets a job of its own after this one. */
  later?: readonly SonarIssue[];
  /** Only a second opinion has these: why Tirion called each bug harmless, by the key of the bug. */
  doubted?: Readonly<Record<string, string>>;
}>;

export type Outcome = 'merged' | 'needs-human' | 'harmless';
export type Ending = Readonly<{
  outcome: Outcome;
  reason: string;
  /** Set when Tirion said that the issue cannot be fixed here. Nothing failed then. */
  refused?: true;
}>;
export type WaitReason = 'quota' | 'connection';

export type JobTools = Readonly<{
  /** The key of the target's project in SonarQube. */
  project: string;
  /** The fast tests, run for every planted bug. */
  testCommand: readonly string[];
  /** The full check, run once for each proof. */
  checkCommand: readonly string[];
  /** The model for second opinions. Undefined asks the usual one. */
  secondModel?: string | undefined;
  nightDir: string;
  gateWaitMinutes: number;
  pollMs?: number;
  /** True when the job goes into the branch of the night, which only a human merges. */
  isForHuman?(): boolean;
  ledger: Ledger;
  log: Log;
  house: House;
  coder: Coder;
  github: GitHub;
  sonar: SonarClient;
  thinkers: Thinkers;
  mailbox: FileAgentMailboxStore;
  /**
   * True when the job may not go on: the step under way is finished, and no other one starts. A job with an open
   * pull request gets some time after clock-out. `hasPassed` means that only the merge is left to do.
   */
  isOver(hasPassed: boolean): boolean;
  /** Ends Tirion's work, for when that time is up too. */
  cutOff: AbortSignal;
  /** Returns when it is time to try again. Throws `ShiftOver` when the shift ends first. */
  wait(why: WaitReason, tries: number, detail: string): Promise<void>;
}>;

/** The shift ended before the job did. Everything the job needs to go on is in the ledger. */
export class ShiftOver extends Error {
  override readonly name = 'ShiftOver';

  constructor() {
    super('The shift is over.');
  }
}

/** Something the job needs is out of reach for now, which says nothing about the job. */
class OutOfReach extends Error {
  override readonly name = 'OutOfReach';
  readonly why: WaitReason;

  constructor(why: WaitReason, detail: string) {
    super(detail);
    this.why = why;
  }
}

type StepName = 'case' | 'fit' | 'prove' | 'renovate' | 'prove-again' | 'open' | 'gate' | 'merge' | 'close';
type Step = Readonly<{ name: StepName; role: Role }>;
export type StepPlace = Readonly<{ step: string; number: number; of: number }>;

const STEPS: readonly Step[] = [
  { name: 'case', role: 'burglar' },
  { name: 'fit', role: 'locksmith' },
  { name: 'prove', role: 'burglar' },
  { name: 'renovate', role: 'renovator' },
  { name: 'prove-again', role: 'burglar' },
  { name: 'open', role: 'inspector' },
  { name: 'gate', role: 'inspector' },
  { name: 'merge', role: 'inspector' },
  { name: 'close', role: 'crew' },
];
const ONLY_WITH_ISSUE: ReadonlySet<StepName> = new Set(['renovate', 'prove-again']);

const TRIES = 3;
const CHECK_LIMIT_MINUTES = 10;
const BUGS_PER_COPY = 4;
/** The clients stop up to one poll before their limit. */
const SLICE_IS_OVER = 0.75;
const OUTPUT_TAIL = 4000;
const LONGEST_REASON = 500;
const LONGEST_TITLE = 100;
const LONGEST_SUBJECT = 72;
/** A longer function is not quoted whole, because Tirion can open the file. */
const LONGEST_SOURCE_LINES = 120;

const REWRITTEN =
  'An earlier repair of this night rewrote the line that SonarQube reported. Whether the issue is still there shows only after your merge, so nothing was changed.';

/** How git and npm word a lost connection. The clients of GitHub and SonarQube mark their own. */
const NETWORK_TROUBLE = [
  /could not resolve (?:host|proxy)|name resolution/i,
  /failed to connect|couldn't connect/i,
  /connection (?:timed out|reset|refused|closed)|operation timed out/i,
  /network is (?:unreachable|down)|no route to host/i,
  /early eof|hung up unexpectedly/i,
  /returned error: (?:429|5\d\d)/i,
  /ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN/i,
];

/** Why an error is worth waiting out, or undefined when waiting cannot help. */
export function whyWait(error: unknown): WaitReason | undefined {
  if (error instanceof OutOfReach) return error.why;
  // A SurveyError quotes the output of the target's tests, which can be about a connection of their own.
  if (!(error instanceof Error) || error instanceof SurveyError) return undefined;
  const busy = error instanceof SonarError && (error.unreachable || error.status === 429 || (error.status ?? 0) >= 500);
  const outage = error instanceof GitHubError && error.outage;
  const isCutOff = NETWORK_TROUBLE.some((words) => words.test(error.message));
  return busy || outage || isCutOff ? 'connection' : undefined;
}

/**
 * Such as `Catch 4 bugs the tests missed in parse() near line 1208`, or `Fix parse(): ` and SonarQube's own sentence.
 * `caught` is known once the tests are written.
 */
export function titleOf({ bugs, issue, doubted, ...place }: JobPayload, caught?: number): string {
  if (issue !== undefined) {
    const sentence = onOneLine(issue.message).replace(/\.$/, '');
    const again = issue.repaired === undefined ? '' : ' once more';
    return shortAtWord(`Fix ${placeName(place)}${again}: ${sentence === '' ? issue.rule : sentence}`, LONGEST_TITLE);
  }
  const line = bugs[0]?.line;
  const near = line === undefined ? '' : ` near line ${line}`;
  const where = `in ${placeName(place)}${near}`;
  if (doubted !== undefined && caught === undefined) return `Doubt ${count(bugs.length, 'bug')} called harmless ${where}`;
  return `Catch ${count(caught ?? bugs.length, 'bug')} the tests missed ${where}`;
}

export function placeName({ file, function: name }: Readonly<{ file: string; function: string | null }>): string {
  return name === null || name === '(anonymous)' ? file : `${onOneLine(name).slice(0, 40)}()`;
}

/** The step where the job goes on: the one that was interrupted, or the one after the last that finished. */
export function nextStep(job: Job, events: readonly LedgerEvent[]): StepPlace | undefined {
  const steps = stepsOf(job.payload as JobPayload);
  const started = events.findLast((event) => event.kind === 'step-started' && event.job === job.id);
  const last = steps.findIndex(({ name }) => name === (started?.data as { step?: unknown } | undefined)?.step);
  const index = last !== -1 && hasFinished(steps[last]?.name ?? 'close', job.id, events) ? last + 1 : Math.max(last, 0);
  const step = steps[index];
  return step === undefined ? undefined : { step: step.name, number: index + 1, of: steps.length };
}

/**
 * Waits in slices of a minute, so that the end of the shift does not have to wait for the whole limit. `goesOn` is
 * asked after each slice without an answer.
 */
export async function untilDecided<T extends CommitGate | CommitChecks>(
  minutes: number,
  ask: (limitMinutes: number) => Promise<T>,
  goesOn: () => boolean,
): Promise<T> {
  for (let left = minutes; ; left -= 1) {
    const slice = Math.min(1, left);
    const asked = performance.now();
    const answer = await ask(slice);
    // An answer before the limit is final: waiting longer cannot change it.
    const early = performance.now() - asked < slice * SLICE_IS_OVER * 60_000;
    if (answer.status !== 'none' || early || !goesOn() || left <= 1) return answer;
  }
}

/** Runs the target's full check in a copy of `directory`. Returns what is wrong, or undefined when it is green. */
export async function fullCheck(
  directory: string,
  command: readonly string[],
  nightDir: string,
): Promise<string | undefined> {
  const [program = '', ...args] = command;
  const [copy] = openScratchCopies(directory, 1, proofDirectory(nightDir));
  // It runs the target's code, so it sees none of the crew's environment.
  const sandbox = new LocalSandbox({ mode: 'local', root: copy?.directory ?? '', inheritEnv: false });
  try {
    const run = await new CommandSubagentRunner().run({
      task: 'Run the full check.',
      sandbox,
      profile: createShellSubagentProfile({
        id: 'full-check',
        name: "The target's full check",
        command: program,
        args,
        timeoutMs: CHECK_LIMIT_MINUTES * 60_000,
      }),
    });
    if (run.status === 'succeeded') return undefined;
    const problem = run.timedOut ? `did not finish in ${CHECK_LIMIT_MINUTES} minutes` : `failed with exit code ${run.exitCode}`;
    const output = `${run.stdout}\n${run.stderr}`.trim().slice(-OUTPUT_TAIL);
    return `The full check (${command.join(' ')}) ${problem}. The end of its output:\n${output}`;
  } finally {
    await sandbox.dispose();
    closeScratchCopies(proofDirectory(nightDir));
  }
}

/** Runs the job, or continues it after its last checkpoint. Undefined when the shift ended before the job did. */
export async function runJob(job: Job, tools: JobTools): Promise<Ending | undefined> {
  return new JobRun(job, tools).run();
}

type Proof = Readonly<{
  green: boolean;
  caught: readonly string[];
  stillOpen: readonly string[];
  /** Set when the proof failed. */
  problem: string | undefined;
}>;

/** What the job knows between two steps, and between two tries inside a step. Saved after every change. */
type Progress = {
  /** From 1. It goes up when Tirion has to try again. */
  attempt: number;
  /** The bugs as they are in today's code, under the keys of the survey. */
  bugs: WayIn[];
  /** Bugs in the function of a `renovate` job that the tests miss and nobody called harmless. */
  open: WayIn[];
  issue?: SonarIssue;
  /** The Locksmith's one file, which later jobs for the same function add to. */
  alarm?: string;
  /** The latest try whose changes are in the workbench. */
  worked?: number;
  /** The latest try that passed its proof and is committed. */
  proven?: number;
  /** What went wrong with the try before this one. */
  findings?: string;
  /** Why Tirion stopped before it was done, when it did. */
  stoppedBecause?: string | undefined;
  /** How long the target's full check took the last time. */
  checkMs?: number;
  claims: Record<string, Pick<BugVerdict, 'test' | 'harmless'>>;
  caught: string[];
  harmless: string[];
  published?: { attempt: number; number: number; url: string; head: string; title: string };
  passed?: { gate: CommitGate; checks: CommitChecks };
  ending?: Ending;
};

/** A row of the ledger's `checkpoints` holds one of the two. */
type Saved = Readonly<{ workflow?: AgentWorkflowCheckpoint; progress?: Progress }>;

class JobRun {
  readonly #job: Job;
  readonly #payload: JobPayload;
  readonly #tools: JobTools;
  readonly #worker: WorkerRole;
  readonly #progress: Progress;
  #lastCheckpoint: AgentWorkflowCheckpoint | undefined;
  #sequence: number;

  constructor(job: Job, tools: JobTools) {
    this.#job = job;
    this.#payload = job.payload as JobPayload;
    this.#tools = tools;
    this.#worker = this.#payload.issue === undefined ? 'locksmith' : 'renovator';
    const rows = tools.ledger.checkpoints(job.id);
    const saved = rows.map((row) => row.body as Saved);
    this.#sequence = (rows.at(-1)?.sequence ?? 0) + 1;
    this.#lastCheckpoint = saved.findLast((entry) => entry.workflow !== undefined)?.workflow;
    this.#progress = saved.findLast((entry) => entry.progress !== undefined)?.progress ?? {
      attempt: 1,
      bugs: [],
      open: [],
      claims: {},
      caught: [],
      harmless: [],
    };
  }

  async run(): Promise<Ending | undefined> {
    await this.#start();
    if (!this.#hasFinished('close')) await this.#runWorkflow();
    const { ending } = this.#progress;
    if (ending === undefined || !this.#hasFinished('close')) return undefined;
    this.#finish(ending);
    return ending;
  }

  async #start(): Promise<void> {
    const { id, kind, title } = this.#job;
    const { file, function: name, bugs, issue } = this.#payload;
    const { ledger, mailbox } = this.#tools;
    ledger.updateJob(id, { state: 'running' });
    if (!this.#hasLogged('job-started')) {
      const holes = issue === undefined ? bugs.map((bug) => bug.key) : [];
      const about = issue === undefined ? this.#opinion() : { issue };
      const data = { jobKind: kind, title, file, function: name, holes, ...about };
      this.#log('crew', `takes a job: ${title}`, 'job-started', data);
    }
    if ((await mailbox.getSession(id)) !== undefined) return;
    await mailbox.saveSession({
      id,
      objective: title,
      participants: [
        { role: 'main', endpoint: mailboxName('burglar') },
        { role: 'worker', endpoint: mailboxName(this.#worker) },
        // In a `renovate` job the Locksmith vouches for the alarms.
        ...(this.#worker === 'locksmith' ? [] : [{ role: 'worker' as const, endpoint: mailboxName('locksmith') }]),
        { role: 'reviewer', endpoint: mailboxName('inspector') },
      ],
    });
  }

  /** The event goes first: once the ledger calls the job finished, no crew looks at it again. */
  #finish({ outcome, reason, refused }: Ending): void {
    if (!this.#hasLogged('job-finished')) {
      // By now fewer bugs can be left than the job began with, and the pull request says how many.
      const title = this.#progress.published?.title ?? this.#job.title;
      const data = { outcome, reason, ...(refused === undefined ? {} : { refused }) };
      this.#log('crew', `${title}: ${outcome}. ${reason}`, 'job-finished', data);
    }
    this.#tools.ledger.updateJob(this.#job.id, { state: 'finished', outcome, reason });
  }

  async #runWorkflow(): Promise<void> {
    const steps = stepsOf(this.#payload);
    let failure: unknown;
    const tools = steps.map((step, index) =>
      tool({
        name: step.name,
        description: `The step ${step.name} of a job, done by the ${step.role}.`,
        inputSchema: { job: 'string' },
        execute: async () => {
          try {
            await this.#runStep(step, { step: step.name, number: index + 1, of: steps.length });
          } catch (error) {
            // Omega keeps only the message.
            failure = error;
            throw error;
          }
          return { step: step.name };
        },
      }),
    );
    const { workflow } = defineWorkflow({
      name: `inside-job-${this.#job.kind}`,
      steps: [
        inputStep(),
        ...tools.map((step) => toolStep(step.name, step, { arguments: { job: '{{input.job}}' } })),
        outputStep('final'),
      ],
    });
    const runner = new AgentWorkflowRunner({
      runtime: createOmega({ tools }).runtime,
      agents: [],
      onEvent: ({ kind, checkpoint }) => {
        if (kind === 'workflow.checkpointed' && checkpoint !== undefined) this.#store({ workflow: checkpoint });
      },
    });
    const input = { input: { job: this.#job.id } };
    const checkpoint = this.#lastCheckpoint;
    const { status } = await (checkpoint === undefined
      ? runner.run(workflow, input)
      : runner.resume(workflow, input, { checkpoint }));
    if (status === 'failed' && !(failure instanceof ShiftOver)) {
      throw failure ?? new Error(`The workflow of ${this.#job.id} failed.`);
    }
  }

  async #runStep({ name, role }: Step, place: StepPlace): Promise<void> {
    // The crew can die after a step has finished and before its checkpoint is saved.
    if (this.#hasFinished(name)) return;
    const decided = this.#progress.ending !== undefined && name !== 'close';
    // A step that decided the ending just before the crew died has done its work, but nothing says so yet.
    if (decided && !this.#hasLogged('step-started', (data) => data['step'] === name)) return;
    // A job with an ending only has to be closed, which is always worth the moment it takes.
    if (this.#progress.ending === undefined && this.#tools.isOver(this.#progress.passed !== undefined)) throw new ShiftOver();
    const position = `step ${place.number} of ${place.of}, ${name}`;
    this.#log(role, `starts ${position}`, 'step-started', place);
    const started = performance.now();
    if (!decided) await this.#patiently(name);
    this.#log(role, `finished ${position}`, 'step-finished', { ...place, ms: performance.now() - started });
  }

  /** Waits out a spent quota and a lost connection. Any other error sends the job to the human. */
  async #patiently(name: StepName): Promise<void> {
    for (let tries = 0; ; tries += 1) {
      try {
        await this.#perform(name);
        return;
      } catch (error) {
        if (error instanceof ShiftOver) throw error;
        const why = whyWait(error);
        if (why === undefined) {
          this.#giveUp(name, error);
          return;
        }
        await this.#tools.wait(why, tries, messageOf(error));
      }
    }
  }

  #giveUp(name: StepName, error: unknown): void {
    const reason = `The step ${name} could not go on: ${messageOf(error)}`;
    this.#log('crew', reason, 'note', {});
    if (this.#progress.ending === undefined) this.#end('needs-human', reason);
  }

  #perform(name: StepName): Promise<void> {
    const renovating = this.#payload.issue !== undefined;
    switch (name) {
      case 'case':
        return this.#confirmHoles();
      case 'fit':
        return renovating ? this.#vouchForAlarms() : this.#work();
      case 'prove':
        return renovating ? this.#proveBefore() : this.#workUntilProven();
      case 'renovate':
        return this.#work();
      case 'prove-again':
        return this.#workUntilProven();
      case 'open':
        return this.#publish();
      case 'gate':
        return this.#passTheGate();
      case 'merge':
        return this.#merge();
      case 'close':
        return this.#close();
    }
  }

  /** Plants every bug of the job in today's code, which may have changed since the survey. */
  async #confirmHoles(): Promise<void> {
    const { bugs, issue, harmless } = this.#payload;
    const bench = await this.#workbench();
    if (issue !== undefined) {
      const current = await this.#currentIssue(issue, this.#sourceIn(bench));
      if (current === undefined) return this.#end('harmless', 'SonarQube no longer reports this issue, so nothing was changed.');
      if (current === 'rewritten') return this.#end('harmless', REWRITTEN);
      this.#progress.issue = current;
    }
    const found = this.#findBugs(bench, bugs);
    const outcomes = await this.#tryOut(bench, found);
    const missed = missedIn(outcomes);
    const caught = found.filter((bug) => !missed.has(bug.key));
    const open = found.filter((bug) => missed.has(bug.key));
    if (issue === undefined) {
      this.#progress.bugs = open;
      await this.#logCaughtByNow(bench, caught, outcomes);
      if (open.length === 0) {
        const gone = count(bugs.length - found.length, 'bug');
        return this.#end('harmless', `Nothing is left to wire: ${caught.length} caught by now, ${gone} not found again.`);
      }
      await this.#handOff('burglar', 'locksmith', `${count(open.length, 'bug')} got past the tests in ${this.#place()}.`);
    } else {
      const known = new Set([...harmless, ...this.#keysCalledHarmless()]);
      this.#progress.bugs = caught;
      this.#progress.harmless = open.filter((bug) => known.has(bug.key)).map((bug) => bug.key);
      this.#progress.open = open.filter((bug) => !known.has(bug.key));
      const score = `${caught.length} of ${count(found.length, 'bug')}`;
      await this.#handOff('burglar', 'locksmith', `The tests catch ${score} in ${this.#place()}.`);
    }
    this.#save();
  }

  /** Says which alarm catches each of the bugs that got past the tests in the survey, when the output names one. */
  async #logCaughtByNow(bench: Workbench, caught: readonly WayIn[], outcomes: readonly Confirmation[]): Promise<void> {
    for (const bug of caught) {
      const by = await alarmThatFailed(bench, outcomes.find(({ key }) => key === bug.key)?.output ?? '');
      const byWhat = by === undefined ? '' : ` by ${by}`;
      const message = `${describe(bug)} is caught by now${byWhat}, so it needs no alarm`;
      this.#log('burglar', message, 'caught-by-now', { key: bug.key, ...(by === undefined ? {} : { by }) });
    }
  }

  /** The issue as SonarQube reports it now. An earlier renovation can have solved or moved it. */
  async #currentIssue(issue: SonarIssue, text: string): Promise<SonarIssue | 'rewritten' | undefined> {
    if (this.#tools.isForHuman?.() === true) return this.#issueOnBranch(issue, text);
    const issues = await this.#tools.sonar.openIssues(this.#tools.project);
    const current = issues.find(({ key }) => key === issue.key);
    return current === undefined ? undefined : { ...issue, message: current.message, line: current.line ?? undefined };
  }

  /** SonarQube does not see what the night has already changed on its branch, so the line is looked up in `text`. */
  async #issueOnBranch(issue: SonarIssue, text: string): Promise<SonarIssue | 'rewritten' | undefined> {
    const { cutOff: signal, ledger, ...tools } = this.#tools;
    const { issues, textOf } = await reportedIssues({ ...tools, signal, events: ledger.events() });
    const current = issues.find(({ key }) => key === issue.key);
    if (current === undefined) return undefined;
    if (current.line === null) return { ...issue, message: current.message, line: undefined };
    const line = lineNow(issue.file, current.line, await textOf(issue.file), text);
    return line === undefined ? 'rewritten' : { ...issue, message: current.message, line };
  }

  #findBugs(bench: Workbench, bugs: readonly WayIn[]): WayIn[] {
    const text = this.#sourceIn(bench);
    if (hashText(text) === this.#payload.fileHash) return [...bugs];
    return bugs.flatMap((bug) => {
      const again = findAgain(bug, text, '');
      if (again !== undefined) return [{ ...again, key: bug.key }];
      this.#note(`${describe(bug)} cannot be found in today's code, so it is dropped`, bug.key);
      return [];
    });
  }

  /** Nobody may renovate a function in which a mistake could go unnoticed. */
  async #vouchForAlarms(): Promise<void> {
    await this.#receive('locksmith');
    const { open, bugs } = this.#progress;
    if (open.length > 0) {
      const list = open.map(describe).join('; ');
      return this.#end('needs-human', `No renovation in ${this.#place()}: the tests still miss ${count(open.length, 'bug')} there: ${list}`);
    }
    if (bugs.length === 0) {
      return this.#end('needs-human', `No renovation in ${this.#place()}: no bug is caught there, so nothing would notice a mistake.`);
    }
    await this.#handOff('locksmith', 'burglar', `Every alarm in ${this.#place()} is in place, so there is nothing to wire.`);
  }

  /** Makes sure that a red check later on is the Renovator's doing. */
  async #proveBefore(): Promise<void> {
    await this.#receive('burglar');
    const { bugs, harmless } = this.#progress;
    const red = await this.#fullCheck(await this.#workbench());
    const caught = red === undefined ? bugs.map((bug) => bug.key) : [];
    this.#logProof({ green: red === undefined, caught, stillOpen: harmless, problem: red });
    if (red !== undefined) return this.#end('needs-human', `The target was not green before the renovation. ${red}`);
    await this.#handOff('burglar', 'renovator', `The check is green and ${count(bugs.length, 'bug')} set off an alarm.`);
  }

  /** Lets Tirion work until its changes stay within the allowed paths. */
  async #work(): Promise<void> {
    const progress = this.#progress;
    while (progress.ending === undefined && progress.worked !== progress.attempt) {
      await this.#receive(this.#worker);
      const bench = await this.#workbench();
      await this.#startAlarm(bench);
      const { verdicts, refusal, reason } = await this.#askTirion(bench);
      // Next to a change a refusal means nothing, and the proof decides. What Tirion has taken back is no change.
      if (refusal !== undefined && (await changes(bench)).length === 0) return this.#end('needs-human', refusal, { refused: true });
      for (const { bug, test, harmless } of verdicts) {
        const key = progress.bugs[bug - 1]?.key;
        if (key !== undefined && this.#worker === 'locksmith') progress.claims[key] = { test, harmless };
      }
      progress.stoppedBecause = reason;
      const refused = await this.#refusedPaths(bench);
      if (refused.length === 0) {
        // Tirion can have dropped the comment of a new file, and without it no later job would add to the file.
        await this.#startAlarm(bench);
        progress.worked = progress.attempt;
        await this.#handOff(this.#worker, 'burglar', `Try ${progress.attempt} is in the workbench, ready to be tested.`);
        this.#save();
      } else {
        await this.#throwAway(refused);
      }
    }
  }

  /** Names the Locksmith's file, and makes sure that it begins with the crew's comment. */
  async #startAlarm(bench: Workbench): Promise<void> {
    if (this.#worker !== 'locksmith') return;
    this.#progress.alarm ??= await alarmFile(bench, this.#alarmName());
    startAlarmFile(bench, this.#progress.alarm);
  }

  async #askTirion(bench: Workbench): Promise<WorkerResult> {
    const { attempt } = this.#progress;
    const { secondModel, cutOff } = this.#tools;
    const model = this.#payload.doubted === undefined || secondModel === undefined ? {} : { model: secondModel };
    const result = await this.#tools.coder.work({
      workbench: bench,
      role: this.#worker,
      task: await this.#task(bench),
      note: (line, kind: string = 'note') => this.#log(this.#worker, line, kind, { attempt }),
      checkMs: this.#lastCheckMs(),
      signal: cutOff,
      ...model,
    });
    const { outcome, sessionId, durationMs, sessionCostUsd, reason } = result;
    this.#log(this.#worker, `Tirion worked ${Math.round(durationMs / 1000)} s on try ${attempt}: ${outcome}`, 'tirion', {
      session: sessionId,
      result: outcome,
      ms: durationMs,
      costUsd: sessionCostUsd ?? null,
      attempt,
    });
    this.#logNoticed(result.noticed);
    if (cutOff.aborted) throw new ShiftOver();
    if (outcome === 'out-of-quota') throw new OutOfReach('quota', reason ?? 'Tirion is out of quota.');
    if (outcome === 'connection-lost') throw new OutOfReach('connection', reason ?? 'Tirion lost its connection.');
    return result;
  }

  /** Only the data of the event holds the remark. It can be a security hole, so nothing else of the job may quote it. */
  #logNoticed(remarks: readonly Remark[]): void {
    for (const remark of remarks) {
      const { what, file, function: name } = remark;
      if (this.#hasLogged('noticed', (data) => data['what'] === what && data['file'] === file && data['function'] === name)) continue;
      this.#log(this.#worker, "noticed a problem in the project's own code that is not part of the job. The paper says what", 'noticed', remark);
    }
  }

  async #task(bench: Workbench): Promise<string> {
    const { bugs, alarm = '', issue, findings } = this.#progress;
    const text = this.#sourceIn(bench);
    const node = await supportedNode(bench);
    const earlier = findings === undefined ? {} : { findings };
    if (issue === undefined) {
      const { doubted } = this.#payload;
      const holes = bugs.map((bug) => ({ ...holeOf(bug, text), ...(doubted === undefined ? {} : { doubted: doubted[bug.key] ?? '' }) }));
      return locksmithTask(holes, { file: alarm, node, ...earlier });
    }
    const { file, function: name } = this.#payload;
    const place = functionNow(file, text, name, issue.line);
    const source = place === undefined ? text : linesOf(text, place.startLine, place.endLine);
    return renovatorTask(issue, { function: name, source, node, ...earlier });
  }

  async #refusedPaths(bench: Workbench): Promise<string[]> {
    const found = await changes(bench);
    const { alarm } = this.#progress;
    if (alarm === undefined) return enforce(found, [this.#payload.file]);
    const isOlder = found.some(({ kind, path }) => kind === 'modified' && path === alarm);
    const grown = isOlder && (await onlyAddsLines(bench, alarm)) ? [alarm] : [];
    return enforce(found, [alarm], { newFilesOnly: true, grown });
  }

  async #throwAway(refused: readonly string[]): Promise<void> {
    const { alarm } = this.#progress;
    const rule = alarm === undefined ? `change ${this.#payload.file}` : `add lines to ${alarm}`;
    const why = `The ${this.#worker} may only ${rule}.`;
    this.#log('crew', `threw away a change to ${refused.join(', ')}. ${why}`, 'rejected', { why, paths: refused });
    // Reopened at its last commit, a workbench has none of the uncommitted changes.
    await this.#tools.house.closeWorkbench(this.#job.id);
    await this.#review('paths', `Everything from that try was thrown away, because of what it changed in ${refused.join(', ')}. ${why}`);
  }

  async #workUntilProven(): Promise<void> {
    const progress = this.#progress;
    while (progress.ending === undefined && progress.proven !== progress.attempt) {
      await this.#work();
      if (progress.ending !== undefined) return;
      await this.#receive('burglar');
      const bench = await this.#workbench();
      const proof = await (this.#worker === 'locksmith' ? this.#proveAlarms(bench) : this.#proveRenovation(bench));
      this.#logProof(proof);
      if (proof.problem === undefined) await this.#accept(bench, proof);
      else await this.#review('proof', this.#withReason(proof.problem));
    }
  }

  /** A stopped or failed run may still have left good work, so only the proof decides. */
  #withReason(problem: string): string {
    const { stoppedBecause } = this.#progress;
    return stoppedBecause === undefined ? problem : `${problem}\nTirion did not finish that try: ${stoppedBecause}`;
  }

  async #proveAlarms(bench: Workbench): Promise<Proof> {
    const { bugs, claims } = this.#progress;
    const tried = await this.#test(bench, bugs);
    if ('red' in tried) return { green: false, caught: [], stillOpen: [], problem: tried.red };
    const open = bugs.filter((bug) => tried.missed.has(bug.key));
    const unexplained = open.filter((bug) => !claims[bug.key]?.harmless);
    const problems = unexplained.map((bug) => {
      const claimed = claims[bug.key]?.test ?? null;
      const claim = claimed === null ? 'no reason was given why it would be harmless' : `"${claimed}" does not catch it`;
      return `Bug ${bugs.indexOf(bug) + 1}, ${describe(bug)}, still gets past the tests, and ${claim}.`;
    });
    return {
      green: true,
      caught: bugs.filter((bug) => !tried.missed.has(bug.key)).map((bug) => bug.key),
      stillOpen: open.map((bug) => bug.key),
      problem: problems.length === 0 ? undefined : problems.join('\n'),
    };
  }

  /** The renovation may have moved the code, so every bug that was caught before is looked for again. */
  async #proveRenovation(bench: Workbench): Promise<Proof> {
    const nothing = { green: false, caught: [], stillOpen: [] };
    if ((await changes(bench)).length === 0) return { ...nothing, problem: 'No file was changed.' };
    const red = await this.#fullCheck(bench);
    if (red !== undefined) return { ...nothing, problem: red };

    const { bugs } = this.#progress;
    const text = this.#sourceIn(bench);
    const found = bugs.flatMap((bug) => {
      const again = findAgain(bug, text, '');
      return again === undefined ? [] : [{ ...again, key: bug.key }];
    });
    this.#note(`${found.length} of ${count(bugs.length, 'bug')} can be planted again in the new code`);
    if (found.length === 0) {
      return { ...nothing, green: true, problem: 'None of the bugs that were caught before can be planted in the new code, so nothing shows that the alarms still work. Make a smaller change.' };
    }
    const missed = await this.#plant(bench, found);
    const silent = found.filter((bug) => missed.has(bug.key));
    const list = silent.map(describe).join('; ');
    return {
      green: true,
      caught: found.filter((bug) => !missed.has(bug.key)).map((bug) => bug.key),
      stillOpen: silent.map((bug) => bug.key),
      problem: silent.length === 0 ? undefined : `The tests caught these bugs before the change and miss them now: ${list}`,
    };
  }

  /** The full check once on the real code, then the fast tests on each bug. */
  async #test(bench: Workbench, bugs: readonly WayIn[]): Promise<{ red: string } | { missed: Set<string> }> {
    const red = await this.#fullCheck(bench);
    if (red !== undefined) return { red };
    try {
      return { missed: await this.#plant(bench, bugs) };
    } catch (error) {
      if (error instanceof SurveyError) return { red: error.message };
      throw error;
    }
  }

  async #fullCheck(bench: Workbench): Promise<string | undefined> {
    const started = performance.now();
    const red = await fullCheck(bench.path, this.#tools.checkCommand, this.#tools.nightDir);
    this.#progress.checkMs = performance.now() - started;
    return red;
  }

  /** How long the full check took in this job, or else in another job of the night. Undefined until one has run. */
  #lastCheckMs(): number | undefined {
    if (this.#progress.checkMs !== undefined) return this.#progress.checkMs;
    const { ledger } = this.#tools;
    const saved = ledger.jobs().flatMap(({ id }) => ledger.checkpoints(id).map(({ body }) => (body as Saved).progress?.checkMs));
    return saved.findLast((ms) => ms !== undefined);
  }

  /** Plants the bugs, and returns the keys of those the tests missed. */
  async #plant(bench: Workbench, bugs: readonly WayIn[]): Promise<Set<string>> {
    return missedIn(await this.#tryOut(bench, bugs));
  }

  /** Plants the bugs one at a time in copies of the workbench. */
  async #tryOut(bench: Workbench, bugs: readonly WayIn[]): Promise<Confirmation[]> {
    const { nightDir, testCommand } = this.#tools;
    const wanted = Math.max(1, Math.ceil(bugs.length / BUGS_PER_COPY));
    const copies = openScratchCopies(bench.path, Math.min(defaultCopyCount(), wanted), proofDirectory(nightDir));
    try {
      const shares = copies.map((copy, index) =>
        confirm(copy, bugs.filter((_, position) => position % copies.length === index), { testCommand }),
      );
      // The copies are removed below, so every share has to end first, even when one fails.
      await Promise.allSettled(shares);
      return (await Promise.all(shares)).flat();
    } finally {
      closeScratchCopies(proofDirectory(nightDir));
    }
  }

  async #accept(bench: Workbench, { caught, stillOpen }: Proof): Promise<void> {
    const progress = this.#progress;
    progress.caught = [...caught];
    if (this.#worker === 'locksmith') {
      progress.harmless = [...stillOpen];
      for (const key of stillOpen) this.#recordHarmless(key);
      if (caught.length === 0) {
        return this.#end('harmless', `Tirion gave a reason why ${count(stillOpen.length, 'bug')} cannot change anything. Please confirm.`);
      }
    }
    await commit(bench, this.#commitMessage());
    progress.proven = progress.attempt;
    await this.#handOff('burglar', 'inspector', `${this.#score()}, and the check is green.`);
    this.#save();
  }

  #recordHarmless(key: string): void {
    if (this.#hasLogged('harmless', (data) => data['key'] === key)) return;
    const bug = this.#progress.bugs.find((candidate) => candidate.key === key);
    const reason = this.#progress.claims[key]?.harmless ?? '';
    const what = bug === undefined ? key : describe(bug);
    const again = this.#payload.doubted === undefined ? '' : ' again';
    this.#log('locksmith', `calls ${what} harmless${again}: ${reason}`, 'harmless', { key, reason, ...this.#opinion() });
  }

  #opinion(): { opinion?: 2 } {
    return this.#payload.doubted === undefined ? {} : { opinion: 2 };
  }

  #logProof({ green, caught, stillOpen, problem = '' }: Proof): void {
    const { attempt, claims } = this.#progress;
    const names = caught.flatMap((key) => (claims[key]?.test ? [[key, claims[key].test] as const] : []));
    const result = `${caught.length} caught, ${stillOpen.length} still open`;
    const message = green ? `the real code is green; ${result}` : `the real code is red: ${problem}`;
    this.#log('burglar', message.slice(0, LONGEST_REASON), 'proof', {
      green,
      caught,
      stillOpen,
      caughtBy: Object.fromEntries(names),
      attempt,
    });
  }

  /** Lets the Inspector read what went wrong. Its note goes back to Tirion, or to the human after the last try. */
  async #review(what: Failure['what'], findings: string): Promise<void> {
    const progress = this.#progress;
    const { attempt } = progress;
    const { action, note, source } = await this.#tools.thinkers.reviewFailure({ job: this.#job.id, attempt, what, findings });
    const next = action === 'retry' && attempt < TRIES ? 'back to Tirion' : 'to the human';
    this.#log('inspector', `try ${attempt} did not pass (${what}); it goes ${next}`, 'note', { attempt, what, findings, source });
    if (next === 'to the human') return this.#end('needs-human', `Stopped after ${count(attempt, 'try', 'tries')}: ${note}`);
    progress.attempt = attempt + 1;
    progress.findings = note;
    await this.#handOff('inspector', this.#worker, note);
    this.#save();
    if (this.#tools.isOver(false)) throw new ShiftOver();
  }

  async #publish(): Promise<void> {
    const { attempt, published } = this.#progress;
    if (published?.attempt === attempt) return;
    await this.#receive('inspector');
    const { github, ledger } = this.#tools;
    const bench = await this.#workbench();
    const head = await github.pushBranch(bench.path, bench.branch);
    // A pull request that is there already keeps its title.
    const title = published?.title ?? titleOf(this.#payload, this.#progress.caught.length);
    const { number, url } = await github.ensurePullRequest({ branch: bench.branch, title, body: this.#pullRequestBody() });
    await github.postProof(head, this.#score());
    ledger.updateJob(this.#job.id, { pullRequest: url });
    if (!this.#hasLogged('pull-request', (data) => data['number'] === number && data['head'] === head)) {
      const data = { number, url, branch: bench.branch, head };
      this.#log('inspector', `pull request ${number} is at ${head.slice(0, 9)}: ${url}`, 'pull-request', data);
    }
    this.#progress.published = { attempt, number, url, head, title };
    this.#save();
  }

  /** Waits for SonarQube and for GitHub's checks, and sends what they find back to Tirion. */
  async #passTheGate(): Promise<void> {
    const progress = this.#progress;
    while (progress.ending === undefined && progress.passed === undefined) {
      await this.#workUntilProven();
      if (progress.ending !== undefined) return;
      await this.#publish();
      const { gate, checks } = await this.#verdicts();
      const failure = await this.#whatFailed(gate, checks);
      if (failure !== undefined) {
        await this.#review(failure.what, failure.findings);
      } else if (gate.status === 'none' || checks.status === 'none') {
        await this.#noVerdict(gate, checks);
      } else {
        progress.passed = { gate, checks };
        this.#save();
      }
    }
  }

  async #verdicts(): Promise<{ gate: CommitGate; checks: CommitChecks }> {
    const { sonar, github, project, pollMs } = this.#tools;
    const { number, head } = this.#pullRequest();
    const poll = pollMs === undefined ? {} : { pollMs };
    const gate = await this.#untilDecided((limitMinutes) => sonar.waitForGate(project, number, head, { limitMinutes, ...poll }));
    const { status, conditions, issues } = gate;
    const found = count(issues.length, 'issue');
    this.#log('inspector', `SonarQube's gate for ${head.slice(0, 9)}: ${status}, ${found}`, 'gate', { number, head, status, conditions, issues });
    const checks = await this.#untilDecided((limitMinutes) => github.waitForChecks(number, head, { limitMinutes, ...poll }));
    const data = { number, head, status: checks.status, checks: checks.checks };
    this.#log('inspector', `GitHub's checks for ${head.slice(0, 9)}: ${checks.status}`, 'checks', data);
    return { gate, checks };
  }

  #untilDecided<T extends CommitGate | CommitChecks>(ask: (limitMinutes: number) => Promise<T>): Promise<T> {
    return untilDecided(this.#tools.gateWaitMinutes, ask, () => {
      if (this.#tools.isOver(false)) throw new ShiftOver();
      return true;
    });
  }

  async #whatFailed(gate: CommitGate, checks: CommitChecks): Promise<Pick<Failure, 'what' | 'findings'> | undefined> {
    const findings = [
      ...gate.conditions
        .filter((condition) => gate.status === 'failed' && !condition.passed)
        .map(({ metric, actual, threshold }) => `SonarQube's gate failed: ${metric} is ${actual}, and the limit is ${threshold}.`),
      ...gate.issues.map(({ rule, severity, message, file, line }) => `${severity} ${rule} at ${file ?? 'the project'}:${line ?? '-'}: ${message}`),
    ];
    for (const check of checks.checks.filter(({ result }) => result === 'failed')) {
      const log = await this.#tools.github.failedLog(check);
      const endOfLog = log === null ? '' : ` The end of its log:\n${log}`;
      findings.push(`GitHub's check "${check.name}" failed.${endOfLog}`);
    }
    const text = findings.join('\n');
    if (gate.status === 'failed') return { what: 'gate', findings: text };
    if (gate.issues.length > 0) return { what: 'issues', findings: text };
    return checks.status === 'failed' ? { what: 'checks', findings: text } : undefined;
  }

  /** Both clients sit out an outage until their limit, so ask once more whether that was the reason. */
  async #noVerdict(gate: CommitGate, checks: CommitChecks): Promise<void> {
    const { github, sonar, project, gateWaitMinutes } = this.#tools;
    const { number, head } = this.#pullRequest();
    try {
      await github.checkAccess();
      await sonar.gate(project, { pullRequest: number });
    } catch (error) {
      if (whyWait(error) !== undefined) throw error;
      this.#note(messageOf(error));
    }
    const who = gate.status === 'none' ? 'SonarQube gave no verdict' : `GitHub's checks did not pass (merge state ${checks.mergeState})`;
    this.#end('needs-human', `${who} for ${head.slice(0, 9)} within ${gateWaitMinutes} minutes.`);
  }

  async #merge(): Promise<void> {
    const { passed } = this.#progress;
    if (passed === undefined) throw new Error('There is no passed gate to merge with.');
    const { number, head } = this.#pullRequest();
    const mergeCommit = await this.#tools.github.mergeWhenPassed({ pullRequest: number, headCommit: head, ...passed });
    this.#tools.ledger.updateJob(this.#job.id, { mergeCommit });
    if (!this.#hasLogged('merged')) {
      const data = { number, head, commit: mergeCommit };
      this.#log('inspector', `merged pull request ${number} as ${mergeCommit.slice(0, 9)}`, 'merged', data);
    }
    this.#end('merged', `${this.#score()}, and the gate and the checks passed.`);
  }

  async #close(): Promise<void> {
    const { ending, published } = this.#progress;
    if (ending?.outcome === 'needs-human' && published !== undefined) {
      // It can quote a model, SonarQube or the log of a check.
      await this.#tools.github.closeWithReason(published.number, inText(ending.reason));
    }
    await this.#tools.house.closeWorkbench(this.#job.id);
  }

  /** A delivery with a name of its own, so that a step that runs again does not send it twice. */
  async #handOff(from: Role, to: Role, note: string): Promise<void> {
    const { ledger, mailbox } = this.#tools;
    const { id: job } = this.#job;
    const delivery = `${job}.${this.#progress.attempt}.${from}-${to}`;
    if ((await mailbox.getDelivery(delivery)) === undefined) {
      const message = { from: mailboxName(from), to: mailboxName(to), intent: 'delegation' as const, content: note };
      await mailbox.appendDelivery({ id: delivery, sessionId: job, message });
    }
    if (this.#hasLogged('handoff', (data) => data['delivery'] === delivery)) return;
    ledger.recordHandoff({ job, fromRole: from, toRole: to, note });
    this.#log(from, `hands over to the ${to}: ${note.slice(0, LONGEST_REASON)}`, 'handoff', { from, to, note, delivery });
  }

  /** Claims and acknowledges what waits for the role, also when an earlier crew died between the two. */
  async #receive(role: Role): Promise<void> {
    const { mailbox } = this.#tools;
    const sessionId = this.#job.id;
    const by = mailboxName(role);
    const waiting = await mailbox.listDeliveries({ sessionId, toId: role, statuses: ['queued', 'claimed'] });
    for (const delivery of waiting) {
      const claimed = delivery.status === 'claimed' ? delivery : await mailbox.claimNextDelivery({ sessionId, toId: role }, by);
      if (claimed !== undefined) await mailbox.acknowledgeDelivery(claimed.id, { by, status: 'handled' });
    }
  }

  #pullRequestBody(): string {
    const { caught, harmless, bugs, claims, issue, alarm } = this.#progress;
    const [check, tests] = [this.#tools.checkCommand, this.#tools.testCommand].map((words) => inCode(words.join(' ')));
    const proof = `Proof: ${check} is green on this commit. Then each bug was planted on its own and ${tests} was run: ${this.#score()}.`;
    if (issue !== undefined) {
      return [
        `Meant to fix one SonarQube issue, ${inCode(issue.rule)}: ${inText(issue.message)}`,
        '',
        ...(issue.repaired === undefined ? [] : [`A first repair, pull request #${issue.repaired.number}, is merged and was not enough.`, '']),
        this.#tools.isForHuman?.() === true
          ? 'Whether the issue is gone shows only after a human has merged the branch of this night, when SonarQube analyses the default branch.'
          : 'Whether the issue is gone shows only after the merge, when SonarQube analyses the default branch. Once the crew knows, it says so in a comment here.',
        '',
        `Before the change, every bug planted in ${inCode(this.#place())} set off a test, or was called harmless. The same bugs were planted again after it.`,
        '',
        proof,
        '',
        'Tirion made the change.',
      ].join('\n');
    }
    const rows = bugs
      .filter((bug) => caught.includes(bug.key))
      .map((bug) => `| ${changeInCode(bug)} | passed | ${inText(claims[bug.key]?.test ?? alarm ?? '')} |`);
    const claimed = bugs
      .filter((bug) => harmless.includes(bug.key))
      .map((bug) => `- ${changeInCode(bug)}: ${inText(claims[bug.key]?.harmless ?? '')}`);
    const isOne = rows.length === 1;
    return [
      `Someone could have made ${isOne ? 'this mistake' : 'these mistakes'} in ${inCode(this.#place())} without any test noticing. Not any more.`,
      '',
      ...(this.#payload.doubted === undefined
        ? []
        : [`Tirion had called the ${isOne ? 'bug' : 'bugs'} in this table harmless. Asked for a second opinion, it found an input that shows the difference.`, '']),
      '| Planted bug | The tests before | Caught now by |',
      '| --- | --- | --- |',
      ...rows,
      '',
      ...(claimed.length === 0 ? [] : ['Tirion says that these bugs change nothing. Please confirm:', ...claimed, '']),
      proof,
      '',
      'Tirion wrote the tests.',
    ].join('\n');
  }

  #commitMessage(): string {
    const { published, caught } = this.#progress;
    if (published !== undefined) return `Address the findings on pull request ${published.number}`;
    const title = titleOf(this.#payload, caught.length);
    if (title.length <= LONGEST_SUBJECT || this.#payload.issue !== undefined) return shortAtWord(title, LONGEST_SUBJECT);
    return title.replace(/ in .*$/, '');
  }

  /** Such as `3 of 4 planted bugs caught, 1 called harmless`. */
  #score(): string {
    const { caught, harmless } = this.#progress;
    const claimed = this.#worker === 'locksmith' ? harmless.length : 0;
    const ending = claimed === 0 ? '' : `, ${claimed} called harmless`;
    return `${caught.length} of ${count(caught.length + claimed, 'planted bug')} caught${ending}`;
  }

  /** Such as `alarm.parse.splitTopLevel`, or `alarm.constants` for code outside any function. */
  #alarmName(): string {
    const { file, function: name } = this.#payload;
    const words = [posix.basename(file, posix.extname(file)), name ?? ''].map(inSlug);
    return ['alarm', ...words.filter((word) => word !== '')].join('.');
  }

  #workbench(): Promise<Workbench> {
    return this.#tools.house.openWorkbench(this.#job.id);
  }

  /** Empty when the file is gone. */
  #sourceIn(bench: Workbench): string {
    const path = join(bench.path, this.#payload.file);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  }

  #pullRequest(): { number: number; head: string } {
    const { published } = this.#progress;
    if (published === undefined) throw new Error('There is no pull request yet.');
    return published;
  }

  #place(): string {
    return placeName(this.#payload);
  }

  #keysCalledHarmless(): string[] {
    const events = this.#tools.ledger.events().filter((event) => event.kind === 'harmless');
    return events.map((event) => String((event.data as Record<string, unknown>)['key']));
  }

  #end(outcome: Outcome, reason: string, more: Pick<Ending, 'refused'> = {}): void {
    this.#progress.ending = { outcome, reason: onOneLine(reason).slice(0, LONGEST_REASON), ...more };
    this.#save();
  }

  #save(): void {
    this.#store({ progress: this.#progress });
  }

  #store(body: Saved): void {
    this.#tools.ledger.saveCheckpoint({ job: this.#job.id, sequence: this.#sequence, body });
    this.#sequence += 1;
  }

  #hasFinished(step: StepName): boolean {
    return hasFinished(step, this.#job.id, this.#tools.ledger.events());
  }

  #hasLogged(kind: string, matches: (data: Readonly<Record<string, unknown>>) => boolean = () => true): boolean {
    const own = this.#tools.ledger.events().filter((event) => event.job === this.#job.id && event.kind === kind);
    return own.some((event) => matches(event.data as Record<string, unknown>));
  }

  #note(message: string, key?: string): void {
    this.#log('burglar', message, 'note', key === undefined ? {} : { key });
  }

  #log(role: Role, message: string, kind: string, data: Readonly<Record<string, unknown>>): void {
    this.#tools.log(role, message, { kind, job: this.#job.id, ...data });
  }
}

function stepsOf({ issue }: JobPayload): Step[] {
  return STEPS.filter(({ name }) => issue !== undefined || !ONLY_WITH_ISSUE.has(name));
}

/** The log is the one record of what has finished, so nothing can disagree with it. */
function hasFinished(step: StepName, job: string, events: readonly LedgerEvent[]): boolean {
  return events.some(
    (event) => event.kind === 'step-finished' && event.job === job && (event.data as { step?: unknown }).step === step,
  );
}

function proofDirectory(nightDir: string): string {
  return resolve(nightDir, 'proof');
}

function mailboxName(role: Role): { kind: 'agent'; id: Role } {
  return { kind: 'agent', id: role };
}

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Stands for the lines of one function, wherever in its file they are. */
export function hashFunction(text: string, { startLine, endLine }: FunctionPlace): string {
  return hashText(linesOf(text, startLine, endLine));
}

function holeOf(bug: WayIn, text: string): Hole {
  const start = text.lastIndexOf('\n', bug.start - 1) + 1;
  const newline = text.indexOf('\n', bug.end);
  const end = newline === -1 ? text.length : newline;
  const { startLine, endLine } = bug.function ?? { startLine: 1, endLine: Infinity };
  const whole = endLine - startLine < LONGEST_SOURCE_LINES;
  const around = LONGEST_SOURCE_LINES / 4;
  return {
    file: bug.file,
    line: bug.line,
    function: bug.function?.name ?? null,
    before: text.slice(start, end),
    after: text.slice(start, bug.start) + bug.replacement + text.slice(bug.end, end),
    ...(bug.replacement === LEFT_OUT ? { leftOut: bug.original } : {}),
    source: whole ? linesOf(text, startLine, endLine) : linesOf(text, Math.max(startLine, bug.line - around), Math.min(endLine, bug.line + around)),
  };
}

/** Where the function is in `text`: of two with the same name, the one nearest to `line`. */
export function functionNow(
  file: string,
  text: string,
  name: string | null,
  line = 1,
): FunctionPlace | undefined {
  try {
    const places = functionsIn(file, text).filter((place) => place.name === name);
    const distance = ({ startLine }: FunctionPlace): number => Math.abs(startLine - line);
    return places.toSorted((a, b) => distance(a) - distance(b))[0];
  } catch (error) {
    // An earlier try can have left a file that does not parse.
    if (error instanceof SurveyError) return undefined;
    throw error;
  }
}

function linesOf(text: string, first: number, last: number): string {
  return text.split('\n').slice(first - 1, last).join('\n');
}

function missedIn(outcomes: readonly Confirmation[]): Set<string> {
  return new Set(outcomes.filter(({ verdict }) => verdict === 'got-away').map(({ key }) => key));
}

function describe(bug: WayIn): string {
  return `${bug.file}:${bug.line} ${sayChange(bug, shortCode)}`;
}

function shortCode(code: string): string {
  const line = onOneLine(code);
  return line.length <= 60 ? line : `${line.slice(0, 57)}...`;
}

function changeInCode(bug: WayIn): string {
  const place = inCode(`${bug.file}:${bug.line}`);
  return `${place} ${sayChange(bug, (code) => inCode(shortCode(code)))}`;
}

/** A code span for a table, where a bar would end the cell. */
export function inCode(code: string): string {
  return codeSpan(code.replaceAll('|', String.raw`\|`));
}

/** What GitHub links: `@octocat` and `@octocat/team`, `#12` also after the name of a repository, and `GH-12`. */
const LINKED = [/(?<![a-z\d])@[a-z\d]/i, /#\d+(?![a-z\d])/i, /(?<![a-z\d])gh-\d+(?![a-z\d])/i];
const ENTITIES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;' };

/**
 * Text from a model or from SonarQube, which must not become markup, a mention or a link to another issue. What GitHub
 * would link goes into a code span. An entity does not help, because GitHub decodes it before it looks for links.
 */
export function inText(text: string): string {
  // The words here have every character that a link can have, so no two code spans touch.
  return onOneLine(text).replaceAll(/[\w./:@#-]+|[^\w./:@#-]+/g, (part) => {
    if (!LINKED.some((link) => link.test(part))) return withoutMarkup(part);
    const word = withoutEnding(part, /[.:]/);
    return inCode(word) + part.slice(word.length);
  });
}

function withoutMarkup(text: string): string {
  return text.replaceAll(/[&<\\`*_[\]|~]/g, (sign) => ENTITIES[sign] ?? `\\${sign}`);
}

function onOneLine(text: string): string {
  return text.replaceAll(/[\p{Cc}\s]+/gu, ' ').trim();
}

/** Cuts between two words, so that nobody reads half of one. */
function shortAtWord(text: string, longest: number): string {
  if (text.length <= longest) return text;
  const cut = text.slice(0, longest);
  const words = withoutEnding(cut.slice(0, cut.lastIndexOf(' ')), /[\s,;:.]/);
  return `${words}\u2026`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function count(number: number, one: string, many = `${one}s`): string {
  return `${number} ${number === 1 ? one : many}`;
}
