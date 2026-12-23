import { decisions, functionName, missedHarmless } from './decisions.ts';
import type { Decision } from './decisions.ts';
import type { EditorFacts, Template } from './desk.ts';
import { isFix, setsOffAlarm, totalsOf } from './facts.ts';
import type { Hole, JobFacts, LaterLook, NightBranch, NightFacts, Rest, Restart, SentBack, Totals, Wait } from './facts.ts';
import { capital, clip, count, dollars, duration, figure, list, listSome, pullRequestName, times } from './phrases.ts';
import type { Clock } from './phrases.ts';

/** The template sentences. Every number in them comes from the facts. */

export function leadTemplate(facts: NightFacts): Template {
  return isNightOfRepairs(facts) ? repairsTemplate(facts) : burglarTemplate(facts);
}

/** A night that fitted no alarm and merged repairs that count. Then the repairs are the news. */
function isNightOfRepairs(facts: NightFacts): boolean {
  return totalsOf(facts).closed === 0 && renovations(facts).length > 0;
}

function repairsTemplate(facts: NightFacts): Template {
  const { before, after } = facts.openIssues;
  const fixed = renovations(facts);
  // An older ledger does not say what SonarQube thought of the repairs afterwards.
  const isConfirmed = fixed.every(({ lastWord }) => lastWord === 'gone');
  const those = fixed.length === 1 ? 'that issue' : 'those issues';
  const confirmed = isConfirmed ? `, and SonarQube no longer reports ${those}` : '';
  const merged = `The crew merged ${count(fixed.length, 'repair')}${confirmed}.`;
  const total = before === null || after === null ? '' : issuesMoved(before, after);
  return {
    headline: `A night of repairs: ${count(fixed.length, 'SonarQube issue')} fixed`,
    sentence: [merged, total, bugsBesideRepairs(facts)].filter((part) => part !== '').join(' '),
  };
}

function bugsBesideRepairs({ bugs, knownHarmless }: NightFacts): string {
  const { missedBefore, missedNow } = bugs;
  if (!missedBefore.known || !missedNow.known) return '';
  const planted = `The crew planted ${count(bugs.planted, 'small bug')}`;
  const missed = missedBefore.value;
  if (missed === 0) return `${planted}, and the tests caught all of them in the first look.`;
  if (knownHarmless === missed) {
    return `${planted}, and the tests missed ${figure(missed)}, which an earlier night had already called harmless.`;
  }
  const known = said(knownHarmless, (n) => ` An earlier night had already called ${figure(n)} of those harmless.`);
  return `${planted}; the tests missed ${figure(missed)} before the night, and ${figure(missedNow.value)} would still go unnoticed.${known}`;
}

function burglarTemplate({ bugs, holes, knownHarmless }: NightFacts): Template {
  const { planted, wired } = bugs;
  if (!bugs.missedBefore.known || !bugs.missedNow.known) {
    return { headline: 'Quiet night: nobody tried a door', sentence: 'The crew planted no bugs, so this paper cannot say how good the tests are.' };
  }
  if (holes.length === 0) {
    return {
      headline: `Burglar tries ${count(planted, 'door')} and sets off an alarm at every one`,
      sentence: `The crew planted ${count(planted, 'small bug')} and the tests caught all of them.`,
    };
  }
  const missed = bugs.missedBefore.value;
  if (missed === 0) {
    return {
      headline: `Burglar finds every door shut, then gets in ${times(holes.length)} on a later round`,
      sentence:
        `The crew planted ${count(planted, 'small bug')}; the tests missed none in the first look, ` +
        `and ${figure(bugs.missedNow.value)} would go unnoticed now.`,
    };
  }
  return {
    headline: `Burglar gets in ${times(missed)}; ${knownHarmless === missed ? 'all of it known to be harmless' : doors(missed, wired)}`,
    sentence:
      `The crew planted ${count(planted, 'small bug')}; the tests missed ${figure(missed)} before the night, ` +
      `${figure(wired)} of those now set off an alarm, and ${figure(bugs.missedNow.value)} would still go unnoticed.`,
  };
}

function doors(missed: number, wired: number): string {
  if (wired === 0) return 'no alarm fitted yet';
  if (missed === 1) return 'that door now has an alarm';
  if (wired === missed) return 'every one of those doors now has an alarm';
  return `${figure(wired)} of those doors now ${wired === 1 ? 'has an alarm' : 'have alarms'}`;
}

/** Why the last big number is no bad news, when every bug in it was called harmless. Null otherwise. */
export function harmlessNote(facts: NightFacts): string | null {
  if (!areAllHarmless(facts)) return null;
  const left = missedHarmless(facts);
  return left === 1 ? 'The 1 bug that is still missed was called harmless.' : `All ${figure(left)} bugs that are still missed were called harmless.`;
}

/** True when bugs are still missed, and every one of them was called harmless. */
export function areAllHarmless(facts: NightFacts): boolean {
  const { missedNow } = facts.bugs;
  return missedNow.known && missedNow.value > 0 && missedNow.value === missedHarmless(facts);
}

const MOST_LOOKS = 3;

/** Says that the last big number rests on a later survey, and when that was. Null when it does not. */
export function laterLookNote({ laterLooks, lastLook }: NightFacts, clock: Clock): string | null {
  if (lastLook !== null && 'at' in lastLook) {
    return `“Missed now” comes from the last look at every file, which ended at ${clock.time(lastLook.at)}.`;
  }
  const [first] = laterLooks;
  const last = laterLooks.at(-1);
  if (first === undefined || last === undefined) return null;
  const place = ({ file, function: name, at }: LaterLook): string => {
    const inFunction = name ? `${name}() in ` : '';
    return `${inFunction}${file} at ${clock.time(at)}`;
  };
  const unit = laterLooks.some((look) => look.function) ? 'place' : 'file';
  const where =
    laterLooks.length <= MOST_LOOKS
      ? list(laterLooks.map(place))
      : `${count(laterLooks.length, unit)} between ${clock.time(first.at)} and ${clock.time(last.at)}`;
  return `“Missed now” counts the newest look at each file. The crew looked again at ${where}.`;
}

const NOTHING: Totals = { closed: 0, fixes: 0, merged: 0 };

/** The totals of all nights, from the second one on. A night whose pull request was closed adds nothing to them. */
export function storySoFar(facts: NightFacts): string | null {
  const { earlier } = facts;
  if (earlier === null || earlier.count === 0) return null;
  const tonight = facts.branch?.decided === 'closed' ? NOTHING : totalsOf(facts);
  const [closed = 0, fixes = 0, merged = 0] = (['closed', 'fixes', 'merged'] as const).map((part) => earlier.totals[part] + tonight[part]);
  return (
    `The story so far, after ${figure(earlier.count + 1)} nights: ` +
    `${count(closed, 'bug no longer gets', 'bugs no longer get')} past the tests, ` +
    `${count(fixes, 'SonarQube fix is', 'SonarQube fixes are')} in, and ${count(merged, 'pull request is', 'pull requests are')} merged.`
  );
}

/** The branch of the night when there is work on it. */
function branchWithWork({ branch }: NightFacts): NightBranch | null {
  return branch === null || branch.alarms + branch.repairs === 0 ? null : branch;
}

/** Says once where the work of the night is. Null when the crew merged it into the default branch itself. */
export function branchNote(facts: NightFacts): string | null {
  const branch = branchWithWork(facts);
  if (branch === null) return null;
  const { decided, into, pullRequest, notListed } = branch;
  const name = `pull request ${pullRequest?.number ?? 'of the night'}`;
  if (decided === 'merged' && notListed > 0) {
    return (
      `You merged ${name} while the crew was still at work, so the jobs that it listed went into ${into}. ` +
      `The crew merged ${count(notListed, 'more job')} into the branch of the night, and nobody has checked whether ${notListed === 1 ? 'it is' : 'they are'} in ${into} too.`
    );
  }
  if (decided === 'merged') return `You merged ${name} while the crew was still at work, so all this went into ${into}.`;
  if (decided === 'closed') return `Somebody closed ${name} while the crew was still at work, so none of this is in ${into}.`;
  return `All this is on the branch of the night until you merge ${pullRequest === null ? 'it' : name}.`;
}

/** Such as `Waiting since Tuesday 22 December 2026. `, or nothing for something new. */
export function waitingSince({ since }: Pick<Decision, 'since'>, clock: Clock): string {
  return since === null ? '' : `Waiting since ${clock.date(since)}. `;
}

/** What the Night Editor is told. A number that is not known is not mentioned. */
export function editorFacts(facts: NightFacts, clock: Clock): EditorFacts {
  const { bugs, unattendedMs, repo, shift, tests, openIssues, knownHarmless } = facts;
  const fixes = renovations(facts).length;
  const triedToFix = facts.jobs.some(({ kind }) => kind === 'renovate');
  const hadHoles = bugs.missedBefore.known && bugs.missedBefore.value > knownHarmless;
  return {
    ...(isNightOfRepairs(facts) ? { 'the lead story': 'the repairs, because the night fitted no alarm' } : {}),
    ...(triedToFix ? { 'SonarQube fixes merged': fixes } : {}),
    ...(repo === null ? {} : { repository: repo }),
    ...(shift.endedAt === null ? {} : { date: clock.date(shift.endedAt) }),
    ...(unattendedMs.known ? { 'time the crew worked alone': duration(unattendedMs.value) } : {}),
    ...stoppedFacts(shift.stopped, clock),
    ...(tests === null ? {} : { 'tests that passed when the night began': tests }),
    ...(openIssues.before === null ? {} : { 'open SonarQube issues when the night began': openIssues.before }),
    ...(openIssues.after === null ? {} : { 'open SonarQube issues when it ended': openIssues.after }),
    'bugs planted': bugs.planted,
    'bugs the tests caught': bugs.caught,
    ...(bugs.missedBefore.known ? { 'bugs the tests missed before the night': bugs.missedBefore.value } : {}),
    ...factAbove0('missed bugs that an earlier night had already called harmless', knownHarmless),
    ...(bugs.missedNow.known ? { 'bugs the tests still miss now': bugs.missedNow.value } : {}),
    ...factAbove0('bugs still missed that were called harmless', missedHarmless(facts)),
    ...(hadHoles || bugs.wired > 0 ? { 'missed bugs that now set off an alarm': bugs.wired } : {}),
    ...factAbove0('repairs that passed every test but were refused, because planted bugs that the tests used to catch got past them', facts.sentBack.length),
    ...(unconfirmed(facts).length === 0 ? {} : { 'merged repairs that SonarQube has not confirmed': unconfirmed(facts).length }),
    ...branchFacts(facts),
    ...(survived(facts).length === 0 ? {} : { 'merged repairs that did not solve their SonarQube issue': survived(facts).length }),
    'decisions waiting for a human': decisions(facts).length,
    ...factAbove0("places in the project's own code where Tirion says something is wrong, which nobody has confirmed", facts.noticed.length),
    ...factAbove0('crashes the crew recovered from', crashes(facts).length),
    ...factAbove0('planned kills', facts.drills.length),
  };
}

function stoppedFacts(stopped: NightFacts['shift']['stopped'], clock: Clock): EditorFacts {
  if (stopped === null) return {};
  const { at, earlyMs } = stopped;
  return {
    'when somebody stopped the crew by hand': clock.time(at),
    ...(earlyMs === null ? {} : { 'time that was left until the planned end': duration(earlyMs) }),
  };
}

/** For a fact that says nothing when it is zero. */
function factAbove0(name: string, value: number): EditorFacts {
  return value === 0 ? {} : { [name]: value };
}

function branchFacts(facts: NightFacts): EditorFacts {
  const branch = branchWithWork(facts);
  if (branch === null) return {};
  const [place, repairs] = placeOfWork(branch);
  const waiting = pending(facts).length;
  return { 'where the work is': place, ...(waiting === 0 ? {} : { [repairs]: waiting }) };
}

/** Where the work is, and what to call its repairs, for the Night Editor. */
function placeOfWork({ decided, notListed }: NightBranch): readonly [place: string, repairs: string] {
  if (decided === null) {
    return ['on a branch of its own, until a human merges it', 'repairs that SonarQube can confirm only after a human merges the night'];
  }
  if (decided === 'closed') {
    return ['not in the default branch, because somebody closed its pull request', 'repairs that are not in the default branch'];
  }
  const doubt = notListed === 0 ? '' : ', but nobody has checked whether the last of it is in there';
  return [`in the default branch, where a human merged it${doubt}`, 'repairs that nobody has asked SonarQube about since a human merged the night'];
}

function withOutcome(facts: NightFacts, outcome: JobFacts['outcome']): JobFacts[] {
  return facts.jobs.filter((job) => job.outcome === outcome);
}

/** The SonarQube fixes: merged, and SonarQube no longer reports the issue. */
export function renovations(facts: NightFacts): JobFacts[] {
  return facts.jobs.filter(isFix);
}

/** Such as `openDoor() in lib/door.js`. */
export function siteOf(job: JobFacts): string {
  const name = job.function === null ? capital(functionName(job)) : functionName(job);
  return job.file === null ? name : `${name} in ${job.file}`;
}

/** What SonarQube had said about the issue, or the title of the job in a ledger that does not give it. */
export function complaintOf({ issue, title }: JobFacts): Readonly<{ text: string; isQuote: boolean }> {
  const message = issue?.message ?? null;
  return message === null ? { text: title, isQuote: false } : { text: message, isQuote: true };
}

/** Merged renovations that SonarQube had not looked at again in time. */
function unconfirmed(facts: NightFacts): JobFacts[] {
  return facts.jobs.filter(({ lastWord }) => lastWord === 'unknown');
}

/** Renovations that went into the branch of the night. The crew never asks SonarQube about them. */
function pending(facts: NightFacts): JobFacts[] {
  return facts.jobs.filter(({ lastWord }) => lastWord === 'pending');
}

/** Merged renovations after which SonarQube still reported the issue. */
function survived(facts: NightFacts): JobFacts[] {
  return facts.jobs.filter(({ lastWord }) => lastWord === 'open');
}

/** Said where there is no fix to show. */
export function noFixes(facts: NightFacts): string {
  return unconfirmed(facts).length + survived(facts).length + pending(facts).length === 0 ? 'None merged' : 'None confirmed';
}

/** Such as `1 more repair is merged but unconfirmed: SonarQube …`, or nothing. */
export function unconfirmedNote(facts: NightFacts): string {
  const waiting = pending(facts).length;
  if (waiting > 0) return pendingNote(waiting, facts.branch?.decided ?? null);
  const more = renovations(facts).length === 0 ? '' : 'more ';
  const [one, many] = [`${more}repair is`, `${more}repairs are`];
  return said(
    unconfirmed(facts).length,
    (n) => `${count(n, one, many)} merged but unconfirmed: SonarQube had not looked at ${n === 1 ? 'it' : 'them'} again in time.`,
  );
}

function pendingNote(waiting: number, decided: NightBranch['decided']): string {
  const repairs = count(waiting, 'repair is', 'repairs are');
  const them = waiting === 1 ? 'it' : 'them';
  if (decided === 'merged') return `${repairs} merged but unconfirmed: nobody has asked SonarQube about ${them} since your merge.`;
  if (decided === 'closed') return `${repairs} not in the default branch, because the pull request of the night was closed, so SonarQube cannot confirm ${them}.`;
  return `${repairs} confirmed only after your merge, when SonarQube looks at the default branch.`;
}

export function placeOf({ file, line }: Pick<Hole, 'file' | 'line'>): string {
  return `${file}, line ${line}`;
}

const MOST_BREAK_INS = 8;

/**
 * One break-in from each function before a second from any. Where there is a
 * choice, between functions or inside one, a break-in that got an alarm wins,
 * and first of all one that had been called harmless.
 */
export function bestBreakIns(facts: NightFacts): Hole[] {
  const worth = (hole: Hole): number => {
    if (hole.alarm === null) return hole.caughtByNow === null ? 0 : 1;
    return wasDoubted(hole) ? 3 : 2;
  };
  const alarmFirst = (a: Hole, b: Hole): number => worth(b) - worth(a);
  // A hole that a later look found again was already in the paper under its first key.
  const isNew = ({ look, isRepeat }: Hole): boolean => look === 0 || (look !== null && !isRepeat);
  const candidates = facts.holes.filter((hole) => (isNew(hole) || hole.alarm !== null) && !isOldNews(hole));
  const rooms = Map.groupBy(candidates, (hole) => JSON.stringify([hole.file, hole.function]));
  return [...rooms.values()]
    .flatMap((room) => room.toSorted(alarmFirst).map((hole, turn) => ({ hole, turn })))
    .toSorted((a, b) => a.turn - b.turn || alarmFirst(a.hole, b.hole))
    .slice(0, MOST_BREAK_INS)
    .map(({ hole }) => hole)
    .toSorted((a, b) => (a.foundAt ?? '').localeCompare(b.foundAt ?? ''));
}

/** An earlier night had called it harmless, and nothing has shown otherwise since. */
function isOldNews(hole: Hole): boolean {
  return hole.calledBefore && !setsOffAlarm(hole);
}

/** Said where there is no break-in to tell of. */
export function quietBlotter({ bugs, holes }: NightFacts): string {
  if (bugs.planted === 0) return 'Nobody tried a door last night.';
  const old = holes.filter((hole) => isOldNews(hole) && !hole.isRepeat).length;
  if (old === 0) return 'Every planted bug was caught in the act.';
  const [were, them] = old === 1 ? ['is', 'it'] : ['are', 'them'];
  return `Nothing new: ${count(old, 'bug')} that got past the tests ${were} left out, because an earlier night had called ${them} harmless.`;
}

/** Tirion called it harmless, and then a second opinion found a test that catches it. */
export function wasDoubted({ alarm, harmless }: Hole): boolean {
  return alarm !== null && harmless !== null;
}

const QUIET_ESCAPES = ['and left without a sound', 'and was not stopped by a single test', 'and slipped out again'];

/** How the suspect got away. Every second one walks past the tests, by number when the ledger has it. */
export function escapeLine(index: number, tests: number | null): string {
  if (index % 2 === 0) return `and walked past ${tests === null || tests === 0 ? 'the whole test suite' : count(tests, 'test')}`;
  return QUIET_ESCAPES[((index - 1) / 2) % QUIET_ESCAPES.length] ?? '';
}

export function crashes(facts: NightFacts): Restart[] {
  return facts.restarts.filter((restart) => restart.cause !== 'drill');
}

/** What went wrong, in plain words. Never empty. */
export function corrections(facts: NightFacts, desk: Readonly<{ cut: number; editorFailed: boolean }>, clock: Clock): string[] {
  const wrong = [
    stoppedLine(facts.shift.stopped, clock),
    ...processTroubles(facts, clock),
    ...restLines(facts.rests, clock),
    ...sentBackLines(facts),
    ...jobTroubles(facts),
    limitLine(facts),
    survivorLine(survived(facts)),
    ...reviewTroubles(facts),
    ...planningTroubles(facts),
    said(desk.cut, (n) => `The Night Editor wrote ${count(n, 'sentence')} with a number nobody could source. Cut.`),
    desk.editorFailed ? 'The Night Editor filed no copy, so the lead story is the standard text.' : '',
  ].filter((line) => line !== '');
  return wrong.length === 0 ? ['Nothing went wrong that the ledger knows of.'] : wrong;
}

/** A bad night can have dozens of crashes, and nobody reads dozens of times. */
const MOST_IN_A_SENTENCE = 5;

/** The sentence, or nothing when there is nothing to say. */
function said(value: number, sentence: (value: number) => string): string {
  return value === 0 ? '' : sentence(value);
}

function stoppedLine(stopped: NightFacts['shift']['stopped'], clock: Clock): string {
  return stopped === null ? '' : `Somebody stopped the shift by hand at ${clock.time(stopped.at)}${howEarly(stopped)}.`;
}

function howEarly({ earlyMs }: Readonly<{ earlyMs: number | null }>): string {
  return earlyMs === null ? '' : `, ${duration(earlyMs)} before the planned end`;
}

function processTroubles(facts: NightFacts, clock: Clock): string[] {
  const crashed = crashes(facts);
  const at = listSome(crashed.map((restart) => clock.time(restart.at)), MOST_IN_A_SENTENCE);
  return [
    said(crashed.length, (n) => `The crew crashed ${times(n)} and was back at ${at}.`),
    said(facts.restartsNotLogged, (n) => `The crew also started again ${times(n)} without living long enough to log why.`),
    said(
      facts.repeated.finished.length,
      (n) => `${count(n, 'finished step')} ran again after a restart, which should never happen: ${stepNames(facts)}.`,
    ),
    ...waitLines(facts.waits),
    unreadableLine(facts.earlier?.unreadable ?? []),
  ];
}

function unreadableLine(nights: readonly string[]): string {
  const names = listSome(nights, MOST_IN_A_SENTENCE);
  return said(nights.length, (n) => `The crew could not use the ${n === 1 ? 'ledger' : 'ledgers'} of ${names}, so this paper leaves out what ${n === 1 ? 'it knows' : 'they know'}.`);
}

function stepNames(facts: NightFacts): string {
  return listSome(facts.repeated.finished.map(({ job, step }) => `${step} in ${job}`), MOST_IN_A_SENTENCE);
}

const WAIT_REASONS: Readonly<Record<string, string>> = {
  quota: 'because Tirion was out of quota',
  connection: 'because the network was gone',
};

function waitLines(waits: readonly Wait[]): string[] {
  return [...Map.groupBy(waits, (wait) => wait.why)].map(([why, group]) => {
    const ms = group.reduce((sum, wait) => sum + wait.ms, 0);
    const reason = WAIT_REASONS[why] ?? `for this reason: ${why}`;
    return `The crew waited ${duration(ms)} ${reason}.`;
  });
}

const MOST_RESTS = 3;
const LONGEST_REASON = 140;

function restLines(rests: readonly Rest[], clock: Clock): string[] {
  const more = rests.slice(MOST_RESTS);
  const ms = more.reduce((sum, rest) => sum + rest.ms, 0);
  return [
    ...rests.slice(0, MOST_RESTS).map((rest) => {
      const failed = `At ${clock.time(rest.at)}, ${count(rest.failures, 'job')} in a row had failed`;
      return `${failed}, so the crew rested for ${duration(rest.ms)}. ${commonGround(rest.common)}`;
    }),
    said(more.length, (n) => `It rested ${times(n)} more, for ${duration(ms)} in all.`),
  ];
}

function commonGround({ reason, step, file }: Rest['common']): string {
  const where = file === null ? '' : `, in ${file}`;
  if (reason !== null) return `They failed for the same reason${where}: “${clip(reason, LONGEST_REASON)}”`;
  if (step !== null) return `All of them stopped at the step “${step}”${where}.`;
  return file === null ? 'The ledger shows nothing that they had in common.' : `All of them were in ${file}.`;
}

const MOST_SENT_BACK = 2;

/** Repairs that looked good to every test, and were not. */
export function sentBackLines({ sentBack }: NightFacts): string[] {
  return [
    ...sentBack.slice(0, MOST_SENT_BACK).map(sentBackStory),
    said(Math.max(0, sentBack.length - MOST_SENT_BACK), (n) => `The same happened to ${count(n, 'more repair')}.`),
  ].filter((line) => line !== '');
}

/** For the bulletin, which holds no names from the target. */
export function sentBackSpoken({ sentBack }: NightFacts): string {
  const [passed, them] = sentBack.length === 1 ? ['1 repair', 'it'] : [`${figure(sentBack.length)} repairs`, 'them'];
  return `${passed} passed every test but let planted bugs past, so the crew refused ${them}.`;
}

function sentBackStory(story: SentBack): string {
  const { job, bugs, tries, isFirstTry } = story;
  const several = tries === 1 ? 'One' : figure(tries);
  const tried = isFirstTry ? "Tirion's first try" : `${several} of Tirion's tries`;
  const got = `${count(bugs, 'planted bug')} that the tests used to catch got past them`;
  return `${tried} at repairing ${functionName(job)} passed every test, but ${got}. ${endOfStory(story)}`;
}

function endOfStory({ job, isNextTheLast }: SentBack): string {
  switch (job.outcome) {
    case 'merged': {
      const where = pullRequestName(job.pullRequest ?? { number: null, url: null });
      return `The crew sent it back, and ${isNextTheLast ? 'the next' : 'a later'} try was merged in ${where}.`;
    }
    case 'needs-human':
      return 'The crew refused that, and in the end it left the job to you.';
    case 'unfinished':
      return 'The crew refused that, and the shift ended before the job did.';
    default:
      return 'The crew refused that, and later the job was no longer needed.';
  }
}

function jobTroubles(facts: NightFacts): string[] {
  const { mishaps, sessions } = facts;
  return [
    said(mishaps.breaker ?? 0, (n) => `${count(n, 'job')} in a row failed, so the crew stopped taking new work.`),
    said(withOutcome(facts, 'needs-human').filter(({ refused, begun }) => begun && !refused).length, (n) => `The crew gave up on ${count(n, 'job')} and left ${n === 1 ? 'it' : 'them'} to you.`),
    said(withOutcome(facts, 'unfinished').length, (n) => `${count(n, 'job')} ${n === 1 ? 'was' : 'were'} not finished when the shift ended.`),
    said(mishaps.rejectedChanges, (n) => `${count(n, 'change')} went outside the allowed files and ${n === 1 ? 'was' : 'were'} thrown away.`),
    said(mishaps.failedProofs, (n) => `${count(n, 'proof')} failed: a test was red on the real code, or missed a planted bug.`),
    said(sessions.failed, (n) => `Tirion failed ${times(n)}.`),
    said(sessions.stoppedShort, (n) => `Tirion stopped short ${times(n)}.`),
  ];
}

function limitLine({ spendingLimit, jobsNeverStarted }: NightFacts): string {
  if (spendingLimit === null) return '';
  return said(jobsNeverStarted, (n) => `The spending limit left ${count(n, 'job')} undone: ${spendingLimit.why}.`);
}

function survivorLine(jobs: readonly JobFacts[]): string {
  const names = jobs.map(({ pullRequest }) => pullRequestName(pullRequest ?? { number: null, url: null }));
  return said(
    jobs.length,
    (n) => `${count(n, 'merged repair was', 'merged repairs were')} not enough: SonarQube still reported the issue after ${listSome(names, MOST_IN_A_SENTENCE)}.`,
  );
}

function reviewTroubles({ gates, mishaps, openIssues }: NightFacts): string[] {
  const { before, after } = openIssues;
  const added = before === null || after === null ? 0 : Math.max(0, after - before);
  return [
    said(added, (n) => `SonarQube counts ${count(n, 'more open issue')} than when the night began.`),
    said(gates.all.failed, (n) => `SonarQube turned the crew away ${times(n)}.`),
    said(gates.all.none, (n) => `SonarQube gave no verdict in time ${times(n)}, which counts as not passed.`),
    said(mishaps.failedChecks, (n) => `The tests failed on GitHub's machines ${times(n)}.`),
  ];
}

function planningTroubles({ mishaps, surveyUnfinished, lastLook }: NightFacts): string[] {
  const skipped = lastLook !== null && 'skipped' in lastLook ? lastLook.skipped : null;
  return [
    skipped === null ? '' : `There was no last look at every file, because ${skipped}. “Missed now” rests on earlier looks.`,
    said(mishaps.plansWithoutModel, (n) => `The Scout made no usable plan ${times(n)}, so the jobs ran in the standard order.`),
    surveyUnfinished ? 'The last survey was not finished, so there may be more holes than this paper knows of.' : '',
  ];
}

export type Weather = Readonly<{ outlook: string; gate: string; issues: string }>;

export function weather(facts: NightFacts): Weather {
  const { passed, failed, none } = facts.gates.latest;
  const total = passed + failed + none;
  const fixed = renovations(facts).length;
  const yet = facts.branch?.decided === 'closed' ? '' : ' yet';
  const noFix = pending(facts).length === 0 ? 'No SonarQube fix was merged.' : `No SonarQube fix is confirmed${yet}.`;
  const fixes = fixed === 0 ? noFix : `${count(fixed, 'SonarQube fix', 'SonarQube fixes')} merged.`;
  const verdicts = [said(passed, (n) => `passed on ${n}`), said(failed, (n) => `failed on ${n}`), said(none, (n) => `gave no verdict on ${n}`)];
  return {
    outlook: outlookOf(facts.gates.latest),
    gate:
      total === 0
        ? `SonarQube's gate was not asked about any pull request.`
        : `Of ${count(total, 'pull request')}, SonarQube's gate ${list(verdicts.filter((verdict) => verdict !== ''))}.`,
    issues: [fixes, unconfirmedNote(facts), issuesChange(facts)].filter((part) => part !== '').join(' '),
  };
}

function issuesChange(facts: NightFacts): string {
  const { before, after } = facts.openIssues;
  const branch = branchWithWork(facts);
  const total = after ?? before;
  if (branch !== null && total !== null) return issuesBeside(branch.decided, total, after !== null);
  if (before !== null && after !== null) return issuesMoved(before, after);
  if (before === null && after === null) {
    return `The change in all open issues is left out, because the ledger does not record SonarQube's total.`;
  }
  const [counted, seen, missing] = before === null ? [after ?? 0, 'end', 'start'] : [before, 'start', 'end'];
  return (
    `SonarQube had ${count(counted, 'open issue')} at the ${seen} of the night. ` +
    `The change is left out, because the ledger has no total for the ${missing}.`
  );
}

/** The total of the default branch, when the work of the night went into another one. `isLate`: it is from the end of the night. */
function issuesBeside(decided: NightBranch['decided'], total: number, isLate: boolean): string {
  const issues = `${count(total, 'open issue')} on the default branch`;
  if (decided === 'closed') return `SonarQube counts ${issues}, which does not have the night's work.`;
  if (decided === null) return `SonarQube counts ${issues}, which does not have the night's work yet.`;
  if (!isLate) return `SonarQube counted ${issues} when the night began. The ledger has no total from after your merge.`;
  return `SonarQube counted ${issues} when the night ended. Nobody has asked whether it had looked at your merge by then.`;
}

function issuesMoved(before: number, after: number): string {
  if (before === after) return `SonarQube's total stayed at ${count(before, 'open issue')}.`;
  const change = `${figure(Math.abs(after - before))} ${after < before ? 'fewer' : 'more'}`;
  return `SonarQube's total went from ${figure(before)} to ${count(after, 'open issue')}, ${change}.`;
}

function outlookOf({ passed, failed, none }: NightFacts['gates']['latest']): string {
  if (passed + failed + none === 0) return 'No forecast';
  if (failed > 0) return passed > 0 ? 'Unsettled' : 'Stormy';
  return none > 0 ? 'Foggy' : 'Clear';
}

export type Note = Readonly<{ name: string; value: string }>;

export function shiftNotes(facts: NightFacts, clock: Clock): Note[] {
  const { bugs, repeated, sessions, shift } = facts;
  const end = shift.clockedOut ? 'Clocked out' : 'Last entry in the ledger';
  const stopped = shift.stopped === null ? '' : `, stopped by hand${howEarly(shift.stopped)}`;
  return [
    { name: 'Clocked in', value: shift.startedAt === null ? 'Not recorded' : clock.time(shift.startedAt) },
    { name: end, value: shift.endedAt === null ? 'Not recorded' : `${clock.time(shift.endedAt)}${stopped}` },
    { name: 'Restarts', value: restartNote(facts) },
    { name: 'Steps cut off and run again', value: figure(repeated.interrupted.length) },
    { name: 'Finished steps that ran twice', value: figure(repeated.finished.length) },
    { name: 'Waits', value: waitNote(facts.waits) },
    ...(facts.rests.length === 0 ? [] : [{ name: 'Rests after failures', value: waitNote(facts.rests) }]),
    { name: 'Tirion sessions', value: figure(sessions.count) },
    ...(sessions.hung === 0 ? [] : [{ name: 'Waited too long for one command', value: `${times(sessions.hung)}, ended by the crew` }]),
    { name: 'At list prices', value: sessions.costUsd.known ? dollars(sessions.costUsd.value) : `Left out. ${sessions.costUsd.why}` },
    ...limitNote(facts, clock),
    { name: 'Jobs never started', value: figure(facts.jobsNeverStarted) },
    ...earlierNote(facts),
    { name: 'Bugs that hung the tests', value: `${figure(bugs.timedOut)}${bugs.timedOut === 0 ? '' : ', counted as caught'}` },
    ...(bugs.plantedAgain === 0 ? [] : [{ name: 'Planted again to check', value: figure(bugs.plantedAgain) }]),
    ...(bugs.wiredLater === 0 ? [] : [{ name: 'Alarms for holes found later', value: figure(bugs.wiredLater) }]),
  ];
}

function limitNote({ spendingLimit }: NightFacts, clock: Clock): Note[] {
  if (spendingLimit === null) return [];
  const { at, maxCostUsd, costUsd } = spendingLimit;
  const what = costUsd === null ? 'could not be kept without a price, so no new job began after' : 'reached at';
  return [{ name: 'Spending limit', value: `${dollars(maxCostUsd)}, ${what} ${clock.time(at)}` }];
}

function earlierNote({ jobs }: NightFacts): Note[] {
  const merged = jobs.filter(({ earlier, outcome }) => earlier !== null && outcome === 'merged').length;
  return merged === 0 ? [] : [{ name: 'Merged for earlier nights', value: count(merged, 'pull request') }];
}

function restartNote(facts: NightFacts): string {
  const total = facts.restarts.length + facts.restartsNotLogged;
  const drills = facts.restarts.length - crashes(facts).length;
  if (total === 0) return '0';
  if (drills === total) return total === 1 ? '1, planned' : `${figure(total)}, all planned`;
  return `${figure(total)}, ${drills === 0 ? 'none' : figure(drills)} of them planned`;
}

function waitNote(waits: ReadonlyArray<Pick<Wait, 'ms'>>): string {
  const ms = waits.reduce((sum, wait) => sum + wait.ms, 0);
  return waits.length === 0 ? '0' : `${figure(waits.length)}, ${duration(ms)} in all`;
}
