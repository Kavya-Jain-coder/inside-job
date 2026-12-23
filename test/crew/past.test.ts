import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { findWaysIn } from '../../src/burglar/mutate.ts';
import { readPast } from '../../src/crew/past.ts';
import { jobsInOrder, sortFindings } from '../../src/crew/plan.ts';
import type { SettledBefore, SurveyedFile } from '../../src/crew/plan.ts';
import { Ledger } from '../../src/ledger.ts';
import { openLog } from '../../src/log.ts';
import { temporaryDirectory } from '../helpers.ts';

const FILE = 'lib/door.js';
const DOOR = 'function open(n) {\n  return n > 1;\n}\n';
const GATE = 'function pass(n) {\n  return n > 1;\n}\n';
const BEFORE = '2026-12-24T00:00:00.000Z';

function fileOf(text: string, suiteHash = 'tonight') {
  return { file: FILE, text, suiteHash, waysIn: findWaysIn(FILE, text, suiteHash) };
}

/** The jobs that a night planned for `text`, one for each function. */
function jobsFor(text: string, suiteHash: string) {
  const file = fileOf(text, suiteHash);
  const missed = new Set(file.waysIn.map(({ key }) => key));
  return jobsInOrder(sortFindings([{ ...file, missed }], [], { id: suiteHash, holesPerJob: 10 }), [], { id: suiteHash, holesPerJob: 10 });
}

/** Writes a made-up ledger. Every job of `open` ends with `outcome`, or has all its bugs called harmless. */
function writeNight(runs: string, name: string, outcome: 'needs-human' | 'harmless' | 'merged', more: { repo?: string; payload?: object; text?: string } = {}): void {
  const directory = join(runs, name);
  const ledger = new Ledger(join(directory, 'ledger.db'));
  const time = new Date(`${name.slice(0, 10)}T01:00:00.000Z`);
  ledger.recordBoot('clock-in', 1, time);
  const log = openLog(ledger, directory, () => time);
  log('crew', 'clocks in', { kind: 'clock-in', repo: more.repo ?? 'someone/house' });
  for (const { id, kind, title, payload } of jobsFor(more.text ?? DOOR + GATE, name)) {
    ledger.addJob({ id, kind, title, payload: { ...payload, ...more.payload } });
    log('crew', title, { kind: 'job-started', job: id, jobKind: kind, title });
    for (const { key } of payload.bugs) if (outcome === 'harmless') log('locksmith', 'harmless', { kind: 'harmless', job: id, key, reason: 'Never read.' });
    if (outcome === 'merged') log('burglar', 'proof', { kind: 'proof', job: id, green: true, caught: payload.bugs.map(({ key }) => key) });
    log('crew', outcome, { kind: 'job-finished', job: id, outcome });
    ledger.updateJob(id, { state: 'finished', outcome });
  }
  log('crew', 'clocks out', { kind: 'clock-out' });
  ledger.close();
}

function runsOf(t: TestContext) {
  const runs = join(temporaryDirectory(t), 'runs');
  return { runs, read: (only?: string[]) => readPast({ runDir: join(runs, '2026-12-24-1'), repo: 'Someone/House', before: BEFORE, ...(only && { only }) }) };
}

test('a verdict holds for a function that moved, and not for one that changed', (t) => {
  const { runs, read } = runsOf(t);
  writeNight(runs, '2026-12-22-1', 'harmless');
  const namesIn = (text: string): string[] => {
    const file = fileOf(text);
    const verdicts = read().verdictsIn(file);
    return [...new Set(file.waysIn.filter(({ key }) => verdicts.get(key)?.harmless !== undefined).map((bug) => bug.function?.name ?? ''))];
  };
  assert.deepEqual(namesIn(DOOR + GATE), ['open', 'pass']);
  assert.deepEqual(namesIn(`// Moved.\n\n${GATE}${DOOR}`), ['pass', 'open']);
  assert.deepEqual(namesIn(DOOR.replace('return n', 'return  n') + GATE), ['pass']);
  assert.equal(read().verdictsIn({ file: FILE, text: 'function broken( {', suiteHash: 'tonight', waysIn: [] }).size, 0);
});

test('the newest night has the last word on a bug', (t) => {
  const { runs, read } = runsOf(t);
  writeNight(runs, '2026-12-22-1', 'needs-human');
  writeNight(runs, '2026-12-22-2', 'harmless');
  const file = fileOf(DOOR + GATE);
  const verdicts = () => [...read().verdictsIn(file).values()];
  assert.ok(verdicts().length > 0 && verdicts().every(({ harmless, waiting }) => harmless?.reason === 'Never read.' && waiting === undefined));
  assert.deepEqual(read().nights, ['2026-12-22-2', '2026-12-22-1']);
  writeNight(runs, '2026-12-22-10', 'merged');
  assert.ok(verdicts().every(({ harmless, waiting }) => harmless === undefined && waiting === undefined));
});

test('a ledger from before functions had hashes counts while the whole file is the same', (t) => {
  const { runs, read } = runsOf(t);
  writeNight(runs, '2026-12-22-1', 'harmless', { payload: { functionHash: undefined } });
  assert.ok(read().verdictsIn(fileOf(DOOR + GATE)).size > 0);
  assert.equal(read().verdictsIn(fileOf(`${DOOR}${GATE}// One more line.\n`)).size, 0);
});

test('nights of another repository and later ones are no past, and an odd job makes a ledger unusable', (t) => {
  const { runs, read } = runsOf(t);
  assert.deepEqual([read().nights, read().unreadable], [[], []]);
  writeNight(runs, '2026-12-22-1', 'harmless');
  writeNight(runs, '2026-12-22-2', 'harmless', { repo: 'someone/shed' });
  writeNight(runs, '2026-12-25-1', 'harmless');
  writeNight(runs, '2026-12-21-1', 'harmless', { payload: { bugs: [{ key: 'a' }] } });
  assert.deepEqual(read().nights, ['2026-12-22-1']);
  assert.deepEqual(read().unreadable.map(({ night }) => night), ['2026-12-21-1']);
  assert.match(read().unreadable[0]?.why ?? '', /is not written as this crew writes one$/);
  assert.deepEqual([read([]).nights, read([]).unreadable], [[], []]);
});

test('a folder without a ledger is no earlier night, and a ledger that cannot be used is told', (t) => {
  const { runs, read } = runsOf(t);
  writeNight(runs, '2026-12-22-1', 'harmless');
  for (const name of ['2026-12-21-1', '2026-12-22-2']) mkdirSync(join(runs, name));
  writeFileSync(join(runs, '2026-12-21-1', 'events.jsonl'), '');
  writeFileSync(join(runs, '2026-12-22-2', 'ledger.db'), 'This is no ledger. '.repeat(400));
  const { nights, unreadable } = read();
  assert.deepEqual(nights, ['2026-12-22-1']);
  assert.deepEqual(unreadable, [{ night: '2026-12-22-2', why: 'file is not a database' }]);
});

test('nobody renovates a function while a bug in it waits, and a harmless one is no obstacle', () => {
  const file = fileOf(DOOR);
  const keys = new Set(file.waysIn.map(({ key }) => key));
  const issue = { key: 'issue', rule: 'javascript:S1', severity: 'MINOR', message: 'Rename this.', file: FILE, line: 1 };
  const plan = (before: Partial<SettledBefore>) => {
    const none = new Set<string>();
    const surveyed: SurveyedFile = { ...file, missed: keys, before: { harmless: none, waiting: none, issues: none, ...before } };
    const batch = sortFindings([surveyed], [issue], { id: 'night', holesPerJob: 10 });
    return { jobs: jobsInOrder(batch, [], { id: 'night', holesPerJob: 10 }), whys: batch.refusals.map(({ why }) => why) };
  };
  assert.deepEqual([plan({ waiting: keys }).jobs.length, plan({ issues: new Set(['issue']) }).jobs.map(({ kind }) => kind)], [0, ['wire']]);
  assert.match(plan({ waiting: keys }).whys.join(), /still waits for you/);
  const { jobs } = plan({ harmless: keys });
  assert.deepEqual(jobs.map(({ kind, payload }) => [kind, payload.harmless.length]), [['renovate', keys.size]]);
});
