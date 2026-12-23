import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import type { CrewOptions } from '../../src/crew/shift.ts';
import { Ledger } from '../../src/ledger.ts';

/**
 * When the crew is to be killed: at the start of a rest, inside a look at one function, between two files of the
 * report, when the time is up and a pull request is open, right after the merge of an earlier night's pull request,
 * when a renovation has just ended, when SonarQube's last word on one has just been logged, right after a merge, right
 * after the night's pull request was opened, or while the crew waits for its last gate.
 */
export type Moment = 'merged' | 'opened' | 'last-gate' | 'rest' | 'look' | 'report' | 'overtime' | 'yesterday' | 'renovated' | 'answered';

export type ShiftOrder = Readonly<{ moment: Moment; flags: readonly string[]; environment: Record<string, string>; options: CrewOptions }>;

/** A crew that kills itself with SIGKILL at a certain moment. The writes it makes until then are real. */
async function main({ moment, flags, environment, options }: ShiftOrder): Promise<void> {
  const { appendFileSync, renameSync } = fs;
  const die = (): never => {
    process.kill(process.pid, 'SIGKILL');
    throw new Error('Still alive.');
  };
  let isLooking = false;
  fs.appendFileSync = (file, data, ...rest) => {
    appendFileSync(file, data, ...rest);
    const line = String(data);
    isLooking ||= line.includes('"kind":"look-started"');
    if (moment === 'rest' && line.includes('"kind":"breaker"')) die();
    if (moment === 'overtime' && line.includes('the time is up')) die();
    if (moment === 'renovated' && line.includes('"kind":"job-finished"') && line.includes('"job":"renovate-')) die();
    if (moment === 'answered' && line.includes('"kind":"last-word"')) die();
    if (moment === 'merged' && line.includes('"kind":"merged"')) die();
    if (moment === 'last-gate' && line.includes('"why":"the last gate of the night"')) die();
    if (moment === 'yesterday' && line.includes('finishes a job of')) die();
    if (moment === 'look' && isLooking && line.includes('"kind":"break-in"')) die();
  };
  const { recordEvent } = Ledger.prototype;
  Ledger.prototype.recordEvent = function (event) {
    // GitHub has the pull request by then, and the ledger does not say so yet.
    if (moment === 'opened' && event.kind === 'night-pull-request') die();
    return recordEvent.call(this, event);
  };
  fs.renameSync = (from, to) => {
    if (moment === 'report' && String(to).endsWith('morning.md')) die();
    renameSync(from, to);
  };
  syncBuiltinESMExports();
  const [{ loadConfig }, { runCrew }] = await Promise.all([import('../../src/config.ts'), import('../../src/crew/shift.ts')]);
  process.exitCode = await runCrew(loadConfig(flags, environment), new AbortController().signal, options);
}

if (import.meta.main) await main(JSON.parse(process.argv[2] ?? '') as ShiftOrder);
