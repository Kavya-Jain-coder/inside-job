import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

/** A git worktree where one job is done. */
export type Workbench = Readonly<{
  jobId: string;
  path: string;
  branch: string;
  /** The commit the branch started from. */
  base: string;
  /** Kept here because a worker could rewrite the `.git` file inside the workbench. */
  gitDir: string;
  /** Where `node_modules` links to, when the target has dependencies. */
  modules: string | undefined;
}>;

export type Change = Readonly<{
  kind: 'added' | 'modified' | 'deleted' | 'renamed';
  /** Relative to the checkout, with forward slashes. */
  path: string;
  /** The old path of a renamed file. */
  from?: string;
  type: 'file' | 'symlink' | 'repository';
}>;

/** A branch of the target's remote, and the latest commit on it. */
export type RemoteBranch = Readonly<{ name: string; commit: string }>;

/** What is kept about a workbench outside it. `gitDir` is there only while the workbench is ready for use. */
type WorkbenchRecord = Readonly<{ base: string; gitDir?: string }>;

const run = promisify(execFile);

/** Longer than any git command that outlived the crew that started it needs to finish. */
const LOCK_GRACE_MS = 5_000;
const COMMAND_LIMITS = { timeout: 10 * 60_000, maxBuffer: 256 * 1024 * 1024 };
const MODULES = 'node_modules';
const INSTALLED = '.inside-job-installed';

/** Hooks and monitors are programs the target could choose, and they would see the crew's environment. */
const NO_TARGET_PROGRAMS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** Set when the crew itself is started from a git hook; they would point git at the wrong repository. */
const REPOSITORY_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'];

/** The crew's own clone of the target, and the workbenches that branch off it. */
export class House {
  readonly path: string;
  readonly #workbenches: string;
  readonly #records: string;
  /** The branch that everything starts from. Undefined for the default one. */
  #nightBranch: string | undefined;

  constructor(nightDir: string) {
    this.path = resolve(nightDir, 'house');
    this.#workbenches = resolve(nightDir, 'workbenches');
    this.#records = resolve(nightDir, 'workbench-records');
  }

  /**
   * Removes the lock files that a git command left behind when it was cut off, and returns their paths. It looks only
   * in the clone's own `.git`, which also holds the index of every workbench. A git command can outlive a killed
   * crew for a moment, so only a lock that stays the same for a while counts as left behind.
   */
  async removeStaleLocks(graceMs: number = LOCK_GRACE_MS): Promise<string[]> {
    const root = join(this.path, '.git');
    if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
    const found = lockFilesBelow(root).map((file) => ({ file, identity: identityOf(file) }));
    if (found.length === 0) return [];
    await sleep(graceMs);
    const stale = found.filter(({ file, identity }) => identity !== undefined && identityOf(file) === identity);
    for (const { file } of stale) rmSync(file, { force: true });
    return stale.map(({ file }) => relative(this.path, file));
  }

  /** From now on every workbench starts from this branch of the remote. */
  workOn(nightBranch: string): void {
    this.#nightBranch = nightBranch;
  }

  /** Clones the target, or updates the clone, and checks out the latest commit of the branch that the crew works on. */
  async prepare(target: string): Promise<RemoteBranch> {
    const origin = await originOf(target);
    if (existsSync(this.path)) await this.#refuseAnotherTarget(origin);
    else await this.#clone(target, origin);
    ignoreModules(this.path);
    const latest = await this.latest();
    await git(['checkout', '--quiet', '--force', '-B', latest.name, latest.commit], this.path);
    await installDependencies(this.path);
    return latest;
  }

  /** Returns an existing workbench as it is, with its commits and uncommitted changes. */
  async openWorkbench(jobId: string): Promise<Workbench> {
    checkJobId(jobId);
    const path = this.#pathOf(jobId);
    const record = this.#readRecord(jobId);
    if (record?.gitDir !== undefined && existsSync(path)) return this.#workbench(jobId, record.base, record.gitDir);

    const branch = branchOf(jobId);
    const reopened = record !== undefined && (await hasBranch(this.path, branch));
    const base = reopened ? record.base : (await this.latest()).commit;
    // Without a complete record nobody has worked here yet, so anything on disk is a half-made worktree.
    if (reopened) this.#writeRecord(jobId, { base });
    rmSync(path, { recursive: true, force: true });
    // Given twice, --force also replaces a worktree whose creation was interrupted. The branch comes
    // second, because until then git may still count it as in use by the interrupted worktree.
    await git(['worktree', 'add', '--quiet', '--force', '--force', '--detach', path, base], this.path);
    await git(['checkout', '--quiet', ...(reopened ? [branch] : ['-B', branch])], path);

    const gitDir = readGitDir(path);
    if (gitDir === undefined) throw new Error(`git made no worktree at ${path}.`);
    const workbench = this.#workbench(jobId, base, gitDir);
    if (workbench.modules !== undefined) symlinkSync(workbench.modules, join(path, MODULES), 'dir');
    this.#writeRecord(jobId, { base, gitDir });
    return workbench;
  }

  /** Removes the worktree and what was not committed in it. The branch stays. */
  async closeWorkbench(jobId: string): Promise<void> {
    checkJobId(jobId);
    const record = this.#readRecord(jobId);
    if (record !== undefined) this.#writeRecord(jobId, { base: record.base });
    rmSync(this.#pathOf(jobId), { recursive: true, force: true });
    if (existsSync(this.path)) await git(['worktree', 'prune'], this.path);
  }

  /** Fetches the branch that the crew works on. */
  async latest(): Promise<RemoteBranch> {
    return this.#fetch(this.#nightBranch ?? (await this.#defaultBranch()));
  }

  /** Fetches the default branch. True when its commit `later` is `commit`, or was built on top of it. */
  async holds(later: string, commit: string): Promise<boolean> {
    const { commit: latest } = await this.#fetch(await this.#defaultBranch());
    if (later === commit) return true;
    const since = await git(['rev-list', '--ancestry-path', `${commit}..${latest}`], this.path);
    return since.split('\n').includes(later);
  }

  /** The text of a file at a commit that the clone has. Empty when the file is not there. */
  async textAt(commit: string, file: string): Promise<string> {
    const listed = await git(['ls-tree', '--name-only', '-z', commit, '--', file], this.path);
    return listed === '' ? '' : git(['cat-file', 'blob', `${commit}:${file}`], this.path);
  }

  /** The same for a commit of the default branch that may be newer than the clone. */
  async textOnDefault(commit: string, file: string): Promise<string> {
    await this.#fetch(await this.#defaultBranch());
    return this.textAt(commit, file);
  }

  #pathOf(jobId: string): string {
    return join(this.#workbenches, jobId);
  }

  #workbench(jobId: string, base: string, gitDir: string): Workbench {
    const modules = join(this.path, MODULES);
    return Object.freeze({
      jobId,
      path: this.#pathOf(jobId),
      branch: branchOf(jobId),
      base,
      gitDir,
      modules: existsSync(modules) ? modules : undefined,
    });
  }

  async #refuseAnotherTarget(origin: string): Promise<void> {
    const current = (await git(['remote', 'get-url', 'origin'], this.path)).trim();
    if (current !== origin) {
      throw new Error(`${this.path} is a clone of another target. Remove it or use another night directory.`);
    }
  }

  async #clone(target: string, origin: string): Promise<void> {
    // Renamed into place at the end, so an interrupted clone is never taken for a finished one.
    const partial = `${this.path}.partial`;
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(dirname(partial), { recursive: true });
    await git(['clone', '--quiet', '--no-checkout', '--', resolve(target), partial], dirname(partial));
    await git(['remote', 'set-url', 'origin', origin], partial);
    renameSync(partial, this.path);
  }

  /** The one that the remote calls its default, whatever its name. */
  async #defaultBranch(): Promise<string> {
    const answer = await git(['ls-remote', '--symref', 'origin', 'HEAD'], this.path);
    // The end matters: a remote that is itself a clone also lists its own `refs/remotes/origin/HEAD`.
    const name = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(answer)?.[1];
    if (name === undefined) {
      throw new Error('The remote of the target names no default branch. It may be empty, or have no branch checked out.');
    }
    return name;
  }

  async #fetch(name: string): Promise<RemoteBranch> {
    const ref = `refs/remotes/origin/${name}`;
    await git(['fetch', '--quiet', 'origin', `+refs/heads/${name}:${ref}`], this.path);
    const commit = (await git(['rev-parse', '--verify', `${ref}^{commit}`], this.path)).trim();
    return Object.freeze({ name, commit });
  }

  #readRecord(jobId: string): WorkbenchRecord | undefined {
    const file = join(this.#records, `${jobId}.json`);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as WorkbenchRecord) : undefined;
  }

  #writeRecord(jobId: string, record: WorkbenchRecord): void {
    mkdirSync(this.#records, { recursive: true });
    const file = join(this.#records, `${jobId}.json`);
    writeFileSync(`${file}.partial`, JSON.stringify(record));
    renameSync(`${file}.partial`, file);
  }
}

/** Git allows no branch or tag whose name ends in `.lock`, so each of these is a lock. Symlinks are not followed. */
function lockFilesBelow(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return lockFilesBelow(path);
    return entry.isFile() && entry.name.endsWith('.lock') ? [path] : [];
  });
}

/** Tells a lock from a newer one at the same path. Undefined when the file is gone. */
function identityOf(file: string): string | undefined {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  return entry === undefined ? undefined : `${entry.ino} ${entry.mtimeMs} ${entry.size}`;
}

/** Every path that differs from the branch point, committed or not. Files that git ignores are left out. */
export async function changes(workbench: Workbench): Promise<Change[]> {
  const nested = nestedRepositories(workbench.path);
  const scratch = mkdtempSync(join(tmpdir(), 'inside-job-index-'));
  try {
    // An index of our own: flags in the worker's index could hide a change.
    const index = { GIT_INDEX_FILE: join(scratch, 'index') };
    const others = nested.map((directory) => `:(top,exclude,literal)${directory}`);
    await gitIn(workbench, ['read-tree', workbench.base], index);
    await gitIn(workbench, ['add', '--all', '--', '.', ...others], index);
    const listing = await gitIn(
      workbench,
      ['diff-index', '--cached', '--raw', '-z', '--find-renames', workbench.base],
      index,
    );
    return [...unlistedChanges(workbench, nested), ...parseListing(listing)];
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Returns the paths that were not allowed to change. A pattern is a file's exact path, or a directory
 * written as `test/` or `test/**`. No pattern can allow a symlink, git's own files, a lockfile or a config file.
 * With `newFilesOnly`, a file that was there at the branch point may not be changed, deleted or renamed either,
 * except that the files in `grown` may be changed: those for which `onlyAddsLines` holds.
 */
export function enforce(
  found: readonly Change[],
  allowed: readonly string[],
  { newFilesOnly = false, grown = [] }: Readonly<{ newFilesOnly?: boolean; grown?: readonly string[] }> = {},
): string[] {
  const refused = found.flatMap((change) => {
    const paths = change.from === undefined ? [change.path] : [change.from, change.path];
    const isNewOrGrown = change.kind === 'added' || (change.kind === 'modified' && grown.includes(change.path));
    const rightKind = change.type === 'file' && (isNewOrGrown || !newFilesOnly);
    return rightKind ? paths.filter((path) => !mayChange(path, allowed)) : paths;
  });
  return [...new Set(refused)];
}

/** The first line of every alarm file, which tells the crew's own files from those of somebody else. */
export const ALARM_COMMENT = '// Alarms by Inside Job. Each test here fails when one planted bug comes back.';

/**
 * The path of the test file with this name, in the folder and with the ending that most of the target's own tests
 * have: `alarm.parse.scan` can become `test/alarm.parse.scan.js` or `src/alarm.parse.scan.test.ts`. A file that is
 * there already is used when the crew started it, and otherwise the next free name is. It looks at the branch point
 * only, so asking again after the file was written gives the same path.
 */
export async function alarmFile(workbench: Workbench, name: string): Promise<string> {
  const files = await filesAtBase(workbench);
  const tests = testsAmong(files);
  const folder = mostCommon(tests.map((file) => posix.dirname(file)));
  if (folder === undefined) throw new Error('The target has no test files, so there is no place for a new one.');
  const ending = mostCommon(tests.filter((file) => posix.dirname(file) === folder).map(testEnding)) ?? '';

  if (!/^[a-z\d][\w.-]*$/i.test(name)) throw new Error(`${JSON.stringify(name)} cannot be the name of a test file.`);

  // The file system may ignore case, so a name in other letters can be the same file.
  const atBase = new Map(files.map((file) => [file.toLowerCase(), file]));
  for (let number = 1; ; number += 1) {
    const path = posix.join(folder, `${name}${number === 1 ? '' : `-${number}`}${ending}`);
    // The alarms of a function called `config` must not look like a config file, which nobody may change.
    if (!mayChange(path, [path])) continue;
    const there = atBase.get(path.toLowerCase());
    if (there === undefined) return path;
    if (linesOf(await textAtBase(workbench, there))[0] === ALARM_COMMENT) return there;
  }
}

/**
 * The crew's alarm file that a failed test run names, or undefined when it names none. Some runners list every file
 * they run, so only a place inside the file counts, such as `test/alarm.parse.scan.js:12`.
 */
export async function alarmThatFailed(workbench: Workbench, output: string): Promise<string | undefined> {
  const isNamed = (file: string): boolean => output.split(`${file}:`).slice(1).some((rest) => /^\d/.test(rest));
  const files = await filesAtBase(workbench);
  for (const file of files.filter((path) => posix.basename(path).startsWith('alarm.') && isNamed(path))) {
    if (linesOf(await textAtBase(workbench, file))[0] === ALARM_COMMENT) return file;
  }
  return undefined;
}

/** Makes sure that the alarm file is there and begins with the crew's comment. Doing it twice changes nothing. */
export function startAlarmFile(workbench: Workbench, file: string): void {
  const path = join(workbench.path, file);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry === undefined) writeFileSync(path, `${ALARM_COMMENT}\n`, { flag: 'wx' });
  // Writing through a link could change any file. `enforce` refuses what is no plain file.
  if (entry?.isFile() !== true) return;
  const lines = readFileSync(path, 'utf8').split('\n');
  if (lines[0]?.trimEnd() === ALARM_COMMENT) return;
  const others = lines.filter((line) => line.trimEnd() !== ALARM_COMMENT);
  writeFileSync(path, [ALARM_COMMENT, ...others].join('\n'));
}

/** True when the file still has every line of the branch point, in the same order, and still begins with the first one. */
export async function onlyAddsLines(workbench: Workbench, file: string): Promise<boolean> {
  const path = join(workbench.path, file);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  const before = linesOf(await textAtBase(workbench, file));
  const now = linesOf(readFileSync(path, 'utf8'));
  let kept = 0;
  for (const line of now) if (line === before[kept]) kept += 1;
  return kept === before.length && now[0] === before[0];
}

/** Without the empty one after the last line break. Git may check a file out with other line breaks than it keeps. */
function linesOf(text: string): string[] {
  return text.replace(/\r?\n$/, '').split(/\r?\n/);
}

/** The versions of Node that the target supports, such as `>=12`. Undefined when its package.json does not say. */
export async function supportedNode(workbench: Workbench): Promise<string | undefined> {
  if (!(await filesAtBase(workbench)).includes('package.json')) return undefined;
  const manifest = await textAtBase(workbench, 'package.json');
  const node = (JSON.parse(manifest) as { engines?: { node?: unknown } }).engines?.node;
  return typeof node === 'string' && node.trim() !== '' ? node.trim() : undefined;
}

/** Commits everything in the workbench. Returns the new commit, or undefined when there was nothing to commit. */
export async function commit(workbench: Workbench, message: string): Promise<string | undefined> {
  const head = (await gitIn(workbench, ['rev-parse', '--symbolic-full-name', 'HEAD'])).trim();
  if (head !== `refs/heads/${workbench.branch}`) {
    throw new Error(`The workbench of ${workbench.jobId} is no longer on the branch ${workbench.branch}.`);
  }
  // Drops any flags the worker set in the index, then takes the files as they are.
  await gitIn(workbench, ['read-tree', 'HEAD']);
  await gitIn(workbench, ['add', '--all']);
  const staged = await gitIn(workbench, ['diff-index', '--cached', '--name-only', '-z', 'HEAD']);
  if (staged === '') return undefined;
  await gitIn(workbench, ['commit', '--quiet', `--message=${message}`]);
  return (await gitIn(workbench, ['rev-parse', 'HEAD'])).trim();
}

async function filesAtBase(workbench: Workbench): Promise<string[]> {
  const listing = await gitIn(workbench, ['ls-tree', '-r', '--name-only', '-z', workbench.base]);
  return listing.split('\0').filter((file) => file !== '');
}

function textAtBase(workbench: Workbench, file: string): Promise<string> {
  return gitIn(workbench, ['cat-file', 'blob', `${workbench.base}:${file}`]);
}

const MARKED_TEST = /[._-](?:test|spec)\.[cm]?[jt]sx?$/i;
const SCRIPT = /\.[cm]?[jt]sx?$/i;
const TEST_FOLDERS: ReadonlySet<string> = new Set(['test', 'tests', 'spec', 'specs', '__tests__']);
const NOT_TESTS: ReadonlySet<string> = new Set([
  'node_modules',
  'dist',
  'build',
  'bench',
  'benchmark',
  'examples',
  'fixtures',
  '__fixtures__',
]);

/** Files named like `parse.test.js`; without any, the scripts right inside a test folder; without those, all below one. */
function testsAmong(files: readonly string[]): string[] {
  const scripts = files.filter((file) => {
    const folders = file.split('/').slice(0, -1);
    const elsewhere = folders.some((folder) => folder.startsWith('.') || NOT_TESTS.has(folder));
    return SCRIPT.test(file) && !/\.d\.[cm]?ts$/.test(file) && !elsewhere;
  });
  const marked = scripts.filter((file) => MARKED_TEST.test(file));
  if (marked.length > 0) return marked;
  const direct = scripts.filter((file) => TEST_FOLDERS.has(posix.basename(posix.dirname(file))));
  if (direct.length > 0) return direct;
  return scripts.filter((file) => file.split('/').slice(0, -1).some((folder) => TEST_FOLDERS.has(folder)));
}

/** `.test.js` of `parse.test.js`, and `.js` of `parse.js`. */
function testEnding(file: string): string {
  return (MARKED_TEST.exec(file) ?? SCRIPT.exec(file))?.[0] ?? '';
}

/** The first one wins a tie, so the answer is the same every time. */
function mostCommon(values: readonly string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const highest = Math.max(...counts.values());
  return [...counts.keys()].find((value) => counts.get(value) === highest);
}

function branchOf(jobId: string): string {
  return `inside-job/${jobId}`;
}

/** The id becomes a directory, a branch and part of a Tirion session id, so it has to be valid as all three. */
function checkJobId(jobId: string): void {
  const valid = /^(?!sess_)[a-z\d](?:[\w-]|\.(?!\.|$)){0,99}$/i.test(jobId) && !jobId.toLowerCase().endsWith('.lock');
  if (!valid) throw new Error(`${JSON.stringify(jobId)} cannot be used as a job id.`);
}

/** Git's own files, embedded repositories and `node_modules` never show up in a git listing. */
function unlistedChanges(workbench: Workbench, nested: readonly string[]): Change[] {
  const found: Change[] = nested.map((directory) => ({
    kind: 'added',
    path: `${directory}/.git`,
    type: 'repository',
  }));
  if (readGitDir(workbench.path) !== workbench.gitDir) found.push({ kind: 'modified', path: '.git', type: 'file' });
  if (linkTarget(join(workbench.path, MODULES)) !== workbench.modules) {
    found.push({ kind: 'modified', path: MODULES, type: 'file' });
  }
  return found;
}

/** Walks by hand, because a recursive `readdir` follows symlinks out of the checkout. */
function nestedRepositories(root: string): string[] {
  const found: string[] = [];
  const waiting = [root];
  for (let directory = waiting.pop(); directory !== undefined; directory = waiting.pop()) {
    const entries = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.name !== MODULES);
    if (directory !== root && entries.some((entry) => entry.name.toLowerCase() === '.git')) {
      found.push(relative(root, directory));
      continue;
    }
    const inside = entries.filter((entry) => entry.isDirectory());
    waiting.push(...inside.map((entry) => join(directory, entry.name)));
  }
  return found;
}

function readGitDir(workbenchPath: string): string | undefined {
  const file = join(workbenchPath, '.git');
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
  const directory = /^gitdir: (.+)$/m.exec(readFileSync(file, 'utf8'))?.[1];
  return directory === undefined ? undefined : resolve(workbenchPath, directory);
}

function linkTarget(path: string): string | undefined {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry === undefined) return undefined;
  return entry.isSymbolicLink() ? readlinkSync(path) : path;
}

const KINDS: Readonly<Record<string, Change['kind']>> = { A: 'added', D: 'deleted', R: 'renamed' };
const TYPES: Readonly<Record<string, Change['type']>> = { '120000': 'symlink', '160000': 'repository' };

/** Reads `git diff-index --raw -z`: a header, then one path, or two for a rename. */
function parseListing(listing: string): Change[] {
  const fields = listing.split('\0');
  const found: Change[] = [];
  for (let header = fields.shift(); header; header = fields.shift()) {
    const [oldMode = '', newMode = '', , , status = ''] = header.slice(1).split(' ');
    const kind = KINDS[status.charAt(0)] ?? 'modified';
    const first = fields.shift() ?? '';
    const type = TYPES[newMode] ?? TYPES[oldMode] ?? 'file';
    if (kind === 'renamed') found.push({ kind, path: fields.shift() ?? '', from: first, type });
    else found.push({ kind, path: first, type });
  }
  return found;
}

const PROTECTED_NAMES: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'bun.lock',
  'bun.lockb',
  'bunfig.toml',
  'deno.json',
  'deno.jsonc',
  'deno.lock',
  'biome.json',
  'sonar-project.properties',
]);

/** Such as `tsconfig.build.json`, `jest.config.js` and `vitest.workspace.ts`. */
const CONFIG_NAME = /^[jt]sconfig(?:\..+)?\.json$|\.(?:config|workspace)\.[a-z]+$/;

function mayChange(path: string, allowed: readonly string[]): boolean {
  const segments = path.split('/');
  const inside = !isAbsolute(path) && !segments.includes('') && !segments.includes('..');
  return inside && !isProtected(segments) && allowed.some((pattern) => matches(path, pattern));
}

/** Names that start with a dot are git's own files, or config such as `.npmrc` and `.mocharc.json`. */
function isProtected(segments: readonly string[]): boolean {
  // The file system may ignore case, so `Package.json` can be the same file.
  const name = (segments.at(-1) ?? '').toLowerCase();
  return segments.some((segment) => segment.startsWith('.')) || PROTECTED_NAMES.has(name) || CONFIG_NAME.test(name);
}

function matches(path: string, pattern: string): boolean {
  const directory = pattern.replace(/\/\*\*$/, '/');
  return directory.endsWith('/') ? directory !== '/' && path.startsWith(directory) : path === pattern;
}

/** The target's own remote when it has one, because that is where pull requests are merged. */
async function originOf(target: string): Promise<string> {
  const checkout = resolve(target);
  const remotes = (await git(['remote'], checkout)).split('\n');
  if (!remotes.includes('origin')) return checkout;
  const url = (await git(['remote', 'get-url', 'origin'], checkout)).trim();
  return url.startsWith('.') ? resolve(checkout, url) : url;
}

async function hasBranch(repository: string, branch: string): Promise<boolean> {
  return (await git(['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`], repository)) !== '';
}

/** The link in a workbench is not a directory, so the target's own `node_modules/` rule does not cover it. */
function ignoreModules(repository: string): void {
  const file = join(repository, '.git', 'info', 'exclude');
  const rule = `/${MODULES}`;
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (current.split('\n').includes(rule)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `\n${rule}\n`);
}

/** Skipped when the same dependencies are already there, so a restart does not need the network for them. */
async function installDependencies(directory: string): Promise<void> {
  const manifests = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json']
    .map((name) => join(directory, name))
    .filter((file) => existsSync(file));
  if (!manifests.includes(join(directory, 'package.json'))) return;

  const hash = createHash('sha256').update(process.version);
  for (const file of manifests) hash.update(`\0${basename(file)}\0`).update(readFileSync(file));
  const wanted = hash.digest('hex');
  const marker = join(directory, MODULES, INSTALLED);
  if (existsSync(marker) && readFileSync(marker, 'utf8') === wanted) return;

  const command = manifests.length > 1 ? ['ci'] : ['install', '--no-package-lock'];
  await execute('npm', [...command, '--no-audit', '--no-fund'], directory, installEnvironment());
  if (existsSync(join(directory, MODULES))) writeFileSync(marker, wanted);
}

/** Install scripts are the target's code, so they get none of the crew's secrets. */
function installEnvironment(): NodeJS.ProcessEnv {
  const names = ['PATH', 'HOME', 'TMPDIR', 'LANG'];
  const passed = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  return { ...passed, npm_config_update_notifier: 'false' };
}

function gitIn(workbench: Workbench, args: readonly string[], extra: NodeJS.ProcessEnv = {}): Promise<string> {
  return git(args, workbench.path, { GIT_DIR: workbench.gitDir, GIT_WORK_TREE: workbench.path, ...extra });
}

function git(args: readonly string[], directory: string, extra: NodeJS.ProcessEnv = {}): Promise<string> {
  const inherited = Object.entries(process.env).filter(([name]) => !REPOSITORY_VARIABLES.includes(name));
  const environment = { ...Object.fromEntries(inherited), GIT_TERMINAL_PROMPT: '0', ...extra };
  return execute('git', [...NO_TARGET_PROGRAMS, ...args], directory, environment);
}

async function execute(
  program: string,
  args: readonly string[],
  directory: string,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  try {
    return (await run(program, args, { cwd: directory, env: environment, ...COMMAND_LIMITS })).stdout;
  } catch (error) {
    // Not kept as the cause: it repeats the command line, and a remote's address can hold a password.
    const step = args.find((arg) => /^[a-z][a-z-]*$/.test(arg)) ?? '';
    throw new Error(`${program} ${step} failed in ${directory}: ${withoutPasswords(explain(error))}`);
  }
}

function explain(error: unknown): string {
  const { stderr, message } = error as { stderr?: string; message?: string };
  return (stderr?.trim() || message || String(error)).slice(-2000);
}

function withoutPasswords(text: string): string {
  return text.replace(/\/\/[^/\s@]+@/g, '//');
}
