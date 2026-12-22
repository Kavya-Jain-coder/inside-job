import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ledger } from '../ledger.ts';
import { findProgram } from '../programs.ts';
import { killTree } from './processes.ts';
import { STAND_IN_GH, emptyGitHub, gitSettings, standInSonar, startSonar } from './stand-ins.ts';
import { STAND_IN_TIRION } from './tirion.ts';
import { deedsInLedger } from './twice.ts';
import type { Deed, Deeds } from './twice.ts';

const EXAMPLE = fileURLToPath(new URL('../../examples/tiny-house', import.meta.url));
const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));
const REPO = 'stand-in/tiny-house';
const PROJECT = 'stand-in_tiny-house';
const HOURS = { standIn: '0.5', live: '2' };
/** The crew must not see the real settings of whoever runs this, nor a login for the real GitHub. */
const WITHHELD = /^(?:INSIDE_JOB_|SONAR_|GH_|GITHUB_|GIT_|NODE_TEST_CONTEXT$)/;
const OUTPUT_TAIL = 4000;

type Pull = Readonly<{ number: number; branch: string }>;

/** One start of the command `night`. */
export type Night = Readonly<{ child: ChildProcess; pid: number; lastWords(): string }>;

/** A temporary directory with the target, the stand-ins and everything the crew writes. */
export class Site {
  readonly #directory = realpathSync(mkdtempSync(join(tmpdir(), 'inside-job-plug-')));
  readonly #live: boolean;
  readonly #nights: Night[] = [];
  #sonar: Awaited<ReturnType<typeof startSonar>> | undefined;
  #ledger: Ledger | undefined;
  #gitProgram: string | undefined;

  constructor(live: boolean) {
    this.#live = live;
  }

  async open(): Promise<void> {
    if (this.#live) checkTirion();
    for (const folder of ['bin', 'tmp']) mkdirSync(this.#path(folder));
    writeFileSync(this.#path('bin/package.json'), '{"type":"commonjs"}');
    this.#writeProgram('gh', STAND_IN_GH);
    this.#writeProgram('sonar', standInSonar(PROJECT, 'lib/house.js'));
    if (!this.#live) this.#writeProgram('tirion', STAND_IN_TIRION);
    writeFileSync(this.#path('script.json'), '{}');
    writeFileSync(this.#path('github.json'), emptyGitHub(REPO));
    writeFileSync(this.#path('gitconfig'), gitSettings(REPO, this.#path('remote.git')));

    cpSync(EXAMPLE, this.#path('target'), { recursive: true });
    this.#git('target', 'init', '--quiet', '--initial-branch=main');
    this.#git('target', 'add', '--all');
    this.#git('target', 'commit', '--quiet', '--message=Start');
    this.#git('target', 'clone', '--quiet', '--bare', this.#path('target'), this.#path('remote.git'));
    this.#git('target', 'remote', 'add', 'origin', this.#path('remote.git'));
    this.#sonar = await startSonar(this.#path('bin'));
  }

  /** Runs the command for a night. It is the same one every time. */
  startNight(): Night {
    const flags = {
      target: this.#path('target'),
      'night-dir': this.#path('night'),
      repo: REPO,
      'test-command': 'node --test',
      'gate-wait-minutes': '5',
      hours: this.#live ? HOURS.live : HOURS.standIn,
    };
    const args = [CLI, 'night', ...Object.entries(flags).flatMap(([name, value]) => [`--${name}`, value])];
    const child = spawn(process.execPath, args, {
      cwd: this.#directory,
      env: { ...this.#environment(), SONAR_HOST_URL: this.#sonar?.url, SONAR_PROJECT: PROJECT },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Ctrl-C goes to a whole process group, and the night has to wait for this program to end it.
      detached: true,
    });
    if (child.pid === undefined) throw new Error('The night could not be started.');
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => (output = (output + text).slice(-OUTPUT_TAIL)));
    }
    const night = { child, pid: child.pid, lastWords: () => output.trim().split('\n').at(-1) ?? '' };
    this.#nights.push(night);
    return night;
  }

  /** The ledger of the one night. Undefined until there is one. */
  ledger(): Ledger | undefined {
    if (this.#ledger !== undefined) return this.#ledger;
    const file = this.ledgerFile();
    if (file !== undefined && existsSync(file)) this.#ledger = new Ledger(file);
    return this.#ledger;
  }

  ledgerFile(): string | undefined {
    const runs = existsSync(this.#path('runs')) ? readdirSync(this.#path('runs')) : [];
    if (runs.length > 1) throw new Error('The command started another night instead of continuing the first one.');
    return runs[0] === undefined ? undefined : join(this.#path('runs'), runs[0], 'ledger.db');
  }

  hasPullRequest(job: string): boolean {
    return this.#pulls().some(({ branch }) => branch === branchOf(job));
  }

  /** Everything that is finished, by the ledger, by git and by GitHub's own records. */
  deeds(ledger: Ledger): Deeds {
    const merges = this.#log('remote.git', '--first-parent', 'main').filter(({ what }) => what.startsWith('Merge '));
    return {
      ...deedsInLedger(ledger),
      commits: ledger.jobs().flatMap(({ id }) => this.#commitsOf(branchOf(id))),
      'pull requests': this.#pulls().map(({ number, branch }) => ({ what: branch, id: String(number) })),
      merges,
    };
  }

  /** Ends every process and removes the directory. */
  async close(): Promise<void> {
    try {
      for (const { child, pid } of this.#nights) {
        if (child.exitCode === null && child.signalCode === null) await killTree(pid);
      }
    } finally {
      this.#ledger?.close();
      this.#sonar?.stop();
      rmSync(this.#directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }

  /** The commits of one job. Its branch starts at a commit of the main line. */
  #commitsOf(branch: string): Deed[] {
    if (this.#git('night/house', 'for-each-ref', `refs/heads/${branch}`) === '') return [];
    const mainLine = new Set(this.#log('night/house', '--first-parent', 'refs/remotes/origin/main').map(({ id }) => id));
    const own = this.#log('night/house', '--first-parent', `refs/heads/${branch}`).filter(({ id }) => !mainLine.has(id));
    return own.map(({ what, id }) => ({ what: `${branch} ${what}`, id }));
  }

  /** Each commit's title and hash. */
  #log(repository: string, ...what: string[]): Deed[] {
    const lines = this.#git(repository, 'log', '--format=%H %s', ...what).split('\n');
    return lines.map((line) => ({ id: line.slice(0, line.indexOf(' ')), what: line.slice(line.indexOf(' ') + 1) }));
  }

  #pulls(): readonly Pull[] {
    return (JSON.parse(readFileSync(this.#path('github.json'), 'utf8')) as { pulls: Pull[] }).pulls;
  }

  #path(name: string): string {
    return join(this.#directory, name);
  }

  #writeProgram(name: string, text: string): void {
    writeFileSync(join(this.#path('bin'), name), text, { mode: 0o755 });
  }

  /** What a killed crew leaves in its temporary directory goes away with ours. */
  #environment(): NodeJS.ProcessEnv {
    const kept = Object.entries(process.env).filter(([name]) => !WITHHELD.test(name));
    const path = [this.#path('bin'), dirname(process.execPath), process.env['PATH']].join(delimiter);
    return { ...Object.fromEntries(kept), PATH: path, TMPDIR: this.#path('tmp'), GIT_CONFIG_GLOBAL: this.#path('gitconfig') };
  }

  #git(folder: string, ...args: string[]): string {
    const env = this.#environment();
    this.#gitProgram ??= findProgram('git', env['PATH']);
    const options = { encoding: 'utf8', stdio: 'pipe', env } as const;
    return execFileSync(this.#gitProgram, ['-C', this.#path(folder), ...args], options).trim();
  }
}

/** The name that the crew's house gives to the branch of a job. */
function branchOf(job: string): string {
  return `inside-job/${job}`;
}

function checkTirion(): void {
  try {
    execFileSync(findProgram('tirion'), ['--version'], { stdio: 'ignore' });
  } catch (error) {
    throw new Error('--live needs a tirion that runs and is signed in.', { cause: error });
  }
}
