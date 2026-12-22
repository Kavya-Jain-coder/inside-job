import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { Ledger } from '../src/ledger.ts';
import type { LedgerEvent } from '../src/ledger.ts';
import { EVENTS_FILE, READABLE_FILE, openLog } from '../src/log.ts';
import { temporaryDirectory } from './helpers.ts';

// Built from local time, because the readable log is in local time.
const NIGHT = new Date(2026, 11, 23, 2, 14, 7);

function openNight(t: TestContext) {
  const directory = temporaryDirectory(t);
  const ledger = new Ledger(join(directory, 'ledger.db'));
  t.after(() => ledger.close());
  const lines = (file: string): string[] => readFileSync(join(directory, file), 'utf8').trimEnd().split('\n');
  return {
    ledger,
    open: () => openLog(ledger, directory, () => NIGHT),
    jsonLines: () => lines(EVENTS_FILE).map((line) => JSON.parse(line) as LedgerEvent),
    readableLines: () => lines(READABLE_FILE),
  };
}

test('the ledger, the JSON lines and the readable log agree', (t) => {
  const night = openNight(t);
  const log = night.open();
  log('burglar', 'got in at lib/parse.js:1208', { job: 'job-1', kind: 'break-in', line: 1208 });
  log('locksmith', 'started');

  const time = NIGHT.toISOString();
  const expected = [
    {
      id: 1,
      time,
      role: 'burglar',
      job: 'job-1',
      kind: 'break-in',
      message: 'got in at lib/parse.js:1208',
      data: { line: 1208 },
    },
    { id: 2, time, role: 'locksmith', job: null, kind: 'note', message: 'started', data: {} },
  ];
  assert.deepEqual(night.ledger.events(), expected);
  assert.deepEqual(night.jsonLines(), expected);
  assert.deepEqual(night.readableLines(), [
    '2026-12-23 02:14:07  burglar    got in at lib/parse.js:1208',
    '2026-12-23 02:14:07  locksmith  started',
  ]);
});

test('opening the log again appends to it', (t) => {
  const night = openNight(t);
  night.open()('crew', 'clocked in');
  night.open()('crew', 'picked up again');
  assert.deepEqual(night.jsonLines().map((event) => event.message), ['clocked in', 'picked up again']);
  assert.equal(night.readableLines().length, 2);
});

test('a message with line breaks cannot forge a log line', (t) => {
  const night = openNight(t);
  night.open()('burglar', 'got in\r\n2026-12-23 02:15:00  inspector  gate passed\u2028\u001b[2K');
  const message = 'got in 2026-12-23 02:15:00  inspector  gate passed [2K';
  assert.equal(night.ledger.events()[0]?.message, message);
  assert.equal(night.jsonLines()[0]?.message, message);
  assert.deepEqual(night.readableLines(), [`2026-12-23 02:14:07  burglar    ${message}`]);
});
