import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Worker } from 'node:worker_threads';
import { Ledger } from '../src/ledger.ts';
import type { BreakIn, Verdict } from '../src/ledger.ts';
import { temporaryDirectory, withinASecond } from './helpers.ts';

const LEDGER_MODULE = new URL('../src/ledger.ts', import.meta.url).href;
const LIMIT = { timeout: 60_000 };

/** Opens and closes one ledger after the other, each at the same moment as the other threads do. */
const OPENER = `
  const { parentPort, workerData } = require('node:worker_threads');
  const { ledgerModule, paths, timeoutMs, threads, arrivals } = workerData;
  function open(Ledger, path) {
    const start = performance.now();
    let error = null;
    try {
      new Ledger(path, { timeoutMs }).close();
    } catch (thrown) {
      error = thrown.message;
    }
    return { error, tookMs: performance.now() - start };
  }
  import(ledgerModule).then(({ Ledger }) => {
    parentPort.postMessage(paths.map((path, round) => {
      Atomics.add(arrivals, round, 1);
      Atomics.notify(arrivals, round);
      let arrived;
      while ((arrived = Atomics.load(arrivals, round)) < threads) Atomics.wait(arrivals, round, arrived);
      return open(Ledger, path);
    }));
  });
`;

type Opening = { error: string | null; tookMs: number };

/** Returns how each opening went, in every thread. */
async function openInThreads(
  t: TestContext,
  threads: number,
  paths: readonly string[],
  timeoutMs?: number,
): Promise<Opening[]> {
  const arrivals = new Int32Array(new SharedArrayBuffer(4 * paths.length));
  const workerData = { ledgerModule: LEDGER_MODULE, paths, timeoutMs, threads, arrivals };
  const openings = Array.from({ length: threads }, () => {
    const worker = new Worker(OPENER, { eval: true, workerData });
    t.after(() => worker.terminate());
    return new Promise<Opening[]>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    });
  });
  return (await Promise.all(openings)).flat();
}

function breakIn(key: string, boot: number): BreakIn {
  return {
    key,
    file: 'lib/parse.js',
    line: 1208,
    function: 'parse',
    original: '<',
    replacement: '<=',
    verdict: 'got-away',
    durationMs: 812.5,
    boot,
  };
}

test('a second break-in with the same key is refused', (t) => {
  const ledger = new Ledger(join(temporaryDirectory(t), 'ledger.db'));
  t.after(() => ledger.close());
  const first = breakIn('same-key', ledger.recordBoot('clock-in'));
  ledger.recordBreakIn(first);
  assert.throws(() => ledger.recordBreakIn({ ...first, verdict: 'caught' }), /UNIQUE constraint failed: breakins\.key/);
  assert.deepEqual(ledger.breakIns(), [first]);
  assert.ok(ledger.hasBreakIn('same-key'));
  assert.ok(!ledger.hasBreakIn('other-key'));
});

test('a break-in with an unknown verdict or boot is refused', (t) => {
  const ledger = new Ledger(join(temporaryDirectory(t), 'ledger.db'));
  t.after(() => ledger.close());
  const boot = ledger.recordBoot('clock-in');
  assert.throws(() => ledger.recordBreakIn({ ...breakIn('a', boot), verdict: 'maybe' as Verdict }), /CHECK constraint/);
  assert.throws(() => ledger.recordBreakIn(breakIn('b', boot + 1)), /FOREIGN KEY constraint/);
});

test('everything in the ledger survives being reopened', (t) => {
  const path = join(temporaryDirectory(t), 'night', 'ledger.db');
  const started = new Date('2026-12-22T20:44:07.000Z');
  const first = new Ledger(path);
  assert.ok(existsSync(`${path}-wal`), 'the ledger is not in WAL mode');
  const boot = first.recordBoot('clock-in', 41, started);
  first.recordBreakIn({ ...breakIn('key', boot), function: null });
  first.addJob({ id: 'job-1', kind: 'alarm', title: 'Wire parse', payload: { holes: ['key'] } });
  first.updateJob('job-1', { state: 'done', outcome: 'merged', mergeCommit: 'abc123' });
  first.saveCheckpoint({ job: 'job-1', sequence: 2, body: { step: 'fit' } });
  first.saveCheckpoint({ job: 'job-1', sequence: 1, body: { step: 'case' } });
  first.recordHandoff({ job: 'job-1', fromRole: 'burglar', toRole: 'locksmith', note: 'one hole' });
  first.close();

  const second = new Ledger(path);
  t.after(() => second.close());
  second.recordBoot('restart', 42, started);
  assert.deepEqual(second.boots(), [
    { id: 1, pid: 41, startedAt: started.toISOString(), kind: 'clock-in' },
    { id: 2, pid: 42, startedAt: started.toISOString(), kind: 'restart' },
  ]);
  assert.deepEqual(second.breakIns(), [{ ...breakIn('key', boot), function: null }]);
  assert.deepEqual(second.jobs(), [
    {
      id: 'job-1',
      kind: 'alarm',
      title: 'Wire parse',
      payload: { holes: ['key'] },
      state: 'done',
      outcome: 'merged',
      reason: null,
      pullRequest: null,
      mergeCommit: 'abc123',
    },
  ]);
  assert.deepEqual(second.checkpoints('job-1'), [
    { job: 'job-1', sequence: 1, body: { step: 'case' } },
    { job: 'job-1', sequence: 2, body: { step: 'fit' } },
  ]);
  assert.deepEqual(second.handoffs('job-1'), [
    { job: 'job-1', fromRole: 'burglar', toRole: 'locksmith', note: 'one hole' },
  ]);
});

test('a recorded boot survives SIGKILL', (t) => {
  const path = join(temporaryDirectory(t), 'ledger.db');
  const script = `
    const { Ledger } = await import(process.argv[1]);
    new Ledger(process.argv[2]).recordBoot('clock-in');
    process.kill(process.pid, 'SIGKILL');
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, LEDGER_MODULE, path]);
  assert.equal(child.signal, 'SIGKILL', child.stderr.toString());

  const ledger = new Ledger(path);
  t.after(() => ledger.close());
  assert.deepEqual(ledger.boots().map((boot) => boot.pid), [child.pid]);
});

test('a ledger that is only read must exist, stays as it is and gets no company', (t) => {
  const directory = temporaryDirectory(t);
  // The address of the file must not end at these signs.
  const path = join(directory, 'night #1 100%?.db');
  assert.throws(() => new Ledger(path, { readOnly: true }));
  const writer = new Ledger(path);
  const boot = writer.recordBoot('clock-in');
  const during = new Ledger(path, { readOnly: true });
  assert.equal(during.boots().length, 1, 'a night that is still open can be read');
  during.close();
  writer.close();
  const reader = new Ledger(path, { readOnly: true });
  assert.deepEqual(reader.boots().map(({ id }) => id), [boot]);
  assert.throws(() => reader.recordBoot('restart'), /readonly/);
  reader.close();
  assert.deepEqual(readdirSync(directory), ['night #1 100%?.db']);
});

test('a new ledger can be opened by two at the same moment', LIMIT, async (t) => {
  const directory = temporaryDirectory(t);
  // They get in each other's way in a few rounds out of a hundred.
  const paths = Array.from({ length: 600 }, (_, round) => join(directory, `${round}.db`));
  const openings = await openInThreads(t, 2, paths);
  assert.equal(openings.length, 2 * paths.length);
  assert.deepEqual(openings.filter(({ error }) => error !== null), []);
});

test('a ledger whose lock is never released cannot be opened, but only after the wait', LIMIT, async (t) => {
  const directory = temporaryDirectory(t);
  const inWalMode = join(directory, 'wal.db');
  new Ledger(inWalMode).close();
  const holds: [string, string][] = [
    [join(directory, 'read.db'), 'BEGIN; SELECT * FROM sqlite_schema'],
    [join(directory, 'written.db'), 'BEGIN IMMEDIATE'],
    [join(directory, 'exclusive.db'), 'BEGIN EXCLUSIVE'],
    [inWalMode, 'BEGIN IMMEDIATE'],
  ];
  for (const [path, sql] of holds) {
    const holder = new DatabaseSync(path);
    t.after(() => holder.close());
    holder.exec(sql);
  }
  const timeoutMs = 300;
  const openings = await openInThreads(t, 1, holds.map(([path]) => path), timeoutMs);
  assert.equal(openings.length, holds.length);
  for (const [index, { error, tookMs }] of openings.entries()) {
    const what = `${holds[index]?.join(': ')} took ${Math.round(tookMs)} ms`;
    assert.equal(error, 'database is locked', what);
    assert.ok(tookMs >= timeoutMs && tookMs < 5000, what);
  }
});

test('a file that is no ledger is refused at once, and closed', (t) => {
  const path = join(temporaryDirectory(t), 'ledger.db');
  writeFileSync(path, 'This is no ledger. '.repeat(100));
  const close = t.mock.method(DatabaseSync.prototype, 'close');
  withinASecond(() => assert.throws(() => new Ledger(path), /file is not a database/));
  assert.equal(close.mock.callCount(), 1);
});

test('adding a job twice keeps the first one and its progress', (t) => {
  const ledger = new Ledger(join(temporaryDirectory(t), 'ledger.db'));
  t.after(() => ledger.close());
  const job = { id: 'job-1', kind: 'alarm', title: 'Wire parse', payload: null };
  assert.equal(ledger.addJob(job), true);
  ledger.updateJob('job-1', { state: 'running' });
  assert.equal(ledger.addJob({ ...job, title: 'Something else' }), false);
  assert.equal(ledger.job('job-1')?.title, 'Wire parse');
  assert.equal(ledger.job('job-1')?.state, 'running');
  assert.throws(() => ledger.updateJob('job-2', { state: 'running' }), /No job job-2/);
});
