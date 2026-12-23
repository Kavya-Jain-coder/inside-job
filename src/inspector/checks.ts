import { stripVTControlCharacters } from 'node:util';
import type { GateStatus } from './sonar.ts';

export type CheckResult = 'passed' | 'failed' | 'pending' | 'skipped';

export type Check = {
  name: string;
  result: CheckResult;
  link: string | null;
};

/** What GitHub says about one commit of one pull request. */
export type CommitChecks = {
  status: GateStatus;
  checks: Check[];
  /** GitHub's own word, such as `CLEAN`, `BLOCKED` or `DIRTY` for a conflict. It explains a `none`. */
  mergeState: string;
  pullRequest: number;
  commit: string;
};

/** A check run has a name, a status and a conclusion. A commit status has a context and a state. */
type RollupEntry = {
  name?: string;
  status?: string;
  conclusion?: string;
  detailsUrl?: string;
  context?: string;
  state?: string;
  targetUrl?: string;
};

/** The fields of `gh pr view` below. One answer holds them all, so the checks belong to that head. */
export type ChecksView = {
  state: string;
  headRefOid: string;
  mergeStateStatus: string;
  statusCheckRollup: RollupEntry[] | null;
};

export const CHECKS_FIELDS = 'state,headRefOid,mergeStateStatus,statusCheckRollup';

const RESULTS: Readonly<Record<string, CheckResult>> = {
  SUCCESS: 'passed',
  NEUTRAL: 'skipped',
  SKIPPED: 'skipped',
  FAILURE: 'failed',
  ERROR: 'failed',
  CANCELLED: 'failed',
  TIMED_OUT: 'failed',
  ACTION_REQUIRED: 'failed',
  STARTUP_FAILURE: 'failed',
};

const CAN_BE_MERGED = ['CLEAN', 'HAS_HOOKS'];
/** `BLOCKED` is what GitHub calls a pull request that still lacks an approval, and that one is the human's to give. */
const CAN_GO_TO_A_HUMAN = [...CAN_BE_MERGED, 'BLOCKED'];
/** A conflict or an outdated branch needs a new commit, so waiting cannot help. */
const NEEDS_A_NEW_COMMIT = new Set(['DIRTY', 'BEHIND']);
const LOG_LINES = 60;

export function noChecks(pullRequest: number, commit: string): CommitChecks {
  return { status: 'none', checks: [], mergeState: 'UNKNOWN', pullRequest, commit };
}

/**
 * Reads the view for exactly `commit`. A view of any other head says nothing about it. With `forHuman`, a pull request
 * that waits for nothing but an approval has passed too.
 */
export function checksOf(view: ChecksView, pullRequest: number, commit: string, forHuman = false): CommitChecks {
  if (view.headRefOid !== commit) return noChecks(pullRequest, commit);
  const checks = (view.statusCheckRollup ?? []).map(toCheck);
  const mergeState = view.mergeStateStatus;
  const canBeMerged = (forHuman ? CAN_GO_TO_A_HUMAN : CAN_BE_MERGED).includes(mergeState);
  return { status: statusOf(checks, canBeMerged), checks, mergeState, pullRequest, commit };
}

/** True when waiting longer cannot change the answer. A failure waits for the other checks, to report them together. */
export function isSettled({ status, checks, mergeState }: CommitChecks, view: ChecksView): boolean {
  if (view.state !== 'OPEN' || status === 'passed') return true;
  if (status === 'failed') return !hasResult(checks, 'pending');
  return NEEDS_A_NEW_COMMIT.has(mergeState);
}

/** The last lines of a job's log, without colours and time stamps, or null when it is empty. */
export function lastLines(log: string): string | null {
  const text = stripVTControlCharacters(log).trimEnd();
  if (text === '') return null;
  const lines = text.split(/\r?\n/).slice(-LOG_LINES);
  return lines.map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')).join('\n');
}

function statusOf(checks: readonly Check[], canBeMerged: boolean): GateStatus {
  if (hasResult(checks, 'failed')) return 'failed';
  // Right after a push there are no checks yet, which must not look like a pass.
  const allDone = checks.length > 0 && !hasResult(checks, 'pending');
  return allDone && canBeMerged ? 'passed' : 'none';
}

function hasResult(checks: readonly Check[], result: CheckResult): boolean {
  return checks.some((check) => check.result === result);
}

function toCheck(entry: RollupEntry): Check {
  // A run that is not completed has no conclusion yet. An unknown word counts as pending, so it never passes.
  const outcome = entry.conclusion || entry.state || '';
  return {
    name: entry.name ?? entry.context ?? 'unnamed check',
    result: RESULTS[outcome] ?? 'pending',
    link: entry.detailsUrl || entry.targetUrl || null,
  };
}
