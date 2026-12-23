import assert from 'node:assert/strict';
import type { JobPayload } from '../../src/crew/job.ts';
import { NightPull } from '../../src/crew/night-pull.ts';
import type { LedgerEvent } from '../../src/ledger.ts';
import { townTools } from './job-process.ts';
import { dataOf, inShort, isIdle, ofKind, pageOf, test, workShift, workUntilKilled } from './shift-tools.ts';
import { buildTown, git } from './town.ts';
import type { OpenIssue, Pull, Town } from './town.ts';

const HUMAN = ['--merge', 'human'];
const NAMING: OpenIssue = { key: 'issue-1', rule: 'javascript:S117', message: 'Rename this.', line: 3, until: '(number)' };

const mainOf = (town: Town): string => git(town.remote, 'rev-parse', 'main');
const isOfNight = ({ branch }: Pull): boolean => branch.startsWith('inside-job/night-');
const nightPulls = (town: Town): Pull[] => town.github().pulls.filter(isOfNight);
const callsOf = (town: Town, call: string): number => town.github().calls.filter((made) => made === call).length;

test('a night for a human ends in one pull request, whenever the crew is killed', async (t) => {
  const town = await buildTown(t, { openIssues: [NAMING], night: { holdsGate: true } });
  const began = mainOf(town);
  const flags = [...HUMAN, '--hours', '0.025'];
  await workUntilKilled(t, town, 'merged', {}, flags);
  assert.deepEqual(nightPulls(town), [], 'it was killed before the pull request of the night');
  await workUntilKilled(t, town, 'opened', {}, flags);
  assert.equal(nightPulls(town).length, 1);
  await workUntilKilled(t, town, 'last-gate', {}, flags);
  town.setScript({ openIssues: [NAMING] });
  const { code, events, jobs } = await workShift(town, () => false, {}, flags);
  assert.equal(code, 0);

  const merged = ofKind(events, 'merged');
  assert.ok(merged.length > 0);
  assert.equal(mainOf(town), began, 'nothing reached the default branch');
  const clockIn = dataOf(ofKind(events, 'clock-in')[0]);
  assert.deepEqual([clockIn['merge'], clockIn['baseCommit'], clockIn['into']], ['human', began, 'main']);
  const [night, ...others] = nightPulls(town);
  assert.deepEqual([night?.state, night?.baseRefName, night?.branch, others], ['OPEN', 'main', clockIn['branch'], []]);
  assert.match(String(night?.branch), /^inside-job\/night-2026-12-22-7-[\da-f]{6}$/);
  assert.ok(town.github().pulls.filter((pull) => !isOfNight(pull)).every(({ baseRefName }) => baseRefName === night?.branch));

  assert.equal(callsOf(town, 'pr create'), town.github().pulls.length);
  assert.equal(callsOf(town, 'pr merge'), merged.length);
  assert.equal(new Set(merged.map(({ job }) => job)).size, merged.length);
  const finished = ofKind(events, 'step-finished').map((event) => `${event.job} ${String(dataOf(event)['step'])}`);
  assert.equal(new Set(finished).size, finished.length, 'no finished step ran twice');
  assert.equal(ofKind(events, 'night-pull-request').filter((event) => dataOf(event)['opened'] === true).length, 1);
  const [verdict, ...more] = ofKind(events, 'night-verdict').map(dataOf);
  const head = git(town.remote, 'rev-parse', String(night?.branch));
  assert.deepEqual([verdict?.['head'], verdict?.['status'], verdict?.['checksStatus'], more], [head, 'passed', 'passed', []]);
  assert.equal(ofKind(events, 'clock-out').length, 1);
  assert.equal(jobs.filter(({ outcome }) => outcome === 'merged').length, merged.length);
});

test('the pull request of the night counts and lists what is in it, the repairs first', async (t) => {
  const town = await buildTown(t, { openIssues: [NAMING] });
  const { code, events, jobs } = await workShift(town, isIdle, {}, HUMAN);
  assert.equal(code, 0);
  assert.deepEqual(inShort(jobs, events).slice(0, 2), ['wire isSmall in lib/rules.js: merged', 'renovate isSmall in lib/rules.js: merged']);
  assert.deepEqual([ofKind(events, 'last-word'), town.github().pulls.flatMap(({ comments }) => comments)], [[], []], 'nobody asks SonarQube about the default branch');

  const [night] = nightPulls(town);
  assert.match(night?.title ?? '', /^Inside Job, \d{1,2} [A-Z][a-z]+ \d{4}: 1 alarm and 1 repair$/);
  const lines = (night?.body ?? '').split('\n').filter((line) => line.startsWith('- '));
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? '', /^- \[#3\]\(https:\/\/github\.com\/.+\/pull\/3\): Fix isSmall\(\): Rename this$/);
  assert.match(lines[1] ?? '', /^- \[#1\]\(https:\/\/github\.com\/.+\/pull\/1\): Catch 2 bugs the tests missed in isSmall\(\) near line 4$/);
  const repair = town.github().pulls.find(({ number }) => number === 3);
  assert.match(repair?.body ?? '', /shows only after a human has merged the branch of this night/);
  // It was opened right after the first merge, and before the second job.
  const [opened] = ofKind(events, 'night-pull-request');
  assert.ok((opened?.id ?? Infinity) < (ofKind(events, 'job-started')[1]?.id ?? 0));
});

test('names and sentences from outside mention nobody and link to nothing in the pull request of the night', async (t) => {
  const town = await buildTown(t);
  const tools = townTools(town);
  t.after(() => tools.close());
  const issue = { key: 'issue-1', rule: 'javascript:S117', severity: 'MINOR', message: 'Ask @octocat | <b> about #12.', file: 'lib/rules.js', line: 3 };
  const payload: JobPayload = { file: 'lib/rules.js', function: 'isSmall', fileHash: '', bugs: [], harmless: [], issue };
  const url = `https://github.com/${town.repo}/pull/7`;
  tools.ledger.addJob({ id: 'job-1', kind: 'renovate', title: 'Fix it', payload });
  tools.ledger.updateJob('job-1', { pullRequest: url });
  tools.log('inspector', 'merged', { kind: 'merged', job: 'job-1', number: 7 });
  // Git allows all of these signs in the name of a branch.
  git(town.remote, 'branch', 'inside-job/night-1', 'main');
  await new NightPull({ branch: 'inside-job/night-1', into: 'next`@octocat`#12' }, tools).keep();

  const [night] = nightPulls(town);
  const lines = (night?.body ?? '').split('\n');
  assert.match(night?.title ?? '', /^Inside Job, \d{1,2} [A-Z][a-z]+ \d{4}: 1 repair$/, 'nothing in it comes from outside');
  assert.ok(lines[0]?.endsWith('branch `inside-job/night-1` this night. Only a human merges it into `` next`@octocat`#12 ``.'), lines[0]);
  assert.ok(lines.includes(`- [#7](${url}): Fix isSmall(): Ask \`@octocat\` \\| &lt;b> about \`#12\``), night?.body);
});

test('a night for a human that reaches its spending limit still ends in the one pull request and its last gate', async (t) => {
  const town = await buildTown(t, { openIssues: [NAMING], costUsd: 0.1 }, { more: true });
  const began = mainOf(town);
  const flags = [...HUMAN, '--max-cost', '0.20'];
  // The renovation is the second job. Its merge is not in the night's pull request yet when the crew dies.
  await workUntilKilled(t, town, 'renovated', {}, flags);
  assert.match(nightPulls(town)[0]?.title ?? '', /: 1 alarm$/);
  const keepsWatch = (event: LedgerEvent): boolean => dataOf(event)['why'] === 'the spending limit lets no new job begin';
  const { code, events, facts } = await workShift(town, keepsWatch, {}, flags);
  assert.equal(code, 0);
  assert.equal(town.launches().length, 2, 'no third job began');

  const [limit, ...others] = ofKind(events, 'spending-limit');
  assert.deepEqual([dataOf(limit)['costUsd'], others], [0.2, []]);
  const [night, ...more] = nightPulls(town);
  assert.deepEqual([night?.state, more], ['OPEN', []]);
  assert.match(night?.title ?? '', /: 1 alarm and 1 repair$/);
  const [verdict, ...again] = ofKind(events, 'night-verdict');
  const { head, status, checksStatus } = dataOf(verdict);
  assert.deepEqual([head, status, checksStatus, again], [git(town.remote, 'rev-parse', String(night?.branch)), 'passed', 'passed', []]);
  assert.ok((limit?.id ?? Infinity) < (verdict?.id ?? 0));
  assert.ok(facts.lastLook !== null && 'at' in facts.lastLook);
  assert.equal(mainOf(town), began);
  assert.match(pageOf(town), new RegExp(`Merge pull request ${night?.number}<`));
});

test('the lines of SonarQube, which only knows the default branch, are found again in the code of the night', async (t) => {
  // The repair of `isSmall` adds a line above `clamp`, and rewrites the line of the second issue.
  const openIssues: OpenIssue[] = [
    { ...NAMING, key: 'issue-1' },
    { ...NAMING, key: 'issue-2', line: 4, message: 'Name this number.' },
    { ...NAMING, key: 'issue-3', line: 9, message: 'Use braces.' },
  ];
  const town = await buildTown(t, { openIssues, renovator: ['grows', 'braces'] }, { tested: true });
  const { code, jobs } = await workShift(town, isIdle, {}, HUMAN);
  assert.equal(code, 0);
  const tasks = town.launches().filter(({ role }) => role === 'renovator').map(({ task }) => [/^Key: (.+)$/m.exec(task)?.[1], /^Line: (.+)$/m.exec(task)?.[1]]);
  assert.deepEqual(tasks, [['issue-1', '3'], ['issue-3', '10']]);
  const second = jobs.find(({ payload }) => (payload as JobPayload).issue?.key === 'issue-2');
  assert.equal(second?.outcome, 'harmless');
  assert.match(second?.reason ?? '', /^An earlier repair of this night rewrote the line that SonarQube reported\./);
});

test('a default branch that wants an approval gets a human, and refuses a crew that insists', async (t) => {
  for (const approvals of [{ classic: 1 }, { ruleset: 2 }]) {
    const town = await buildTown(t, { approvals });
    const began = mainOf(town);
    const refused = await workShift({ ...town, runDir: `${town.runDir}1` }, () => false, {}, ['--merge', 'crew']);
    assert.equal(refused.code, 3);
    assert.ok(refused.events.some(({ message }) => /INSIDE_JOB_MERGE \(--merge\) is crew, but main wants [12] approvals?/.test(message)));
    assert.deepEqual([ofKind(refused.events, 'clock-in'), town.launches(), town.github().pulls], [[], [], []]);

    const isMerged = ({ kind }: LedgerEvent): boolean => kind === 'night-pull-request';
    const { code, events } = await workShift(town, isMerged);
    assert.equal(code, 0);
    const [clockIn] = ofKind(events, 'clock-in');
    assert.equal(dataOf(clockIn)['merge'], 'human');
    assert.match(clockIn?.message ?? '', /main wants [12] approvals?, so everything goes into inside-job\/night-/);
    // GitHub calls it blocked, because only the approval is missing.
    const [verdict] = ofKind(events, 'night-verdict').map(dataOf);
    assert.deepEqual([verdict?.['status'], verdict?.['checksStatus'], verdict?.['mergeState']], ['passed', 'passed', 'BLOCKED']);
    assert.equal(mainOf(town), began);
  }
});

test('a night that somebody merges or closes while the crew works is over, and gets no second pull request', async (t) => {
  for (const state of ['MERGED', 'CLOSED'] as const) {
    const town = await buildTown(t, { openIssues: [NAMING] });
    let isDecided = false;
    const decide = ({ kind }: LedgerEvent): boolean => {
      if (kind === 'night-pull-request' && !isDecided) {
        isDecided = true;
        town.decide(nightPulls(town)[0]?.number ?? 0, state);
      }
      return false;
    };
    const { code, events } = await workShift(town, decide, {}, HUMAN);
    assert.equal(code, 0);
    assert.equal(nightPulls(town).length, 1);
    assert.deepEqual(ofKind(events, 'night-decided').map((event) => dataOf(event)['state']), [state.toLowerCase()]);
    assert.deepEqual(ofKind(events, 'night-verdict'), []);
    assert.equal(events.at(-1)?.kind, 'clock-out');
  }
});
