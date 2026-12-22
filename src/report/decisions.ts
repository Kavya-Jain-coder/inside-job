import { setsOffAlarm } from './facts.ts';
import type { Hole, JobFacts, NightFacts, Waiting } from './facts.ts';
import { capital, clip, count, figure, pullRequestName, webAddress } from './phrases.ts';

/** Something only a human can settle. */
export type Decision = Readonly<{
  title: string;
  why: string;
  /** What the crew cannot do before this is settled. */
  holdsUp: string | null;
  /** The pull request, when there is one. */
  url: string | null;
  link: string;
  /** The id of a section of the page that says more. */
  section: string | null;
  /** When an earlier night left it. Null for something new. */
  since: string | null;
}>;

export const HARMLESS_SECTION = 'harmless';

const LONGEST_TITLE = 110;
const LONGEST_REASON = 170;

/**
 * Everything the crew left for a human. A job that holds up other work comes
 * first, then the other open pull requests, then the rest. What was already
 * waiting before this night comes last.
 */
export function decisions(facts: NightFacts): Decision[] {
  const waiting = facts.jobs
    .filter((job) => job.outcome === 'needs-human' || (job.outcome === 'unfinished' && job.pullRequest !== null))
    .map((job) => ({ job, holdsUp: holdsUpRenovations(job, facts.holes) }))
    .toSorted((a, b) => urgency(b) - urgency(a));
  return [
    ...waiting.map(({ job, holdsUp }) => jobDecision(job, holdsUp)),
    ...harmlessDecision(facts),
    ...facts.waiting.map((left) => oldDecision(left, holdsUpRenovations(left, facts.holes))),
  ];
}

type NewJob = Readonly<{ job: JobFacts; holdsUp: boolean }>;

function urgency({ job, holdsUp }: NewJob): number {
  return (holdsUp ? 2 : 0) + (job.pullRequest === null ? 0 : 1);
}

/**
 * The crew may not renovate a function while a bug in it goes unnoticed, unless
 * that bug is harmless. A later survey may have found the job's bugs again
 * under new keys, or found that the tests catch them by now.
 */
function holdsUpRenovations(job: Pick<JobFacts, 'kind' | 'holes'>, holes: readonly Hole[]): boolean {
  const unsettled = holes.filter((hole) => job.holes.includes(hole.key) && !setsOffAlarm(hole) && hole.harmless === null);
  const changes = new Set(unsettled.map(changeOf));
  return job.kind === 'wire' && holes.some((hole) => hole.open && changes.has(changeOf(hole)));
}

/** The same for a bug that was found again on another line. */
function changeOf(hole: Hole): string {
  return JSON.stringify([hole.file, hole.function, hole.original, hole.replacement]);
}

function jobDecision(job: JobFacts, holdsUp: boolean): Decision {
  const { outcome, pullRequest } = job;
  const reason =
    outcome === 'unfinished'
      ? 'The shift ended before this job did.'
      : clip(job.reason ?? 'The crew stopped without recording a reason.', LONGEST_REASON);
  const title = clip(job.title, LONGEST_TITLE);
  return {
    title: outcome === 'unfinished' ? `Finish or close: ${title}` : title,
    why: reason,
    holdsUp: holdsUp ? `It holds up every SonarQube fix in ${functionName(job)}.` : null,
    url: webAddress(pullRequest?.url),
    link: pullRequest === null ? 'No pull request was opened' : capital(pullRequestName(pullRequest)),
    section: null,
    since: null,
  };
}

function oldDecision(left: Waiting, holdsUp: boolean): Decision {
  const { pullRequest, isOpen } = left;
  const title = clip(left.title, LONGEST_TITLE);
  return {
    title: isOpen ? `Finish or close: ${title}` : title,
    why: clip(left.reason ?? 'The crew stopped without recording a reason.', LONGEST_REASON),
    holdsUp: holdsUp ? `It holds up every SonarQube fix in ${functionName(left)}.` : null,
    url: webAddress(pullRequest?.url),
    link: pullRequest === null ? 'No pull request was opened' : capital(pullRequestName(pullRequest)),
    section: null,
    since: left.since,
  };
}

function harmlessDecision(facts: NightFacts): Decision[] {
  const holes = harmlessHoles(facts);
  const claimed = holes.length;
  if (claimed === 0) return [];
  const twice = holes.filter(({ opinions }) => opinions > 1).length;
  const again = twice === claimed ? 'all' : figure(twice);
  const asked = twice === 0 ? '' : ` Asked for a second opinion, it called ${again} of them harmless again.`;
  const old = holes.filter(({ harmlessSince }) => harmlessSince !== null).length;
  return [
    {
      title: `Check ${count(claimed, 'bug')} that Tirion calls harmless`,
      why: `It says they change nothing, and only a human can confirm that.${asked}${knownBefore(old, claimed)}`,
      holdsUp: null,
      url: null,
      link: 'The list is in the paper',
      section: HARMLESS_SECTION,
      since: null,
    },
  ];
}

function knownBefore(old: number, claimed: number): string {
  if (old === 0) return '';
  if (claimed === 1) return ' It is known from an earlier night.';
  return ` ${old === claimed ? 'All' : figure(old)} of them ${old === 1 ? 'is' : 'are'} known from earlier nights.`;
}

/**
 * The bugs without an alarm that Tirion called harmless. The same bug can be
 * called harmless again after a later survey found it under a new key, so of
 * bugs that look the same only as many are kept as one survey found.
 */
export function harmlessHoles({ holes }: NightFacts): Hole[] {
  const claimed = holes.filter((hole) => hole.alarm === null && hole.harmless !== null);
  return [...Map.groupBy(claimed, changeOf).values()].flatMap((group) => {
    const perLook = [...Map.groupBy(group, (hole) => hole.look).values()].map((sameLook) => sameLook.length);
    return group.slice(-Math.max(...perLook));
  });
}

export type HarmlessGroup = Readonly<{ file: string; name: string; holes: readonly Hole[] }>;

/** In the order of the files and of the lines in them. */
export function harmlessByFunction(facts: NightFacts): HarmlessGroup[] {
  const sorted = harmlessHoles(facts).toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const groups = Map.groupBy(sorted, (hole) => JSON.stringify([hole.file, hole.function]));
  return [...groups.values()].flatMap((holes) => {
    const [first] = holes;
    return first === undefined ? [] : [{ file: first.file, name: functionName(first), holes }];
  });
}

function functionName({ function: name }: Pick<Hole, 'function'>): string {
  return name === null ? 'the code outside any function' : `${name}()`;
}
