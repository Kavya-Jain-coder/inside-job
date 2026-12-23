import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Ledger, LedgerEvent } from './ledger.ts';

export type Role = 'crew' | 'scout' | 'burglar' | 'locksmith' | 'renovator' | 'inspector' | 'editor';

/** `job` and `kind` go to their own columns; everything else is kept as data. */
export type LogData = Readonly<Record<string, unknown> & { job?: string; kind?: string }>;

export type Log = (role: Role, message: string, data?: LogData) => void;

export const EVENTS_FILE = 'events.jsonl';
export const READABLE_FILE = 'night-shift.log';

const ROLE_WIDTH = 10;

/** Opens the night's log in `directory`. Both files are only ever appended to. */
export function openLog(ledger: Ledger, directory: string, now: () => Date = () => new Date()): Log {
  mkdirSync(directory, { recursive: true });
  const eventsFile = join(directory, EVENTS_FILE);
  const readableFile = join(directory, READABLE_FILE);

  return (role, message, data = {}) => {
    const { job = null, kind = 'note', ...rest } = data;
    const time = now();
    const event = { time: time.toISOString(), role, job, kind, message: onOneLine(message), data: rest };
    // The ledger goes first: it is the record the files are checked against.
    const written: LedgerEvent = { id: ledger.recordEvent(event), ...event };
    appendFileSync(eventsFile, `${JSON.stringify(written)}\n`);
    appendFileSync(readableFile, `${readableLine(time, role, event.message)}\n`);
  };
}

function readableLine(time: Date, role: Role, message: string): string {
  return `${localTime(time)}  ${role.padEnd(ROLE_WIDTH)} ${message}`;
}

function localTime(time: Date): string {
  const date = [time.getFullYear(), twoDigits(time.getMonth() + 1), twoDigits(time.getDate())].join('-');
  const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map(twoDigits).join(':');
  return `${date} ${clock}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/** Messages can quote the target's code, which must not be able to forge a log line. */
function onOneLine(message: string): string {
  return message.replaceAll(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();
}
