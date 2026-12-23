import { changeOf, setsOffAlarm } from './facts.ts';
import type { BranchVerdict, Hole, JobFacts, NightFacts, Noticed, Waiting } from './facts.ts';
import { alarmsAndRepairs, capital, clip, count, figure, pullRequestName, webAddress } from './phrases.ts';

/** Something only a human can settle. */
export type Decision = Readonly<{
  title: string;
  why: string;
  /** Code that shows what `why` says, from the model that says it. */
  code?: string;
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
export const REFUSED_SECTION = 'refused';

const LONGEST_TITLE = 110;
const LONGEST_REASON = 170;
const LONGEST_REMARK = 240;
const LONGEST_EVIDENCE = 160;
const SHORT_COMMIT = 9;

/**
 * Everything the crew left for a human. What Tirion says is wrong in the project's own code comes first, and then the
 * pull request of the whole night. Then comes a job that holds up other work, then the other open pull requests, then
 * the rest. What was already waiting before this night comes last.
 */
export function decisions(facts: NightFacts): Decision[] {
  const waiting = facts.jobs
    .filter(({ refused }) => !refused)
    .filter((job) => job.outcome === 'needs-human' || (job.outcome === 'unfinished' && job.pullRequest !== null))
    .map((job) => ({ job, holdsUp: holdsUpRenovations(job, facts.holes) }))
    .toSorted((a, b) => urgency(b) - urgency(a));
  return [
    ...facts.noticed.map(noticedDecision),
    ...branchDecision(facts),
    ...waiting.map(({ job, holdsUp }) => jobDecision(job, holdsUp)),
    ...harmlessDecision(facts),
    ...refusedDecision(facts),
    ...facts.waiting.filter(({ refused }) => !refused).map((left) => oldDecision(left, holdsUpRenovations(left, facts.holes))),
  ];
}

/** This paper is the first to tell a human, because everything on GitHub can be public. */
function noticedDecision({ file, function: name, what, code, jobs, more }: Noticed): Decision {
  const inFunction = name === null ? '' : `${name}() in `;
  const place = `${inFunction}${file ?? 'a file that Tirion did not name'}`;
  const met = jobs === 1 ? '' : ` ${count(jobs, 'job')} met it.`;
  const others = more === 0 ? '' : ` The night's log has ${count(more, 'more remark')} about this place.`;
  return {
    title: clip(`Check the project's own code: ${place}`, LONGEST_TITLE),
    why: `Tirion says: “${clip(what, LONGEST_REMARK)}” Nobody has confirmed it.${met}${others}`,
    ...(code === null ? {} : { code: clip(code, LONGEST_EVIDENCE) }),
    holdsUp: null,
    url: null,
    link: "It is nowhere else than in this night's own files, not in any pull request, comment or commit of the crew, so look before you publish them",
    section: null,
    since: null,
  };
}

/** The one pull request that brings the night into the default branch. */
function branchDecision({ branch }: NightFacts): Decision[] {
  if (branch?.decided !== null) return [];
  const jobs = branch.alarms + branch.repairs;
  if (jobs === 0) return [];
  const { name, into, pullRequest, verdict } = branch;
  const holds = `It holds ${count(jobs, 'job')}: ${alarmsAndRepairs(branch)}.`;
  const rest = { holdsUp: null, url: webAddress(pullRequest?.url), section: null, since: null };
  if (pullRequest === null) {
    const why = `${holds} The crew could not open a pull request for it.`;
    return [{ ...rest, title: `Look at the branch ${name}`, why, link: 'No pull request was opened' }];
  }
  const isGood = verdict?.gate === 'passed' && verdict.newIssues === 0 && verdict.checks === 'passed';
  const said =
    verdict === null
      ? 'Nobody has asked SonarQube and GitHub about its last commit yet.'
      : `On its last commit, ${verdict.head.slice(0, SHORT_COMMIT)}, ${gateSaid(verdict)}, and ${checksSaid(verdict, into)}.`;
  const title = `${isGood ? 'Merge' : 'Look at'} pull request ${pullRequest.number ?? 'of the night'}`;
  return [{ ...rest, title, why: `${holds} ${said}`, link: capital(pullRequestName(pullRequest)) }];
}

function gateSaid({ gate, newIssues }: BranchVerdict): string {
  if (gate === 'none') return 'SonarQube gave no verdict in time';
  const issues = newIssues === 0 ? '' : ` and it found ${count(newIssues, 'new issue')}`;
  return `SonarQube's gate ${gate}${issues}`;
}

function checksSaid({ checks, mergeState }: BranchVerdict, into: string): string {
  if (checks !== 'none') return `GitHub's checks ${checks}`;
  if (mergeState === 'DIRTY') return `GitHub found a conflict with ${into}`;
  if (mergeState === 'BEHIND') return `GitHub wants the newest ${into} in it first`;
  return "GitHub's checks gave no result in time";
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

function refusedDecision(facts: NightFacts): Decision[] {
  const refused = refusals(facts);
  const total = refused.length;
  if (total === 0) return [];
  const old = refused.filter(({ since }) => since !== null).length;
  const them = total === 1 ? 'the issue' : 'the issues';
  return [
    {
      title: `Decide about ${count(total, 'SonarQube issue')} that Tirion says it cannot fix here`,
      why: `A human can lift what stands in the way, or accept ${them} in SonarQube.${knownBefore(old, total)}`,
      holdsUp: null,
      url: null,
      link: 'The list is in the paper',
      section: REFUSED_SECTION,
      since: null,
    },
  ];
}

export type Refusal = Readonly<{
  /** Such as `openDoor() in lib/door.js`. */
  place: string;
  rule: string | null;
  reason: string | null;
  /** When an earlier night was told. Null when it was this one. */
  since: string | null;
}>;

/** The issues that Tirion says it cannot fix here: those of this night, and then those that still wait from earlier ones. */
export function refusals({ jobs, waiting }: NightFacts): Refusal[] {
  const all = [...jobs.map((job) => ({ ...job, since: null })), ...waiting];
  return all
    .filter(({ refused }) => refused)
    .map(({ file, issue, reason, since, ...job }) => ({
      place: `${functionName(job)} in ${file ?? 'a file that the ledger does not name'}`,
      rule: issue?.rule ?? null,
      reason,
      since,
    }));
}

function knownBefore(old: number, claimed: number): string {
  if (old === 0) return '';
  if (claimed === 1) return ' It is known from an earlier night.';
  return ` ${old === claimed ? 'All' : figure(old)} of them ${old === 1 ? 'is' : 'are'} known from earlier nights.`;
}

/**
 * The bugs without an alarm that Tirion called harmless. The same bug can be
 * called harmless again after a later survey found it under a new key, so of
 * bugs that look the same only as many are kept as one survey found. The jobs
 * of the last look are only about bugs that no job of this night had dealt
 * with, so what they call harmless comes on top.
 */
export function harmlessHoles({ holes }: NightFacts): Hole[] {
  return [...Map.groupBy(holes, changeOf).values()].flatMap((alike) => {
    const claimed = alike.filter((hole) => hole.alarm === null && hole.harmless !== null);
    const leftovers = claimed.filter(({ isLeftover }) => isLeftover);
    const others = claimed.filter(({ isLeftover }) => !isLeftover);
    const perLook = [...Map.groupBy(others, (hole) => hole.look).values()].map((sameLook) => sameLook.length);
    const kept = others.slice(others.length - Math.max(0, ...perLook));
    const askedAgain = new Set(claimsAskedAgain(kept, leftovers.length, alike));
    return [...kept.filter((hole) => !askedAgain.has(hole)), ...leftovers];
  });
}

/**
 * The claims of earlier nights that a job of the last look has made anew, because the function had changed. The last
 * look gives its jobs every bug that is not settled, so a claim without a settled bug to belong to was asked again.
 */
function claimsAskedAgain(kept: readonly Hole[], claimedLast: number, alike: readonly Hole[]): Hole[] {
  const settled = alike.filter(({ open, isLeftover }) => open && !isLeftover).length;
  const old = kept.filter(({ harmlessSince }) => harmlessSince !== null);
  return old.slice(0, Math.max(0, Math.min(claimedLast, kept.length - settled)));
}

/**
 * How many of the bugs that are still missed Tirion called harmless, tonight or before. The last look finds them again
 * under new keys, and then as many count as were called harmless of those that look the same.
 */
export function missedHarmless(facts: NightFacts): number {
  const claimed = Map.groupBy(harmlessHoles(facts), changeOf);
  const open = Map.groupBy(facts.holes.filter((hole) => hole.open), changeOf);
  return [...open].reduce((sum, [change, holes]) => sum + Math.min(holes.length, claimed.get(change)?.length ?? 0), 0);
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

export function functionName({ function: name }: Pick<Hole, 'function'>): string {
  return name === null ? 'the code outside any function' : `${name}()`;
}
