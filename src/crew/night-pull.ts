import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { House } from '../house.ts';
import { noChecks } from '../inspector/checks.ts';
import type { CommitChecks } from '../inspector/checks.ts';
import { GitHubError, NIGHT_BRANCH } from '../inspector/github.ts';
import type { GitHub } from '../inspector/github.ts';
import { SonarError } from '../inspector/sonar.ts';
import type { CommitGate, SonarClient } from '../inspector/sonar.ts';
import type { Ledger, LedgerEvent } from '../ledger.ts';
import type { Log } from '../log.ts';
import { alarmsAndRepairs } from '../report/phrases.ts';
import { dataOf, numberIn, textIn, textsIn } from '../report/read.ts';
import { inSlug } from '../text.ts';
import { inCode, inText, titleOf, untilDecided, whyWait } from './job.ts';
import type { JobPayload } from './job.ts';

/**
 * The one pull request of a night whose work only a human merges. What is in it is read from the log every time, so a
 * crew that was killed goes on where it was.
 */

/** `into` is the default branch. */
export type NightBranch = Readonly<{ branch: string; into: string }>;

export type NightPullTools = Readonly<{
  project: string;
  ledger: Ledger;
  log: Log;
  house: House;
  github: GitHub;
  sonar: SonarClient;
  gateWaitMinutes: number;
  pollMs?: number;
}>;

export type Patience = Readonly<{
  /** The time after which nobody waits any more. */
  until: number;
  isStopped(): boolean;
  firstWaitMs: number;
}>;

type Address = Readonly<{ number: number; url: string }>;
type MergedJob = Address & Readonly<{ id: string; title: string; isRepair: boolean }>;

const OPENED = 'night-pull-request';
const DECIDED = 'night-decided';
const VERDICT = 'night-verdict';
/** Nobody waits past the end, but whoever comes late, or has been stopped, still looks once. */
const ONE_LOOK_MS = 10_000;
const SHORT_COMMIT = 9;

/** The night's id keeps two nights of the same name apart, as in two folders or on two computers. */
export function nightBranchName(runDir: string, id: string): string {
  const name = inSlug(basename(runDir));
  const nameFirst = name === '' ? '' : `${name}-`;
  return `${NIGHT_BRANCH}${nameFirst}${id.slice(0, 6)}`;
}

/** The choice that was made at clock-in. Undefined when the crew merges into the default branch itself. */
export function nightBranchIn(events: readonly LedgerEvent[]): NightBranch | undefined {
  const data = dataOf(events.find(({ kind }) => kind === 'clock-in'));
  const [branch, into] = [textIn(data, 'branch'), textIn(data, 'into')];
  return data['merge'] !== 'human' || branch === null || into === null ? undefined : { branch, into };
}

export class NightPull {
  readonly #place: NightBranch;
  readonly #tools: NightPullTools;

  constructor(place: NightBranch, tools: NightPullTools) {
    this.#place = place;
    this.#tools = tools;
  }

  /**
   * Opens the pull request after the first merge, and brings its title and text up to date after every other one.
   * Returns `decided` when somebody has merged or closed it, and undefined while there is nothing to put into it.
   */
  async keep(): Promise<Address | 'decided' | undefined> {
    const { ledger, github, log } = this.#tools;
    const { branch, into } = this.#place;
    const jobs = mergedJobs(ledger);
    if (jobs.length === 0) return undefined;
    const there = await github.nightPullRequest(branch);
    if (there !== undefined && there.state !== 'OPEN') {
      this.#noteDecision(there, there.state);
      return 'decided';
    }
    const last = this.#eventsOf(OPENED).at(-1);
    const ids = jobs.map(({ id }) => id);
    if (there !== undefined && last !== undefined && String(textsIn(dataOf(last), 'jobs')) === String(ids)) return there;

    const text = this.#describe(jobs);
    if (there !== undefined) await github.describe(there.number, text);
    const { number, url } = there ?? (await github.openNightPullRequest({ branch, ...text }));
    const opened = last === undefined;
    const message = opened ? `opened pull request ${number} for the whole night, which only a human merges` : `pull request ${number} is up to date`;
    log('inspector', `${message}: ${text.title}`, { kind: OPENED, number, url, branch, into, title: text.title, jobs: ids, opened });
    return { number, url };
  }

  /** Says once what SonarQube and GitHub think of the last commit of the night. */
  async finish(patience: Patience): Promise<void> {
    const last = await this.#lastCommit(patience);
    if (last === undefined) return;
    const { number, url, head } = last;
    if (this.#eventsOf(VERDICT).some((event) => textIn(dataOf(event), 'head') === head)) return;
    const { project, github, sonar, log, pollMs } = this.#tools;
    const about = `the last commit of pull request ${number}, ${head.slice(0, SHORT_COMMIT)}`;
    log('inspector', `waits for SonarQube's gate and GitHub's checks on ${about}`, { kind: 'watching', why: 'the last gate of the night' });

    const poll = pollMs === undefined ? {} : { pollMs };
    const gate = await this.#ask<CommitGate>(
      (limitMinutes) => sonar.waitForGate(project, number, head, { limitMinutes, ...poll }),
      { status: 'none', conditions: [], issues: [], pullRequest: number, commit: head },
      patience,
    );
    const checks = await this.#ask<CommitChecks>(
      (limitMinutes) => github.waitForChecks(number, head, { limitMinutes, ...poll, forHuman: true }),
      noChecks(number, head),
      patience,
    );
    const { status, conditions, issues } = gate;
    const { status: checksStatus, mergeState } = checks;
    const data = { number, url, head, status, conditions, issues, checksStatus, checks: checks.checks, mergeState };
    log('inspector', `${about}: SonarQube's gate ${status}, GitHub's checks ${checksStatus}`, { kind: VERDICT, ...data });
  }

  /** Undefined when there is nothing to ask about, or when GitHub could not be reached in time. */
  async #lastCommit({ until, isStopped, firstWaitMs }: Patience): Promise<(Address & { head: string }) | undefined> {
    for (let tries = 0; ; tries += 1) {
      try {
        const pull = await this.keep();
        if (pull === undefined || pull === 'decided') return undefined;
        return { ...pull, head: (await this.#tools.house.latest()).commit };
      } catch (error) {
        const ms = firstWaitMs * 2 ** tries;
        const message = error instanceof Error ? error.message : String(error);
        // Whatever is wrong with it, the night still has to clock out and write its paper.
        if (whyWait(error) === undefined || isStopped() || Date.now() + ms > until) {
          this.#tools.log('inspector', `could not look after the pull request of the night: ${message}`, {});
          return undefined;
        }
        await sleep(ms);
      }
    }
  }

  async #ask<T extends CommitGate | CommitChecks>(ask: (limitMinutes: number) => Promise<T>, none: T, { until, isStopped }: Patience): Promise<T> {
    const leftMs = Math.max(ONE_LOOK_MS, isStopped() ? 0 : until - Date.now());
    try {
      return await untilDecided(Math.min(this.#tools.gateWaitMinutes, leftMs / 60_000), ask, () => !isStopped());
    } catch (error) {
      if (!(error instanceof GitHubError || error instanceof SonarError)) throw error;
      this.#tools.log('inspector', `got no answer about the last commit of the night: ${error.message}`, {});
      return none;
    }
  }

  /** Says it once, also when an earlier boot has said it. */
  #noteDecision({ number, url }: Address, state: 'MERGED' | 'CLOSED'): void {
    if (this.#eventsOf(DECIDED).length > 0) return;
    const what = state === 'MERGED' ? 'merged' : 'closed';
    const message = `somebody has ${what} pull request ${number}, so the work on its branch is over`;
    this.#tools.log('crew', message, { kind: DECIDED, number, url, state: what });
  }

  #describe(jobs: readonly MergedJob[]): Readonly<{ title: string; body: string }> {
    const { branch, into } = this.#place;
    const [repairs, alarms] = [jobs.filter(({ isRepair }) => isRepair), jobs.filter(({ isRepair }) => !isRepair)];
    const contents = alarmsAndRepairs({ alarms: alarms.length, repairs: repairs.length });
    const line = ({ number, url, title }: MergedJob): string => `- [#${number}](${url}): ${inText(title)}`;
    const body = [
      `Everything that the crew of Inside Job merged into its own branch ${inCode(branch)} this night. Only a human merges it into ${inCode(into)}.`,
      '',
      ...(repairs.length === 0 ? [] : ['Repairs, which change the code:', '', ...repairs.map(line), '']),
      ...(alarms.length === 0 ? [] : ['Alarms, which only add tests:', '', ...alarms.map(line), '']),
      "Each of them passed SonarQube's gate and GitHub's checks in a pull request of its own, which also holds its proof.",
      ...(repairs.length === 0 ? [] : ['SonarQube can confirm the repairs only after this is merged.']),
    ].join('\n');
    return { title: `Inside Job, ${this.#date()}: ${contents}`, body };
  }

  /** The day on which the night began, such as `23 December 2026`. */
  #date(): string {
    const startedAt = this.#tools.ledger.boots()[0]?.startedAt;
    const format = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    return format.format(startedAt === undefined ? new Date() : new Date(startedAt));
  }

  #eventsOf(kind: string): LedgerEvent[] {
    return this.#tools.ledger.events().filter((event) => event.kind === kind);
  }
}

/** What is on the branch, in the order in which it was merged. */
function mergedJobs(ledger: Ledger): MergedJob[] {
  const events = ledger.events();
  return events.flatMap((event): MergedJob[] => {
    const job = event.kind === 'merged' ? ledger.job(event.job ?? '') : undefined;
    if (job === undefined) return [];
    const payload = job.payload as JobPayload;
    const proof = dataOf(events.findLast(({ kind, job: id }) => kind === 'proof' && id === job.id));
    const title = titleOf(payload, textsIn(proof, 'caught').length);
    const number = numberIn(dataOf(event), 'number') ?? 0;
    return [{ id: job.id, title, isRepair: payload.issue !== undefined, number, url: job.pullRequest ?? '' }];
  });
}
