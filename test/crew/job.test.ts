import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as nodeTest } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { WayIn } from '../../src/burglar/breakin.ts';
import { findWaysIn } from '../../src/burglar/mutate.ts';
import type { WorkOrder } from '../../src/coder.ts';
import type { Failure } from '../../src/crew/agents.ts';
import { hashText, inText, nextStep, runJob, titleOf, whyWait } from '../../src/crew/job.ts';
import type { JobPayload, JobTools } from '../../src/crew/job.ts';
import { ALARM_COMMENT, House } from '../../src/house.ts';
import { GitHubError } from '../../src/inspector/github.ts';
import { SonarError } from '../../src/inspector/sonar.ts';
import type { Job, Ledger, LedgerEvent } from '../../src/ledger.ts';
import { HOSTILE_LENGTH, withinASecond } from '../helpers.ts';
import { townTools } from './job-process.ts';
import { RULES, RULES_SOURCE, buildTown, git } from './town.ts';
import type { Script, Town } from './town.ts';

/** Every test here starts processes, so a hang has to fail. The limit cannot fire while a test is blocked in `spawnSync`. */
const TEST_LIMIT_MS = 120_000;
const PROCESS_LIMIT_MS = 60_000;

function test(name: string, body: (t: TestContext) => Promise<void> | void): void {
  void nodeTest(name, { timeout: TEST_LIMIT_MS }, body);
}

const JOB_PROCESS = fileURLToPath(new URL('job-process.ts', import.meta.url));
const WIRE_STEPS = ['case', 'fit', 'prove', 'open', 'gate', 'merge', 'close'];
const ALL_STEPS = ['case', 'fit', 'prove', 'renovate', 'prove-again', 'open', 'gate', 'merge', 'close'];
const ISSUE = { key: 'issue-1', rule: 'javascript:S117', severity: 'MINOR', message: 'Rename <this>.', file: RULES, line: 3 };
const REPORTED = { key: ISSUE.key, rule: ISSUE.rule, message: ISSUE.message, line: ISSUE.line };

const waysIn = findWaysIn(RULES, RULES_SOURCE, 'the suite of the survey');
const inFunction = (name: string): WayIn[] => waysIn.filter((bug) => bug.function?.name === name);
/** The bugs that the town's tests miss: two in `isSmall`, and one harmless one on each border of `clamp`. */
const SMALL_HOLES = inFunction('isSmall').filter((bug) => bug.kind !== 'skipped-line');
const CLAMP_HOLES = inFunction('clamp').filter((bug) => bug.replacement === '<=' || bug.replacement === '>=');

function wire(bugs: readonly WayIn[], name: string | null = 'isSmall'): JobPayload {
  return { file: RULES, function: name, fileHash: hashText(RULES_SOURCE), bugs, harmless: [] };
}

const RENOVATE: JobPayload = { ...wire(SMALL_HOLES), issue: ISSUE };

function addJob(ledger: Ledger, payload: JobPayload, id = 'job-1'): Job {
  const kind = payload.issue === undefined ? 'wire' : 'renovate';
  ledger.addJob({ id, kind, title: titleOf(payload), payload });
  const job = ledger.job(id);
  assert.ok(job);
  return job;
}

async function openJob(t: TestContext, payload: JobPayload, script: Script = {}, changes: Partial<JobTools> = {}) {
  const town = await buildTown(t, script, { tested: payload.issue !== undefined });
  await new House(town.nightDir).prepare(town.target);
  const tools = townTools(town, changes);
  t.after(() => tools.close());
  const job = addJob(tools.ledger, payload);
  const of = (kind: string): Array<Record<string, unknown>> =>
    tools.ledger.events().filter((event) => event.kind === kind).map((event) => event.data as Record<string, unknown>);
  return { town, tools, job, of, run: () => runJob(job, tools) };
}

test('what the coder notes is in the log, and the next try knows how long the full check took', async (t) => {
  const { tools, run } = await openJob(t, wire(SMALL_HOLES), { locksmith: ['lazy', 'good'] });
  const work = tools.coder.work.bind(tools.coder);
  const checks: Array<number | undefined> = [];
  t.mock.method(tools.coder, 'work', (order: WorkOrder) => {
    checks.push(order.checkMs);
    order.note('a line from the test');
    order.note('a hang from the test', 'hung');
    return work(order);
  });
  assert.equal((await run())?.outcome, 'merged');
  assert.equal(checks.length, 2);
  assert.equal(checks[0], undefined);
  assert.ok((checks[1] ?? 0) > 0, `${checks[1]} ms`);
  // A job that has not run a check yet uses what an earlier job found out.
  await runJob(addJob(tools.ledger, wire(CLAMP_HOLES, 'clamp'), 'job-2'), tools);
  assert.equal(checks.length, 3);
  assert.ok((checks[2] ?? 0) > 0, `${checks[2]} ms`);
  const lines = tools.ledger.events().filter(({ job, message }) => job === 'job-1' && message === 'a line from the test');
  assert.deepEqual(lines.map(({ role, job, kind, data }) => ({ role, job, kind, data })), [
    { role: 'locksmith', job: 'job-1', kind: 'note', data: { attempt: 1 } },
    { role: 'locksmith', job: 'job-1', kind: 'note', data: { attempt: 2 } },
  ]);
  const hangs = tools.ledger.events().filter(({ kind }) => kind === 'hung');
  assert.deepEqual(hangs.map(({ message, data }) => [message, data]).slice(0, 1), [['a hang from the test', { attempt: 1 }]]);
});

test('what Tirion noticed is logged once for each remark, and is nowhere on GitHub', async (t) => {
  const { town, tools, of, run } = await openJob(t, wire(SMALL_HOLES), { locksmith: ['lazy', 'quota', 'good'] });
  const work = tools.coder.work.bind(tools.coder);
  const remark = { what: 'zebra: it never returns.', file: RULES, function: 'clamp', code: 'zebra(clamp)' };
  const other = { ...remark, what: 'zebra: it is wrong for NaN.' };
  t.mock.method(tools.coder, 'work', async (order: WorkOrder) => ({ ...(await work(order)), noticed: [remark, other] }));
  assert.equal((await run())?.outcome, 'merged');
  assert.equal(of('tirion').length, 3);
  assert.deepEqual(of('noticed'), [remark, other]);
  const events = tools.ledger.events().filter(({ kind }) => kind === 'noticed');
  assert.deepEqual(events.map(({ role, job }) => [role, job]), [['locksmith', 'job-1'], ['locksmith', 'job-1']]);
  const messages = tools.ledger.events().map(({ message }) => message);
  const commits = git(town.remote, 'log', '--all', '--patch', '--format=%B');
  assert.doesNotMatch(JSON.stringify([town.github(), messages]) + commits, /zebra/);

  // The same remark from another job is one more event.
  await runJob(addJob(tools.ledger, wire(CLAMP_HOLES, 'clamp'), 'job-2'), tools);
  assert.equal(of('noticed').length, 4);
});

const finishedSteps = (events: readonly LedgerEvent[]): unknown[] =>
  events.filter((event) => event.kind === 'step-finished').map((event) => (event.data as { step: string }).step);

test('a hole becomes a merged test, and every step and handoff is on record', async (t) => {
  const { town, tools, of, run } = await openJob(t, wire(SMALL_HOLES));
  const ending = await run();
  assert.deepEqual(ending, { outcome: 'merged', reason: '2 of 2 planted bugs caught, and the gate and the checks passed.' });

  const { pulls, statuses, heads } = town.github();
  const [pull] = pulls;
  assert.equal(pulls.length, 1);
  assert.equal(pull?.state, 'MERGED');
  assert.equal(pull?.title, 'Catch 2 bugs the tests missed in isSmall() near line 4');
  assert.match(pull?.body ?? '', /^\| `lib\/rules\.js:4` `<` became `<=` \| passed \| ten is not \\\| small \|$/m);
  assert.match(pull?.body ?? '', /^Someone could have made these mistakes in `isSmall\(\)`/);
  assert.match(pull?.body ?? '', /^Tirion wrote the tests\.$/m);
  assert.deepEqual(statuses.map(({ commit, context, description }) => [commit, context, description]), [
    [heads[0], 'inside-job/proof', '2 of 2 planted bugs caught'],
  ]);
  assert.match(town.merged('test/alarm.rules.isSmall.js'), /^\/\/ Alarms by Inside Job\. .+\n[\s\S]+by a stand-in/);
  assert.equal(git(town.remote, 'log', '-1', '--format=%B', `${heads[0]}`), pull?.title);

  assert.deepEqual(finishedSteps(tools.ledger.events()), WIRE_STEPS);
  const keys = SMALL_HOLES.map((bug) => bug.key);
  assert.deepEqual(of('job-started')[0]?.['holes'], keys);
  assert.deepEqual(of('proof'), [
    { green: true, caught: keys, stillOpen: [], caughtBy: Object.fromEntries(keys.map((key) => [key, 'ten is not | small'])), attempt: 1 },
  ]);
  assert.deepEqual(of('merged'), [{ number: 1, head: heads[0], commit: pull?.mergeCommit?.oid }]);
  assert.deepEqual(tools.ledger.handoffs('job-1').map(({ fromRole, toRole }) => `${fromRole} to ${toRole}`), [
    'burglar to locksmith',
    'locksmith to burglar',
    'burglar to inspector',
  ]);
  const deliveries = await tools.mailbox.listDeliveries({ sessionId: 'job-1', includeExpired: true });
  assert.deepEqual(deliveries.map((delivery) => delivery.status), ['acknowledged', 'acknowledged', 'acknowledged']);
  assert.deepEqual(of('handoff').map((data) => data['delivery']).sort(), deliveries.map(({ id }) => id).sort());

  const { state, outcome, pullRequest, mergeCommit } = tools.ledger.job('job-1') ?? {};
  assert.deepEqual({ state, outcome, pullRequest, mergeCommit }, {
    state: 'finished',
    outcome: 'merged',
    pullRequest: pull?.url,
    mergeCommit: pull?.mergeCommit?.oid,
  });
  assert.match(town.launches()[0]?.task ?? '', />=12/, 'the task names the supported versions of Node');
  assert.deepEqual(readdirSync(join(town.nightDir, 'workbenches')), []);
});

test('a renovation runs all nine steps and is merged when every bug is still caught', async (t) => {
  const { town, tools, of, run } = await openJob(t, RENOVATE, { openIssues: [REPORTED] });
  assert.equal((await run())?.outcome, 'merged');
  assert.deepEqual(finishedSteps(tools.ledger.events()), ALL_STEPS);
  assert.match(town.merged(RULES), /isSmall\(number\)/);
  assert.deepEqual(town.launches().map(({ role }) => role), ['renovator']);
  const keys = SMALL_HOLES.map((bug) => bug.key);
  assert.deepEqual(of('proof').at(-1), { green: true, caught: keys, stillOpen: [], caughtBy: {}, attempt: 1 });
  const [pull] = town.github().pulls;
  assert.equal(pull?.title, 'Fix isSmall(): Rename <this>');
  assert.match(pull?.body ?? '', /`javascript:S117`: Rename &lt;this>\./);
});

test('a renovation that changes behaviour goes back, and the second try is merged', async (t) => {
  const { town, of, run } = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['breaks', 'good'] });
  // The second try starts from what the first one left, so the stand-in has to find its place again.
  town.setScript({ openIssues: [REPORTED], renovator: ['nothing', 'good'] });
  assert.equal((await run())?.outcome, 'merged');
  assert.deepEqual(of('proof').map((proof) => [proof['green'], proof['attempt']]), [[true, 1], [false, 1], [true, 2]]);
  assert.match(town.launches()[1]?.task ?? '', /No file was changed/);
});

test('a renovation that breaks the tests three times goes to the human without a pull request', async (t) => {
  const { town, of, run } = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['breaks', 'nothing'] });
  const ending = await run();
  assert.equal(ending?.outcome, 'needs-human');
  assert.match(ending?.reason ?? '', /^Stopped after 3 tries: The full check .* failed with exit code 1/);
  assert.deepEqual(of('proof').slice(1).map((proof) => proof['green']), [false, false, false]);
  assert.deepEqual(town.github().pulls, []);
});

test('nobody renovates a function in which a bug still goes unnoticed, or an issue that is gone', async (t) => {
  const clamp = { ...RENOVATE, function: 'clamp', bugs: inFunction('clamp') };
  const open = await openJob(t, clamp, { openIssues: [REPORTED] });
  const ending = await open.run();
  assert.equal(ending?.outcome, 'needs-human');
  assert.match(ending?.reason ?? '', /the tests still miss 2 bugs there: lib\/rules\.js:8 < became <=/);
  assert.deepEqual(open.town.launches(), []);

  const harmless = await openJob(t, { ...clamp, harmless: CLAMP_HOLES.map((bug) => bug.key) }, { openIssues: [REPORTED], renovator: ['nothing'] });
  await harmless.run();
  assert.equal(harmless.town.launches().length, 3, 'bugs that were called harmless do not stand in the way');

  const gone = await openJob(t, RENOVATE);
  assert.match((await gone.run())?.reason ?? '', /no longer reports/);
});

test('a gate that fails once and passes after the fix is merged', async (t) => {
  const { town, of, run } = await openJob(t, wire(SMALL_HOLES), {
    verdicts: [{ gate: 'ERROR', issues: 1 }, { gate: 'OK' }],
  });
  assert.equal((await run())?.outcome, 'merged');
  assert.deepEqual(of('gate').map((gate) => gate['status']), ['failed', 'passed']);
  const { heads, pulls, statuses } = town.github();
  assert.equal(pulls.length, 1);
  assert.deepEqual(statuses.map(({ commit }) => commit), heads);
  assert.deepEqual(of('gate').map((gate) => gate['head']), heads);
  assert.match(town.launches()[1]?.task ?? '', /new_violations is 1[\s\S]*javascript:S1116 at test\/alarm/);
  assert.equal(town.launches()[0]?.session, town.launches()[1]?.session);
  assert.equal(git(town.remote, 'log', '-1', '--format=%s', `${heads[1]}`), 'Address the findings on pull request 1');
});

test('new issues under a passed gate, and a failed check, go back to Tirion too', async (t) => {
  const { town, run } = await openJob(t, wire(SMALL_HOLES), { verdicts: [{ issues: 1 }, { check: 'FAILURE' }, {}] });
  assert.equal((await run())?.outcome, 'merged');
  const tasks = town.launches().map((launch) => launch.task);
  assert.match(tasks[1] ?? '', /javascript:S1116/);
  assert.match(tasks[2] ?? '', /GitHub's check "test \(stand-in\)" failed/);
});

test('a gate that never passes ends with the human, and the pull request says why', async (t) => {
  const { town, tools, run } = await openJob(t, wire(SMALL_HOLES), { verdicts: [{ gate: 'ERROR' }] });
  const review = tools.thinkers.reviewFailure.bind(tools.thinkers);
  t.mock.method(tools.thinkers, 'reviewFailure', async (failure: Failure) => {
    const answer = await review(failure);
    return { ...answer, note: `${answer.note} Ask @octocat | @() about #12.` };
  });
  // The first close is interrupted between its comment and the close itself.
  const closing = t.mock.method(tools.github, 'closeWithReason');
  closing.mock.mockImplementationOnce(async (number: number, reason: string) => {
    await tools.github.comment(number, reason);
    throw new GitHubError('stand-in: the connection was lost', true);
  });
  const ending = await run();
  assert.equal(ending?.outcome, 'needs-human');
  assert.match(ending?.reason ?? '', /^Stopped after 3 tries: SonarQube's gate failed: new_violations .+ Ask @octocat \| @\(\) about #12\.$/);
  const [pull] = town.github().pulls;
  assert.equal(pull?.state, 'CLOSED');
  assert.equal(closing.mock.callCount(), 2);
  assert.equal(pull?.comments.length, 1, 'the comment that was left behind is known again');
  assert.match(pull?.comments[0]?.body ?? '', /^Stopped after 3 tries: SonarQube's gate failed: new\\_violations .+ Ask `@octocat` \\\| @\(\) about `#12`\.$/);
  assert.equal(town.launches().length, 3);
});

test('a bug that is missed without a reason fails the proof, and so does a test that is red on the real code', async (t) => {
  const { town, of, run } = await openJob(t, wire(SMALL_HOLES), { locksmith: ['lazy', 'red', 'good'] });
  assert.equal((await run())?.outcome, 'merged');
  assert.deepEqual(
    of('proof').map(({ green, caught, stillOpen }) => [green, (caught as string[]).length, (stillOpen as string[]).length]),
    [[true, 0, 2], [false, 0, 0], [true, 2, 0]],
  );
  assert.match(town.launches()[1]?.task ?? '', /Bug 1, lib\/rules\.js:4 < became <=, still gets past the tests/);
  assert.match(town.launches()[2]?.task ?? '', /The full check .* failed/);
});

test('harmless bugs are listed in the pull request, and a job with nothing else opens none', async (t) => {
  const mixed = await openJob(t, wire([...SMALL_HOLES, ...CLAMP_HOLES], null));
  assert.match((await mixed.run())?.reason ?? '', /^2 of 4 planted bugs caught, 2 called harmless/);
  assert.deepEqual(mixed.of('harmless').map(({ key }) => key), CLAMP_HOLES.map((bug) => bug.key));
  const [pull] = mixed.town.github().pulls;
  assert.match(pull?.body ?? '', /^- `lib\/rules\.js:8` `<` became `<=`: both sides give the same &lt;value>$/m);
  assert.equal(pull?.title, 'Catch 2 bugs the tests missed in lib/rules.js near line 4');

  const harmless = await openJob(t, wire(CLAMP_HOLES, 'clamp'));
  assert.equal((await harmless.run())?.outcome, 'harmless');
  assert.deepEqual(harmless.town.github().pulls, []);
});

test('a change outside the allowed file is thrown away and tried again', async (t) => {
  const { town, of, run } = await openJob(t, wire(SMALL_HOLES), { locksmith: ['stray', 'good'] });
  assert.equal((await run())?.outcome, 'merged');
  assert.deepEqual(of('rejected').map(({ paths }) => paths), [[RULES]]);
  assert.equal(town.merged(RULES), RULES_SOURCE.trim());
});

/** Puts one more test file on the default branch, before the job begins. */
function addTest(town: Town, file: string, text: string): void {
  writeFileSync(join(town.target, file), text);
  git(town.target, 'add', '--all');
  git(town.target, 'commit', '--quiet', '--message=Add a test');
  git(town.target, 'push', '--quiet', 'origin', 'main');
}

const ALARM = 'test/alarm.rules.isSmall.js';
const EARLIER = `${ALARM_COMMENT}\nconst assert = require('node:assert');\nassert.ok(require('../lib/rules.js').isSmall(1));\n`;

test('a later job adds to the alarm file of its function, and a change to an earlier alarm is thrown away', async (t) => {
  const { town, of, run } = await openJob(t, wire(SMALL_HOLES), { locksmith: ['weakens', 'good'] });
  addTest(town, ALARM, EARLIER);
  assert.equal((await run())?.outcome, 'merged');
  const why = `The locksmith may only add lines to ${ALARM}.`;
  assert.deepEqual(of('rejected').map(({ paths, why: reason }) => [paths, reason]), [[[ALARM], why]]);
  assert.ok(town.launches()[1]?.task.includes(why));
  const merged = town.merged(ALARM);
  assert.ok(merged.startsWith(`${EARLIER}// Written on launch 2 by a stand-in`), merged);
});

test('a file of somebody else with the name of the alarm file is left alone', async (t) => {
  const { town, run } = await openJob(t, wire(SMALL_HOLES));
  addTest(town, ALARM, '// Not from the crew.\n');
  assert.equal((await run())?.outcome, 'merged');
  assert.equal(town.merged(ALARM), '// Not from the crew.');
  assert.ok(town.merged('test/alarm.rules.isSmall-2.js').startsWith(ALARM_COMMENT));
});

test('a hole is found again after its file changed, and one that is gone is dropped', async (t) => {
  const { town, of, run } = await openJob(t, wire([...SMALL_HOLES, ...CLAMP_HOLES], null));
  const moved = RULES_SOURCE.replace("'use strict';\n", "'use strict';\n\n// moved\n").replace('  if (value > high) return high;\n', '');
  writeFileSync(join(town.target, RULES), moved);
  writeFileSync(join(town.target, 'test/rules.js'), "require('../lib/rules.js');\n");
  git(town.target, 'commit', '--quiet', '--all', '--message=Move');
  git(town.target, 'push', '--quiet', 'origin', 'main');
  assert.match((await run())?.reason ?? '', /^2 of 3 planted bugs caught, 1 called harmless/);
  assert.deepEqual(of('proof')[0]?.['caught'], SMALL_HOLES.map((bug) => bug.key));
  assert.deepEqual(of('note').map(({ key }) => key), [CLAMP_HOLES[1]?.key]);
});

test('one bug that is left is one mistake, and the last line of the job has the title of the pull request', async (t) => {
  const { town, tools, job, of, run } = await openJob(t, wire(SMALL_HOLES), { verdicts: [{ gate: 'ERROR' }, {}] });
  // It tells 10 from 11, but not `<` from `<=`.
  addTest(town, 'test/half.js', "require('node:assert').equal(require('../lib/rules.js').isSmall(10.5), false);\n");
  assert.match((await run())?.reason ?? '', /^1 of 1 planted bug caught, and/);
  assert.equal(of('caught-by-now').length, 1);
  const [pull] = town.github().pulls;
  assert.equal(job.title, 'Catch 2 bugs the tests missed in isSmall() near line 4');
  assert.equal(pull?.title, 'Catch 1 bug the tests missed in isSmall() near line 4');
  assert.match(pull?.body ?? '', /^Someone could have made this mistake in `isSmall\(\)` without any test noticing\. Not any more\.$/m);
  const last = tools.ledger.events().findLast(({ kind }) => kind === 'job-finished');
  assert.equal(last?.message, `${pull?.title}: merged. 1 of 1 planted bug caught, and the gate and the checks passed.`);
});

test('a spent quota and a lost connection are waited out, and no try is lost', async (t) => {
  const { town, tools, of, run } = await openJob(t, wire(SMALL_HOLES), { locksmith: ['quota', 'offline', 'good'] });
  town.setGitHub({ outages: 1 });
  assert.equal((await run())?.outcome, 'merged');
  assert.deepEqual(tools.waits, ['quota', 'connection', 'connection']);
  assert.deepEqual(of('tirion').map(({ result, attempt }) => [result, attempt]), [['out-of-quota', 1], ['connection-lost', 1], ['done', 1]]);
});

test('a clock-out finishes the current step, and the next run continues after it', async (t) => {
  let isOver = false;
  const { town, tools, job, run } = await openJob(t, wire(SMALL_HOLES), {}, { isOver: () => isOver });
  const { log } = tools;
  const stopping: JobTools = {
    ...tools,
    log: (role, message, data) => {
      if (data?.['step'] === 'fit') isOver = true;
      log(role, message, data);
    },
  };
  assert.equal(await runJob(job, stopping), undefined);
  assert.deepEqual(finishedSteps(tools.ledger.events()), ['case', 'fit']);
  assert.deepEqual(nextStep(job, tools.ledger.events()), { step: 'prove', number: 3, of: 7 });
  assert.equal(await run(), undefined, 'a shift that is over starts no step');
  isOver = false;
  assert.equal((await run())?.outcome, 'merged');
  assert.deepEqual(finishedSteps(tools.ledger.events()), WIRE_STEPS);
  assert.equal(town.launches().length, 1);
});

test('a job that passed its gate is merged and closed, even when its time is up', async (t) => {
  let hasGate = false;
  const { town, tools, job } = await openJob(t, wire(SMALL_HOLES), {}, { isOver: (hasPassed) => hasGate && !hasPassed });
  const { log } = tools;
  const listening: JobTools = {
    ...tools,
    log: (role, message, data) => {
      hasGate ||= data?.kind === 'gate';
      log(role, message, data);
    },
  };
  assert.equal((await runJob(job, listening))?.outcome, 'merged');
  assert.equal(town.github().pulls[0]?.state, 'MERGED');
});

test('Tirion is stopped when the last of the time is up, and the job stays unfinished', async (t) => {
  const { of, run } = await openJob(t, wire(SMALL_HOLES), {}, { cutOff: AbortSignal.abort() });
  assert.equal(await run(), undefined);
  assert.equal(of('tirion').length, 1);
  assert.notEqual(of('tirion')[0]?.['result'], 'done');
  assert.deepEqual(of('proof'), []);
});

test('a condition that was turned round is told in words, not as two long lines', async (t) => {
  const [turned] = inFunction('clamp').filter(({ kind }) => kind === 'negated-if');
  assert.ok(turned);
  const { town, run } = await openJob(t, wire([...SMALL_HOLES, turned], null));
  addTest(town, 'test/rules.js', "require('../lib/rules.js');\n");
  assert.match((await run())?.reason ?? '', /^2 of 3 planted bugs caught, 1 called harmless/);
  const body = town.github().pulls[0]?.body ?? '';
  assert.match(body, /^- `lib\/rules\.js:8` the condition `value < low` was turned round: both sides/m);
  assert.doesNotMatch(body, /!\(/);
});

test('text from outside is no markup, and what GitHub would link is in a code span', () => {
  const all = '@octocat @() #12 GH-12 <b> &amp; | * \\ `';
  assert.equal(inText(all), '`@octocat` @() `#12` `GH-12` &lt;b> &amp;amp; \\| \\* \\\\ \\`');
  const cases = [
    ['(@SonarSource/team), gh-12: Gh-12.', '(`@SonarSource/team`), `gh-12`: `Gh-12`.'],
    ['octocat/Hello-World#12... #12, @octocat@octocat#12', '`octocat/Hello-World#12`... `#12`, `@octocat@octocat#12`'],
    ['&#64;octocat &commat;octocat &#35;12', '&amp;`#64`;octocat &amp;commat;octocat &amp;`#35`;12'],
    ['`#12` snake_case_@octocat', '\\``#12`\\` `snake_case_@octocat`'],
    ['a@b.com C# #private #1a high-12 GH-1a snake_case', 'a@b.com C# #private #1a high-12 GH-1a snake\\_case'],
  ] as const;
  for (const [text, expected] of cases) assert.equal(inText(text), expected);
  for (const sign of ['@', '#', '#1', 'gh-', '.', 'a/', '`']) withinASecond(() => inText(`${sign.repeat(HOSTILE_LENGTH)}!`));
});

test('the names of tests in the table of a pull request mention nobody and link to nothing', async (t) => {
  const { town, tools, run } = await openJob(t, wire(SMALL_HOLES));
  const work = tools.coder.work.bind(tools.coder);
  t.mock.method(tools.coder, 'work', async (order: WorkOrder) => {
    const result = await work(order);
    return { ...result, verdicts: result.verdicts.map((verdict) => ({ ...verdict, test: '@octocat | @() of #12' })) };
  });
  assert.equal((await run())?.outcome, 'merged');
  const body = town.github().pulls[0]?.body ?? '';
  assert.match(body, /^\| `lib\/rules\.js:4` `<` became `<=` \| passed \| `@octocat` \\\| @\(\) of `#12` \|$/m);
});

test('the title of a renovation is the sentence of SonarQube, shortened at a word', () => {
  const title = (message: string, name: string | null = 'matcher'): string => titleOf({ ...RENOVATE, function: name, issue: { ...ISSUE, message } });
  const sentence = 'This function expects no arguments, but 1 was provided';
  assert.equal(title(`${sentence}.`), `Fix matcher(): ${sentence}`);
  assert.equal(title('Rename\n this.', null), 'Fix lib/rules.js: Rename this');
  assert.equal(title(' '), 'Fix matcher(): javascript:S117');
  const long = title('Word, '.repeat(40));
  assert.match(long, /^Fix matcher\(\): (?:Word, )+Word…$/);
  assert.ok(long.length > 90 && long.length <= 100, `${long.length} characters`);
  const hostile = withinASecond(() => title(`Rename ${','.repeat(HOSTILE_LENGTH)} this`));
  assert.equal(hostile, 'Fix matcher(): Rename…');
});

function runUntilDone(town: Town, payload: JobPayload): { kills: number; events: LedgerEvent[] } {
  const places = join(town.directory, 'places.json');
  writeFileSync(places, JSON.stringify(town));
  const before = townTools(town);
  addJob(before.ledger, payload);
  before.close();
  let kills = 0;
  for (;;) {
    const { signal, status, stderr } = spawnSync(process.execPath, [JOB_PROCESS, places], {
      encoding: 'utf8',
      timeout: PROCESS_LIMIT_MS,
    });
    if (signal !== 'SIGKILL') {
      assert.equal(status, 0, `ended with ${signal ?? status}: ${stderr}`);
      const after = townTools(town);
      const events = after.ledger.events();
      after.close();
      return { kills, events };
    }
    kills += 1;
    assert.ok(kills <= ALL_STEPS.length, 'a step was killed twice');
  }
}

for (const [name, payload, steps] of [
  ['a wire job', wire(SMALL_HOLES), WIRE_STEPS],
  ['a renovation', RENOVATE, ALL_STEPS],
] as const) {
  test(`${name} that is killed during each of its steps finishes, and nothing happens twice`, async (t) => {
    const town = await buildTown(t, { openIssues: [REPORTED] }, { tested: payload.issue !== undefined });
    await new House(town.nightDir).prepare(town.target);
    const { kills, events } = runUntilDone(town, payload);
    assert.equal(kills, steps.length);
    assert.deepEqual(finishedSteps(events), steps);
    for (const kind of ['job-started', 'pull-request', 'merged', 'job-finished']) {
      assert.equal(events.filter((event) => event.kind === kind).length, 1, kind);
    }
    const deliveries = events.filter((event) => event.kind === 'handoff').map((event) => (event.data as { delivery: string }).delivery);
    assert.equal(new Set(deliveries).size, deliveries.length);
    const { pulls, calls } = town.github();
    assert.equal(pulls.length, 1);
    assert.equal(pulls[0]?.state, 'MERGED');
    assert.equal(calls.filter((call) => call === 'pr merge').length, 1);
    assert.equal(git(town.remote, 'rev-list', '--count', '--merges', 'main'), '1');
    assert.ok(!existsSync(join(town.nightDir, 'proof', 'scratch')));
  });
}

const REASON = 'It needs <at()>, which Node 12 does not have. A human would have to drop Node 12.';
const REFUSED = { outcome: 'needs-human', reason: REASON, refused: true } as const;

test('a refusal without a change ends the job at once, in the words of Tirion', async (t) => {
  const { town, of, run } = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['refuses'] });
  assert.deepEqual(await run(), REFUSED);
  assert.deepEqual(of('job-finished'), [REFUSED]);
  assert.deepEqual([town.launches().length, of('tirion').length, town.github().pulls], [1, 1, []]);
  assert.deepEqual(of('proof').length, 1, 'only the one from before the renovation');
});

test('next to a change a refusal means nothing, and no change without one is a failed try', async (t) => {
  const beside = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['doubts'] });
  assert.equal((await beside.run())?.outcome, 'merged');
  assert.ok(!('refused' in (beside.of('job-finished')[0] ?? {})));

  const empty = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['nothing'] });
  const ending = await empty.run();
  assert.match(ending?.reason ?? '', /^Stopped after 3 tries: No file was changed\./);
  assert.deepEqual([ending?.refused, empty.town.launches().length], [undefined, 3]);
});

test('a refusal counts on the second try, once the change of the first one is taken back', async (t) => {
  const { town, of, run } = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['breaks', 'takes-back'] });
  assert.deepEqual(await run(), REFUSED);
  assert.deepEqual([of('tirion').length, town.github().pulls], [2, []]);
});

test('a refusal after a failed gate counts only when the commit is taken back, and closes the pull request', async (t) => {
  const verdicts = [{ gate: 'ERROR' }, {}] as const;
  const back = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['good', 'takes-back'], verdicts });
  assert.deepEqual(await back.run(), REFUSED);
  const { pulls } = back.town.github();
  assert.deepEqual(pulls.map(({ state }) => state), ['CLOSED']);
  assert.match(pulls[0]?.comments[0]?.body ?? '', /^It needs &lt;at\(\)>, which Node 12/);

  const kept = await openJob(t, RENOVATE, { openIssues: [REPORTED], renovator: ['good', 'refuses'], verdicts });
  await kept.run();
  assert.ok(!('refused' in (kept.of('job-finished')[0] ?? {})), 'the commit of the first try is still a change');
});

test('a crew that is killed between a refusal and the end of the job asks nobody twice', async (t) => {
  const town = await buildTown(t, { openIssues: [REPORTED], renovator: ['refuses'] }, { tested: true });
  await new House(town.nightDir).prepare(town.target);
  const { kills, events } = runUntilDone(town, RENOVATE);
  const steps = ['case', 'fit', 'prove', 'renovate', 'close'];
  assert.deepEqual([kills, finishedSteps(events)], [steps.length, steps]);
  assert.deepEqual(events.filter(({ kind }) => kind === 'job-finished').map(({ data }) => data), [REFUSED]);
  assert.equal(town.launches().length, 1);
});

test('only trouble that can pass is waited for', () => {
  const passing = [
    new GitHubError('gh pr view failed', true),
    new SonarError('could not be reached (ENOTFOUND)', '/api', undefined, true),
    new SonarError('answered 503', '/api', 503),
    new GitHubError("git failed: fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com"),
    new Error('git fetch failed in /night/house: ssh: connect to host github.com port 22: Operation timed out'),
    new Error('npm ci failed in /night/house: npm error code ECONNRESET'),
  ];
  for (const error of passing) assert.equal(whyWait(error), 'connection', error.message);
  const lasting = [
    new GitHubError('Refused to merge'),
    new SonarError('answered 401', '/api', 401),
    new Error("git fetch failed in /night/house: fatal: couldn't find remote ref"),
    'no error at all',
  ];
  for (const error of lasting) assert.equal(whyWait(error), undefined, String(error));
});
