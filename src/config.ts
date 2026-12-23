import { realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

export type SonarConfig = Readonly<{
  hostUrl: string;
  project: string | undefined;
  /** Not enumerable, so printing or serialising the config never shows it. */
  token: string | undefined;
}>;

/** Who does the work in Tirion. Anything undefined is left to Tirion's own settings. */
export type CoderConfig = Readonly<{
  /** A provider profile saved in Tirion. */
  profile: string | undefined;
  model: string | undefined;
  effort: string | undefined;
}>;

/** Who merges into the default branch. */
export type Merge = 'crew' | 'human';

export type Config = Readonly<{
  /** The checkout to break into. */
  target: string | undefined;
  /** Files to survey, relative to the target. Empty means the crew chooses. */
  files: readonly string[];
  /** The target's test command as an argument array. */
  testCommand: readonly string[];
  /** The target's full check, linter included, run once for each job. The survey uses the faster `testCommand`. */
  checkCommand: readonly string[];
  /** Where scratch copies, the ledger and other working files live. */
  nightDir: string;
  /** Holds the ledger, log and report of one night. */
  runDir: string | undefined;
  /** Length of the shift. When `until` is also set, the earlier one wins. */
  hours: number | undefined;
  /** Local clock time to stop at, as HH:MM. */
  until: string | undefined;
  /** Local clock time at which the watchman kills the crew once as a drill, as HH:MM. */
  drillAt: string | undefined;
  model: string;
  coder: CoderConfig;
  /** A stronger model for the second opinion on harmless bugs. Undefined asks the usual one again. */
  secondModel: string | undefined;
  /** The most holes that one job gets. */
  holesPerJob: number;
  /** What the coding sessions of a night may cost at list prices, in US dollars. Undefined means no limit. */
  maxCostUsd: number | undefined;
  /** The only GitHub repository the crew may touch, as owner/name. */
  repo: string | undefined;
  gateWaitMinutes: number;
  /** Undefined lets the crew merge, unless the default branch wants an approval. */
  merge: Merge | undefined;
  /** Works as if no other night had been there. */
  fresh: boolean;
  sonar: SonarConfig;
}>;

export type Environment = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

type Setting = Readonly<{
  variable: string;
  /** Secrets have no flag, because flags show up in process lists. */
  flag?: string;
  accepts: string;
}>;

const COMMAND = 'a program and its arguments separated by spaces, without quotes or shell operators';
const CLOCK_TIME = 'a 24-hour local time as HH:MM, such as 06:30';

const SETTINGS = {
  target: {
    variable: 'INSIDE_JOB_TARGET',
    flag: 'target',
    accepts: 'the path of an existing directory inside your home directory, the current directory or the temporary directory',
  },
  files: {
    variable: 'INSIDE_JOB_FILES',
    flag: 'files',
    accepts: 'comma-separated paths inside the target, such as lib/parse.js,lib/scan.js',
  },
  testCommand: {
    variable: 'INSIDE_JOB_TEST_COMMAND',
    flag: 'test-command',
    accepts: COMMAND,
  },
  checkCommand: {
    variable: 'INSIDE_JOB_CHECK_COMMAND',
    flag: 'check-command',
    accepts: COMMAND,
  },
  nightDir: {
    variable: 'INSIDE_JOB_NIGHT_DIR',
    flag: 'night-dir',
    accepts: 'a directory path',
  },
  runDir: {
    variable: 'INSIDE_JOB_RUN_DIR',
    flag: 'run-dir',
    accepts: 'a directory path',
  },
  hours: {
    variable: 'INSIDE_JOB_HOURS',
    flag: 'hours',
    accepts: 'a number above 0 and up to 24, such as 8 or 0.5',
  },
  until: {
    variable: 'INSIDE_JOB_UNTIL',
    flag: 'until',
    accepts: CLOCK_TIME,
  },
  drillAt: {
    variable: 'INSIDE_JOB_DRILL_AT',
    flag: 'drill-at',
    accepts: CLOCK_TIME,
  },
  model: {
    variable: 'INSIDE_JOB_MODEL',
    flag: 'model',
    accepts: 'tirion/ask or a vendor:model string',
  },
  coderProfile: {
    variable: 'INSIDE_JOB_CODER_PROFILE',
    flag: 'coder-profile',
    accepts: 'the name of a provider profile in Tirion, such as claude-plan',
  },
  coderModel: {
    variable: 'INSIDE_JOB_CODER_MODEL',
    flag: 'coder-model',
    accepts: 'the id of a model, without spaces and not starting with a hyphen',
  },
  coderEffort: {
    variable: 'INSIDE_JOB_CODER_EFFORT',
    flag: 'coder-effort',
    accepts: 'a reasoning effort as one word, such as low, medium, high or max',
  },
  secondModel: {
    variable: 'INSIDE_JOB_SECOND_MODEL',
    flag: 'second-model',
    accepts: 'the id of a model, without spaces and not starting with a hyphen',
  },
  holesPerJob: {
    variable: 'INSIDE_JOB_HOLES_PER_JOB',
    flag: 'holes-per-job',
    accepts: 'a whole number from 1 to 10',
  },
  maxCost: {
    variable: 'INSIDE_JOB_MAX_COST',
    flag: 'max-cost',
    accepts: 'an amount in US dollars from 0.01 to 999999.99, without a currency sign, such as 20 or 7.50',
  },
  repo: {
    variable: 'INSIDE_JOB_REPO',
    flag: 'repo',
    accepts: 'a GitHub repository as owner/name',
  },
  gateWaitMinutes: {
    variable: 'INSIDE_JOB_GATE_WAIT_MINUTES',
    flag: 'gate-wait-minutes',
    accepts: 'a number above 0 and up to 120',
  },
  merge: {
    variable: 'INSIDE_JOB_MERGE',
    flag: 'merge',
    accepts: 'crew or human',
  },
  sonarHostUrl: {
    variable: 'SONAR_HOST_URL',
    accepts: 'an https URL without a user name or password (http only for localhost)',
  },
  sonarProject: {
    variable: 'SONAR_PROJECT',
    accepts: 'a SonarQube project key: letters, digits, and - _ . : with at least one non-digit',
  },
  sonarToken: {
    variable: 'SONAR_TOKEN',
    accepts: 'a token without spaces or line breaks',
  },
} as const satisfies Record<string, Setting>;

/** Every environment variable the project reads, for checking `.env.example`. */
export const CONFIG_VARIABLES: readonly string[] = Object.values(SETTINGS).map((setting) => setting.variable);

/** A flag without a value. It has no variable, because one that stays set would make the crew forget every night. */
const FRESH = 'fresh';

const MERGES: readonly Merge[] = ['crew', 'human'];
const DEFAULT_HOURS = 8;
const DEFAULT_HOLES_PER_JOB = 4;

/**
 * Reads the flags after the command name, then the environment. A flag wins
 * over its variable, and an empty variable counts as unset.
 */
export function loadConfig(args: readonly string[], env: Environment): Config {
  const { fresh, flags } = readFlags(args);

  function read<T>(setting: Setting, parse: (text: string) => T | undefined): T | undefined {
    const flag = setting.flag === undefined ? undefined : flags[setting.flag];
    const text = (flag ?? env[setting.variable] ?? '').trim();
    if (text === '' && flag === undefined) return undefined;
    const value = text === '' ? undefined : parse(text);
    if (value === undefined) throw invalid(setting);
    return value;
  }

  // It becomes an argument of its own, so a leading hyphen would be read as a flag.
  const modelId = matching(/^[^\s-]\S*$/);
  const clockTime = matching(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
  const until = read(SETTINGS.until, clockTime);
  const hours = read(SETTINGS.hours, numberUpTo(24));
  const testCommand = Object.freeze(read(SETTINGS.testCommand, commandWords) ?? ['npm', 'test']);

  return Object.freeze({
    target: read(SETTINGS.target, targetDirectory),
    files: Object.freeze(read(SETTINGS.files, relativePaths) ?? []),
    testCommand,
    checkCommand: Object.freeze(read(SETTINGS.checkCommand, commandWords) ?? testCommand),
    nightDir: read(SETTINGS.nightDir, (text) => resolve(text)) ?? resolve('.night'),
    runDir: read(SETTINGS.runDir, (text) => resolve(text)),
    hours: hours ?? (until === undefined ? DEFAULT_HOURS : undefined),
    until,
    drillAt: read(SETTINGS.drillAt, clockTime),
    model: read(SETTINGS.model, matching(/^(?:tirion\/ask|[\w.-]+:\S+)$/)) ?? 'tirion/ask',
    coder: Object.freeze({
      profile: read(SETTINGS.coderProfile, matching(/^[A-Za-z\d][\w.-]*$/)),
      model: read(SETTINGS.coderModel, modelId),
      effort: read(SETTINGS.coderEffort, matching(/^[A-Za-z\d][\w.-]*$/)),
    }),
    secondModel: read(SETTINGS.secondModel, modelId),
    holesPerJob: Number(read(SETTINGS.holesPerJob, matching(/^(?:[1-9]|10)$/)) ?? DEFAULT_HOLES_PER_JOB),
    maxCostUsd: read(SETTINGS.maxCost, dollarAmount),
    repo: read(SETTINGS.repo, matching(/^[A-Za-z\d][A-Za-z\d-]*\/(?!\.{1,2}$)[\w.-]+$/)),
    gateWaitMinutes: read(SETTINGS.gateWaitMinutes, numberUpTo(120)) ?? 15,
    merge: read(SETTINGS.merge, (text) => MERGES.find((merge) => merge === text)),
    fresh,
    sonar: sonarConfig(
      read(SETTINGS.sonarHostUrl, serviceUrl) ?? 'https://sonarcloud.io',
      read(SETTINGS.sonarProject, matching(/^(?=.*[^\d])[\w.:-]+$/)),
      read(SETTINGS.sonarToken, matching(/^\S+$/)),
    ),
  });
}

function invalid(setting: Setting): ConfigError {
  // The rejected value is left out on purpose: it may be a secret.
  const flag = setting.flag === undefined ? '' : ` (--${setting.flag})`;
  return new ConfigError(`${setting.variable}${flag} is not valid. It accepts ${setting.accepts}.`);
}

function readFlags(args: readonly string[]): Readonly<{ fresh: boolean; flags: Readonly<Record<string, string | undefined>> }> {
  const settings: readonly Setting[] = Object.values(SETTINGS);
  const names = settings.flatMap((setting) => setting.flag ?? []);
  const options = Object.fromEntries(names.map((name) => [name, { type: 'string' as const }]));
  try {
    const { values } = parseArgs({ args: [...args], options: { ...options, [FRESH]: { type: 'boolean' } }, strict: true });
    const { [FRESH]: fresh, ...flags } = values;
    return { fresh: fresh === true, flags: flags as Record<string, string | undefined> };
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    const accepted = [...names, FRESH].map((name) => `--${name}`).join(', ');
    throw new ConfigError(`${problem}\nFlags: ${accepted}.`, { cause: error });
  }
}

function sonarConfig(hostUrl: string, project: string | undefined, token: string | undefined): SonarConfig {
  const sonar = { hostUrl, project, token };
  Object.defineProperty(sonar, 'token', { enumerable: false });
  return Object.freeze(sonar);
}

function matching(pattern: RegExp): (text: string) => string | undefined {
  return (text) => (pattern.test(text) ? text : undefined);
}

function numberUpTo(limit: number): (text: string) => number | undefined {
  return (text) => {
    if (!/^\d+(?:\.\d+)?$/.test(text)) return undefined;
    const value = Number(text);
    return value > 0 && value <= limit ? value : undefined;
  };
}

function dollarAmount(text: string): number | undefined {
  const value = /^\d{1,6}(?:\.\d{1,2})?$/.test(text) ? Number(text) : 0;
  return value > 0 ? value : undefined;
}

/**
 * The crew writes, commits and deletes files in its target, so system folders are refused. The path comes back with
 * its links resolved, so that the folder that was checked is the one that is used.
 */
function targetDirectory(text: string): string | undefined {
  const path = withoutLinks(resolve(text));
  if (path === undefined) return undefined;
  for (const folder of allowedFolders()) {
    if (path === folder && statSync(folder).isDirectory()) return folder;
    if (path.startsWith(`${folder}${sep}`) && statSync(path).isDirectory()) return path;
  }
  return undefined;
}

/** The root of the file system is left out, because everything is inside it. launchd starts programs there. */
function allowedFolders(): string[] {
  const folders = [homedir(), process.cwd(), tmpdir()].flatMap((folder) => withoutLinks(folder) ?? []);
  return folders.filter((folder) => folder !== dirname(folder));
}

/** Undefined when nothing can be reached there. */
function withoutLinks(path: string): string | undefined {
  try {
    // The native one also gives the true upper and lower case, which a Mac does not insist on.
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function relativePaths(text: string): string[] | undefined {
  const paths = text.split(',').map((path) => path.trim());
  const allInside = paths.every((path) => path !== '' && !isAbsolute(path) && !path.split(/[\\/]/).includes('..'));
  return allInside ? paths : undefined;
}

function commandWords(text: string): string[] | undefined {
  return /["'`$|&;<>\\\r\n]/.test(text) ? undefined : text.split(/\s+/);
}

function serviceUrl(text: string): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const safeProtocol = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  const plain = url.username === '' && url.password === '' && url.search === '' && url.hash === '';
  return safeProtocol && plain ? url.href.replace(/\/$/, '') : undefined;
}
