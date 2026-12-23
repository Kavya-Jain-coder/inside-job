import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ConfigError } from '../config.ts';
import type { Config } from '../config.ts';
import { GitHub, GitHubError } from '../inspector/github.ts';
import type { NightPullRequest } from '../inspector/github.ts';
import { Ledger } from '../ledger.ts';
import { dataOf, textIn } from '../report/read.ts';
import { whyWait } from './job.ts';
import { endOfShift, sleepUntil } from './pace.ts';
import { LEDGER_FILE } from './watchman.ts';

/** While the work of one night waits for a human, no other night begins. */

export type DoorOptions = Readonly<{
  gh?: string;
  firstWaitMs?: number;
  say?(line: string): void;
}>;

const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 5 * 60_000;

/**
 * Asked before a new night has a directory or a ledger, so that one that does not begin leaves nothing behind. Says in
 * one line which pull request it waits for. A night that has its ledger already began, and is not held up.
 */
export async function mayBegin(
  config: Pick<Config, 'repo' | 'hours' | 'until'>,
  runDir: string,
  signal: AbortSignal,
  { gh, firstWaitMs = FIRST_WAIT_MS, say = console.log }: DoorOptions = {},
): Promise<boolean> {
  const { repo } = config;
  // Without a repository the crew itself says what is missing.
  if (repo === undefined || existsSync(join(runDir, LEDGER_FILE))) return true;
  if (!canHaveNightForHuman(dirname(resolve(runDir)), repo)) return true;
  const github = new GitHub(repo, gh === undefined ? {} : { gh });
  const giveUpAt = endOfShift(new Date(), config);
  let waitMs = firstWaitMs;
  while (!signal.aborted) {
    const answer = await askFor(github);
    if (typeof answer !== 'string') {
      if (answer !== undefined) say(`No new night begins before you merge or close pull request ${answer.number}, the one of an earlier night: ${answer.url}`);
      return answer === undefined;
    }
    const nextTry = Date.now() + Math.min(waitMs, LONGEST_WAIT_MS);
    if (nextTry >= giveUpAt) throw new ConfigError(`The night cannot begin: ${answer}`);
    say(`Cannot ask GitHub yet whether an earlier night still waits for you: ${answer}`);
    await sleepUntil(nextTry, signal);
    waitMs *= 2;
  }
  return false;
}

/** The open pull request, or why GitHub could not be reached. */
async function askFor(github: GitHub): Promise<NightPullRequest | string | undefined> {
  try {
    return await github.openNight();
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    if (whyWait(error) === undefined) throw new ConfigError(`The night cannot begin: ${error.message}`, { cause: error });
    return error.message;
  }
}

/** False when the ledgers in the folder rule it out, and then nobody has to ask GitHub. */
function canHaveNightForHuman(runs: string, repo: string): boolean {
  if (!existsSync(runs)) return false;
  const ledgers = readdirSync(runs).map((name) => join(runs, name, LEDGER_FILE)).filter((file) => existsSync(file));
  return ledgers.toReversed().some((file) => isForHuman(file, repo));
}

function isForHuman(file: string, repo: string): boolean {
  try {
    const ledger = new Ledger(file, { readOnly: true });
    try {
      const clockIn = dataOf(ledger.events().find(({ kind }) => kind === 'clock-in'));
      return clockIn['merge'] === 'human' && textIn(clockIn, 'repo')?.toLowerCase() === repo.toLowerCase();
    } finally {
      ledger.close();
    }
  } catch {
    // Nobody can tell what a damaged ledger was about, so GitHub has to say.
    return true;
  }
}
