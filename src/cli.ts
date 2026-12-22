import { readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
  LEFT_OUT,
  SurveyError,
  closeScratchCopies,
  defaultCopyCount,
  hashTestSuite,
  openScratchCopies,
  survey,
} from './burglar/breakin.ts';
import { findWaysIn } from './burglar/mutate.ts';
import { ConfigError, loadConfig } from './config.ts';
import type { Config } from './config.ts';
import { runCrew } from './crew/shift.ts';
import { watchNight } from './crew/watchman.ts';
import { Ledger } from './ledger.ts';
import type { BreakIn } from './ledger.ts';
import { openLog } from './log.ts';

type Command = Readonly<{
  summary: string;
  /** Stops cleanly when the signal fires. Returns the exit code. */
  run(config: Config, signal: AbortSignal, args: readonly string[]): Promise<number>;
}>;

/** To add a command, add an entry. */
const COMMANDS: Readonly<Record<string, Command>> = {
  survey: { summary: 'plant small bugs in --files and count the ones the tests miss', run: runSurvey },
  night: {
    summary: 'start the crew for a night, and start it again when it dies',
    run: (config, signal, args) => watchNight({ config, signal, args }),
  },
  crew: { summary: 'work one shift in --run-dir; this is the program that night starts', run: (config, signal) => runCrew(config, signal) },
};

async function runSurvey(config: Config, signal: AbortSignal): Promise<number> {
  const { target, testCommand, nightDir } = config;
  if (target === undefined) throw new ConfigError('survey needs INSIDE_JOB_TARGET (--target).');
  if (config.files.length === 0) throw new ConfigError('survey needs INSIDE_JOB_FILES (--files).');
  const suiteHash = hashTestSuite(target, testCommand);
  const files = new Set(config.files.map((file) => posix.normalize(file)));
  const waysIn = [...files].flatMap((file) => findWaysIn(file, readSource(target, file), suiteHash));

  const ledger = new Ledger(join(nightDir, 'ledger.db'));
  try {
    const known = waysIn.filter((wayIn) => ledger.hasBreakIn(wayIn.key)).length;
    console.log(`${waysIn.length} bugs to plant, ${known} of them already in the ledger.`);
    const boot = ledger.recordBoot(known > 0 && known < waysIn.length ? 'restart' : 'clock-in');
    const copies = openScratchCopies(target, defaultCopyCount(), nightDir);
    try {
      const log = openLog(ledger, nightDir);
      const { planted, caught, missed, breakIns } = await survey(waysIn, { copies, testCommand, ledger, boot, log, signal });
      for (const hole of breakIns.filter((entry) => entry.verdict === 'got-away')) console.log(describeHole(hole));
      console.log(`planted ${planted}, caught ${caught}, missed ${missed}`);
    } finally {
      closeScratchCopies(nightDir);
    }
  } finally {
    ledger.close();
  }
  return 0;
}

function readSource(target: string, file: string): string {
  const path = join(target, file);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new ConfigError(`INSIDE_JOB_FILES (--files) names ${file}, which is not a file in ${target}.`);
  }
  return readFileSync(path, 'utf8');
}

function describeHole(hole: BreakIn): string {
  const [before, after] = [hole.original, hole.replacement].map((code) => code.replaceAll(/\s+/g, ' '));
  const place = hole.function === null ? '' : ` in ${hole.function}`;
  const change = hole.replacement === LEFT_OUT ? 'was left out' : `became ${after}`;
  return `missed ${hole.file}:${hole.line}${place}: ${before} ${change}`;
}

function usage(): string {
  const lines = Object.entries(COMMANDS).map(([name, { summary }]) => `  ${name.padEnd(10)} ${summary}`);
  return ['Usage: node src/cli.ts <command> [flags]', '', ...lines].join('\n');
}

async function main([name = '', ...args]: readonly string[]): Promise<number> {
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) {
    console.error(usage());
    return 2;
  }
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    // Not `once`: with Ctrl-C under `npm run`, both the terminal and npm send the signal, and a second one would kill.
    process.on(signal, () => stop.abort(new SurveyError(`Stopped by ${signal}. Run the same command to carry on.`)));
  }
  try {
    return await command.run(loadConfig(args, process.env), stop.signal, args);
  } catch (error) {
    if (!(error instanceof ConfigError || error instanceof SurveyError)) throw error;
    console.error(error.message);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
