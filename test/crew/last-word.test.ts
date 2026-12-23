import assert from 'node:assert/strict';
import { join } from 'node:path';
import { commentOn } from '../../src/crew/last-word.ts';
import type { LastWord } from '../../src/crew/last-word.ts';
import { GitHub } from '../../src/inspector/github.ts';
import type { Job, LedgerEvent } from '../../src/ledger.ts';
import { dataOf, inShort, isIdle, isPlanned, ofKind, onNight, test, workShift, workUntilKilled } from './shift-tools.ts';
import { buildTown } from './town.ts';
import type { OpenIssue, Script, Town } from './town.ts';

const RULE = 'javascript:S3776';
const complexity = (now: number): string => `Refactor this function to reduce its Cognitive Complexity from ${now} to the 15 allowed.`;

/** The first repair, `grows`, rewrites the function, and SonarQube gives what is left of the issue another key. */
const BEFORE: OpenIssue = { key: 'issue-1', rule: RULE, message: complexity(26), line: 3, until: '(number)' };
const AFTER: OpenIssue = { key: 'issue-2', rule: RULE, message: complexity(18), line: 3, since: '(number)' };
const SOLVED_BY_BRACES: OpenIssue = { ...AFTER, until: '{ return false; }' };
const TWO_REPAIRS = { renovator: ['grows', 'braces', 'nothing'] } as const satisfies Script;

const wordsIn = (events: readonly LedgerEvent[]) => ofKind(events, 'last-word').map(dataOf);
const renovations = (jobs: readonly Job[]): Job[] => jobs.filter(({ kind }) => kind === 'renovate');
const commentsIn = (town: Town): string[][] => town.github().pulls.map(({ comments }) => comments.map(({ body }) => body)).filter((bodies) => bodies.length > 0);

test('an issue that survives its repair gets one more, and a killed crew asks and tells only once', async (t) => {
  const town = await buildTown(t, { ...TWO_REPAIRS, openIssues: [BEFORE, SOLVED_BY_BRACES] }, { tested: true });
  await workUntilKilled(t, town, 'renovated');
  await workUntilKilled(t, town, 'answered');
  assert.deepEqual(commentsIn(town), []);
  const { code, events, jobs } = await workShift(town, isIdle);
  assert.equal(code, 0);

  const [first, second, ...others] = wordsIn(events);
  assert.deepEqual([first?.['gone'], second?.['gone'], others], [false, true, []]);
  assert.deepEqual([first?.['issue'], (first?.['current'] as { key: string }).key], ['issue-1', 'issue-2']);
  const done = inShort(jobs, events);
  const again = done.lastIndexOf('renovate isSmall in lib/rules.js: merged');
  assert.equal(done[0], 'renovate isSmall in lib/rules.js: merged');
  assert.ok(again > 0 && done.slice(1, again).every((job) => job.startsWith('wire isSmall')), 'only the alarms for the new code come in between');
  assert.ok(done.slice(again).some((job) => job.startsWith('wire clamp')));

  const [one, two] = commentsIn(town);
  assert.match(one?.join('|') ?? '', /^After the merge, SonarQube still reports the issue on the default branch \(its analysis of [\da-f]{9}\): Refactor .+ from 18 to the 15 allowed\.$/);
  assert.match(two?.join('|') ?? '', /^After the merge, SonarQube no longer reports this issue on the default branch \(its analysis of [\da-f]{9}\)\.$/);
  const pulls = town.github().pulls.filter(({ title }) => title.startsWith('Fix '));
  assert.deepEqual(pulls.map(({ title }) => title.split(':')[0]), ['Fix isSmall()', 'Fix isSmall() once more']);
  assert.match(pulls[0]?.body ?? '', /^Meant to fix one SonarQube issue/);
  assert.match(pulls[1]?.body ?? '', /A first repair, pull request #1, is merged and was not enough\./);
  const tasks = town.launches().filter(({ role }) => role === 'renovator').map(({ task }) => task);
  assert.deepEqual(tasks.map((task) => task.includes('A first repair of this issue is merged already')), [false, true]);
  assert.match(tasks[1] ?? '', /Complexity from 18 to the 15 allowed/);
});

test('a comment with signs that GitHub would link is plain text, and is known again', async (t) => {
  const town = await buildTown(t);
  const url = `https://github.com/${town.repo}/pull/1`;
  town.setGitHub({ pulls: [{ number: 1, url, branch: 'main', baseRefName: 'main', title: 'Fix isSmall()', body: '', state: 'MERGED', mergeCommit: null, comments: [] }] });
  const current = { key: 'issue-1', rule: RULE, severity: 'MAJOR', message: 'Ask @octocat | @() about #12.', file: 'lib/rules.js', line: 3 };
  const word: LastWord = { renovation: 'job-1', number: 1, url, gone: false, current, analysed: 'abcdef0123' };
  const github = new GitHub(town.repo, { gh: join(town.bin, 'gh') });
  await github.comment(1, commentOn(word));
  await github.comment(1, commentOn(word));
  const said = 'After the merge, SonarQube still reports the issue on the default branch (its analysis of abcdef012): ';
  assert.deepEqual(commentsIn(town), [[`${said}Ask \`@octocat\` \\| @() about \`#12\`.`]]);
});

test('an issue that survives two repairs is left to the human, tonight and on later nights', async (t) => {
  const town = await buildTown(t, { ...TWO_REPAIRS, openIssues: [BEFORE, AFTER] }, { tested: true });
  const { events, jobs, facts } = await workShift(town, isIdle);
  assert.deepEqual(wordsIn(events).map(({ gone }) => gone), [false, false]);
  assert.deepEqual(renovations(jobs).map(({ outcome }) => outcome), ['merged', 'merged', 'needs-human']);
  const numbers = town.github().pulls.filter(({ title }) => title.startsWith('Fix ')).map(({ number }) => number);
  const left = facts.jobs.find(({ outcome }) => outcome === 'needs-human');
  assert.equal(left?.reason, `Two repairs are merged, pull requests #${numbers[0]} and #${numbers[1]}, and SonarQube still reports the issue.`);
  assert.equal(left?.pullRequest?.number, numbers[1]);
  assert.equal(town.launches().filter(({ role }) => role === 'renovator').length, 2);

  const next = await workShift(onNight(town, '2026-12-23-1'), isPlanned);
  assert.deepEqual(renovations(next.jobs), []);
  const waiting = next.facts.waiting.find(({ kind }) => kind === 'renovate');
  assert.deepEqual([waiting?.reason, waiting?.pullRequest?.number, waiting?.isOpen], [left?.reason, numbers[1], false]);
});

test('another issue of the same rule in the function says nothing about the first one', async (t) => {
  const other: OpenIssue = { ...AFTER, key: 'issue-3', since: 'isSmall', until: '{ return false; }' };
  const town = await buildTown(t, { ...TWO_REPAIRS, openIssues: [BEFORE, other] }, { tested: true });
  const { events, jobs } = await workShift(town, isIdle);
  assert.deepEqual(wordsIn(events).map(({ issue, gone }) => [issue, gone]), [['issue-1', true], ['issue-3', true]]);
  assert.equal(renovations(jobs).length, 2);
});

test('without an analysis of the merge there is an answer that says so, and nothing follows from it', async (t) => {
  const town = await buildTown(t, { ...TWO_REPAIRS, openIssues: [BEFORE], holdsBranch: true }, { tested: true });
  const { code, events, jobs } = await workShift(town, isIdle, {}, ['--gate-wait-minutes', '0.05']);
  assert.equal(code, 0);
  const [word, ...others] = wordsIn(events);
  assert.deepEqual([word?.['gone'], others], [null, []]);
  assert.match(ofKind(events, 'last-word')[0]?.message ?? '', /^nobody knows yet whether pull request 1 solved .+ within 0\.05 minutes$/);
  assert.deepEqual([renovations(jobs).length, commentsIn(town)], [1, []]);
});

test('a shift that ends before SonarQube has an answer says that nobody knows', async (t) => {
  const town = await buildTown(t, { ...TWO_REPAIRS, openIssues: [BEFORE], holdsBranch: true }, { tested: true });
  const isMerged = ({ kind, job }: LedgerEvent): boolean => kind === 'job-finished' && job?.startsWith('renovate') === true;
  const { code, events } = await workShift(town, isMerged, {}, ['--gate-wait-minutes', '100']);
  assert.equal(code, 0);
  assert.deepEqual(wordsIn(events).map(({ gone }) => gone), [null]);
  assert.equal(events.at(-1)?.kind, 'clock-out');
});

test('a repair that this night only merged is asked about before the survey, and gets one more try', async (t) => {
  const issues = [BEFORE, SOLVED_BY_BRACES];
  const town = await buildTown(t, { ...TWO_REPAIRS, openIssues: issues, holdsGate: true }, { tested: true });
  await workShift(town, ({ kind }) => kind === 'pull-request', {}, ['--gate-wait-minutes', '0.1']);
  town.setScript({ ...TWO_REPAIRS, openIssues: issues });
  const { events, jobs } = await workShift(onNight(town, '2026-12-23-1'), isIdle);
  const [first, second] = ofKind(events, 'last-word');
  assert.ok((first?.id ?? Infinity) < (ofKind(events, 'survey-started')[0]?.id ?? 0));
  assert.deepEqual([first, second].map((event) => dataOf(event)['gone']), [false, true]);
  assert.deepEqual(renovations(jobs).map(({ title }) => title.split(':')[0]), ['Fix isSmall()', 'Fix isSmall() once more']);
});
