import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JobPayload } from '../../src/crew/job.ts';
import { Ledger } from '../../src/ledger.ts';
import type { LedgerEvent } from '../../src/ledger.ts';
import { dataOf, inShort, isIdle, isPlanned, ofKind, onNight, pageOf, test, workShift, workUntilKilled } from './shift-tools.ts';
import { buildTown, git } from './town.ts';
import type { Town } from './town.ts';

/** Works a night that is stopped while its first pull request waits for SonarQube. */
async function leaveOpen(t: TestContext): Promise<Town> {
  const town = await buildTown(t, { holdsGate: true });
  const isOpened = ({ kind }: LedgerEvent): boolean => kind === 'pull-request';
  // The wait for the gate is long enough to notice the stop, and only then does the job end.
  const { facts } = await workShift(town, isOpened, {}, ['--gate-wait-minutes', '0.1']);
  assert.deepEqual(facts.jobs.map(({ outcome, pullRequest }) => [outcome, pullRequest?.number]), [['unfinished', 1]]);
  assert.equal(town.github().pulls[0]?.state, 'OPEN');
  town.setScript({});
  return town;
}

const onlyClamp = (jobs: ReadonlyArray<{ payload: unknown }>): boolean => jobs.every(({ payload }) => (payload as JobPayload).function === 'clamp');

test('an open pull request that has passed is merged before the first survey', async (t) => {
  const town = await leaveOpen(t);
  const second = onNight(town, '2026-12-23-1');
  const { events, jobs, facts } = await workShift(second, isIdle);
  assert.equal(town.github().pulls[0]?.state, 'MERGED');
  assert.equal(town.github().pulls.length, 1);
  const [merged, ...others] = ofKind(events, 'merged');
  assert.deepEqual([dataOf(merged)['number'], others], [1, []]);
  assert.equal(dataOf(merged)['commit'], git(town.remote, 'rev-parse', 'main'));
  assert.ok((merged?.id ?? Infinity) < (ofKind(events, 'survey-started')[0]?.id ?? 0));
  assert.deepEqual(inShort(jobs, events).slice(0, 2), ['wire isSmall in lib/rules.js: merged', 'wire clamp in lib/rules.js: harmless']);
  assert.deepEqual([facts.waiting, facts.jobsNeverStarted], [[], 0]);
  assert.match(pageOf(second), /after 2 nights: 2 bugs no longer get past the tests, 0 SonarQube fixes are in, and 1 pull request is merged\./);
  assert.match(pageOf(second), /Merged for earlier nights/);

  const third = await workShift(onNight(town, '2026-12-23-2'), isPlanned);
  assert.deepEqual([third.jobs, ofKind(third.events, 'gate'), third.facts.waiting], [[], [], []]);
  assert.deepEqual(third.facts.earlier?.totals, { closed: 2, fixes: 0, merged: 1 });
});

test('the last line about such a pull request has its title, also when it caught fewer bugs than its job began with', async (t) => {
  const town = await leaveOpen(t);
  // As if one of its two bugs had been caught by now when the tests were written.
  const ledger = new Ledger(join(town.runDir, 'ledger.db'));
  const proof = ledger.events().findLast(({ kind }) => kind === 'proof');
  assert.ok(proof);
  const { caught, ...data } = dataOf(proof);
  assert.equal((caught as string[]).length, 2);
  ledger.recordEvent({ ...proof, data: { ...data, caught: (caught as string[]).slice(0, 1) } });
  ledger.close();
  const { events } = await workShift(onNight(town, '2026-12-23-1'), isPlanned);
  const last = ofKind(events, 'job-finished')[0]?.message ?? '';
  assert.match(last, /^Catch 1 bug the tests missed in isSmall\(\) near line 4: merged\. The night /);
});

test('a crew that is killed right after it merged such a pull request says so once', async (t) => {
  const town = await leaveOpen(t);
  const second = onNight(town, '2026-12-23-1');
  await workUntilKilled(t, second, 'yesterday');
  assert.equal(town.github().pulls[0]?.state, 'MERGED');
  const { code, events, facts } = await workShift(second, isPlanned);
  assert.equal(code, 0);
  for (const kind of ['merged', 'earlier-nights']) assert.equal(ofKind(events, kind).length, 1, kind);
  assert.equal(facts.jobs.filter(({ earlier, outcome }) => earlier !== null && outcome === 'merged').length, 1);
  assert.equal(town.github().calls.filter((call) => call === 'pr merge').length, 1);
});

test('an open pull request that is not as the crew left it, or did not pass, stays as it is', async (t) => {
  const town = await leaveOpen(t);
  const [pull] = town.github().pulls;
  assert.ok(pull);
  const head = git(town.remote, 'rev-parse', pull.branch);
  const changes = (): number => town.github().calls.filter((call) => /^(?:pr (?:merge|close|create)|api)$/.test(call)).length;
  const changesBefore = changes();
  const look = async (name: string) => {
    const night = onNight(town, name);
    const { events, jobs, facts } = await workShift(night, isPlanned);
    assert.ok(onlyClamp(jobs), 'its bugs get no second job');
    assert.deepEqual([town.github().pulls.length, town.github().pulls[0]?.state, changes()], [1, 'OPEN', changesBefore]);
    assert.match(pageOf(night), /Finish or close: Catch 2 bugs the tests missed in isSmall\(\) near line 4<\/strong> Waiting since /);
    return { reason: facts.waiting.find(({ isOpen }) => isOpen)?.reason, events };
  };

  town.setGitHub({ pulls: [{ ...pull, reviews: [{ state: 'COMMENTED' }] }] });
  const reviewed = await look('2026-12-23-1');
  assert.equal(reviewed.reason, 'Somebody has reviewed it, so the crew leaves it alone.');
  assert.deepEqual(ofKind(reviewed.events, 'gate'), []);

  const theirs = git(town.remote, 'commit-tree', `${head}^{tree}`, '-p', head, '-m', 'By somebody else');
  git(town.remote, 'update-ref', `refs/heads/${pull.branch}`, theirs);
  town.setGitHub({ pulls: [pull] });
  assert.match((await look('2026-12-23-2')).reason ?? '', /^Its last commit is not the one that the crew pushed/);

  git(town.remote, 'update-ref', `refs/heads/${pull.branch}`, head);
  town.setScript({ verdicts: [{ gate: 'ERROR' }] });
  assert.equal((await look('2026-12-23-3')).reason, "SonarQube's gate did not pass.");

  // Whoever closes it has decided, so nobody hears of it again and nothing is tried again.
  town.setScript({});
  town.setGitHub({ pulls: [{ ...pull, state: 'CLOSED' }] });
  const closed = await workShift(onNight(town, '2026-12-23-4'), isPlanned);
  assert.ok(onlyClamp(closed.jobs));
  assert.deepEqual([closed.facts.waiting, town.github().pulls.length], [[], 1]);
});

test('a ledger that is damaged or from another version does not stop the night, and a folder without one is not mentioned', async (t) => {
  const town = await buildTown(t);
  await workShift(town, isIdle);
  const runs = join(town.directory, 'runs');
  for (const name of ['2026-12-20-1', '2026-12-21-1', '2026-12-21-2']) mkdirSync(join(runs, name));
  writeFileSync(join(runs, '2026-12-21-1', 'ledger.db'), 'This is no ledger. '.repeat(400));
  writeFileSync(join(runs, '2026-12-21-2', 'ledger.db'), '');
  const second = onNight(town, '2026-12-23-1');
  const { code, events, jobs, facts } = await workShift(second, isPlanned);
  assert.equal(code, 0);
  const said = events.map(({ message }) => message).filter((message) => message.startsWith('goes on without'));
  assert.equal(said.length, 2, said.join('\n'));
  assert.match(said.join('\n'), /2026-12-21-2: .*version 0[\s\S]*2026-12-21-1: file is not a database/);
  assert.deepEqual([jobs, facts.earlier?.count, facts.earlier?.unreadable.length], [[], 1, 2], 'the good one still counts');
  assert.match(pageOf(second), /could not use the ledgers of 2026-12-21-2 and 2026-12-21-1/);
  assert.ok(events.every(({ message, data }) => !`${message}${JSON.stringify(data)}`.includes('2026-12-20-1')));
  assert.doesNotMatch(pageOf(second), /2026-12-20-1/);
  assert.deepEqual(readdirSync(join(runs, '2026-12-22-7')).filter((name) => /-(?:wal|shm)$/.test(name)), [], 'to read a ledger leaves nothing behind');
});
