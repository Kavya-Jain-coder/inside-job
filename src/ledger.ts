import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export type BootKind = 'clock-in' | 'restart';
export type Verdict = 'caught' | 'got-away' | 'timed-out';

export type Boot = {
  id: number;
  pid: number;
  startedAt: string;
  kind: BootKind;
};

export type BreakIn = {
  key: string;
  file: string;
  line: number;
  /** Null when the bug sits outside any function. */
  function: string | null;
  original: string;
  replacement: string;
  verdict: Verdict;
  durationMs: number;
  boot: number;
};

export type NewJob = {
  id: string;
  kind: string;
  title: string;
  payload: unknown;
};

export type JobProgress = {
  state: string;
  outcome: string | null;
  reason: string | null;
  pullRequest: string | null;
  mergeCommit: string | null;
};

export type Job = NewJob & JobProgress;

export type Checkpoint = {
  job: string;
  sequence: number;
  body: unknown;
};

export type Handoff = {
  job: string;
  fromRole: string;
  toRole: string;
  note: string;
};

export type NewEvent = {
  time: string;
  role: string;
  job: string | null;
  kind: string;
  message: string;
  data: unknown;
};

export type LedgerEvent = NewEvent & { id: number };

const SCHEMA_VERSION = 1;

const SCHEMA = `
  CREATE TABLE boots (
    id INTEGER PRIMARY KEY,
    pid INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('clock-in', 'restart'))
  ) STRICT;

  CREATE TABLE breakins (
    key TEXT NOT NULL PRIMARY KEY,
    file TEXT NOT NULL,
    line INTEGER NOT NULL,
    function TEXT,
    original TEXT NOT NULL,
    replacement TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('caught', 'got-away', 'timed-out')),
    duration_ms REAL NOT NULL,
    boot INTEGER NOT NULL REFERENCES boots (id)
  ) STRICT;

  CREATE TABLE jobs (
    id TEXT NOT NULL PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    payload TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued',
    outcome TEXT,
    reason TEXT,
    pull_request TEXT,
    merge_commit TEXT
  ) STRICT;

  CREATE TABLE checkpoints (
    job TEXT NOT NULL REFERENCES jobs (id),
    sequence INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (job, sequence)
  ) STRICT;

  CREATE TABLE handoffs (
    id INTEGER PRIMARY KEY,
    job TEXT NOT NULL REFERENCES jobs (id),
    from_role TEXT NOT NULL,
    to_role TEXT NOT NULL,
    note TEXT NOT NULL
  ) STRICT;

  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    time TEXT NOT NULL,
    role TEXT NOT NULL,
    job TEXT,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
`;

/** How long the ledger waits for somebody else's lock. */
const TIMEOUT_MS = 5000;
const TRY_AGAIN_MS = 10;

const BREAKIN_COLUMNS =
  'key, file, line, function, original, replacement, verdict, duration_ms AS durationMs, boot';
const JOB_COLUMNS =
  'id, kind, title, payload, state, outcome, reason, pull_request AS pullRequest, merge_commit AS mergeCommit';

/** The crew's record of the night, and the only code that touches SQLite. */
export class Ledger {
  readonly #db: DatabaseSync;

  /** With `readOnly`, the ledger must exist, and nothing in it or next to it changes. */
  constructor(
    path: string,
    { readOnly = false, timeoutMs = TIMEOUT_MS }: Readonly<{ readOnly?: boolean; timeoutMs?: number }> = {},
  ) {
    if (!readOnly) mkdirSync(dirname(path), { recursive: true });
    this.#db = readOnly ? openToRead(path, timeoutMs) : new DatabaseSync(path);
    try {
      if (readOnly) {
        this.#checkVersion(path);
        return;
      }
      switchToWal(this.#db, timeoutMs);
      this.#db.exec(`PRAGMA busy_timeout = ${timeoutMs}; PRAGMA synchronous = FULL;`);
      this.#createTables(path);
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  close(): void {
    this.#db.close();
  }

  recordBoot(kind: BootKind, pid: number = process.pid, startedAt: Date = new Date()): number {
    const { lastInsertRowid } = this.#db
      .prepare('INSERT INTO boots (pid, started_at, kind) VALUES (?, ?, ?)')
      .run(pid, startedAt.toISOString(), kind);
    return Number(lastInsertRowid);
  }

  boots(): Boot[] {
    return this.#rows<Boot>('SELECT id, pid, started_at AS startedAt, kind FROM boots ORDER BY id');
  }

  /** Throws when the key is already recorded: a break-in must never count twice. */
  recordBreakIn(breakIn: BreakIn): void {
    this.#db
      .prepare(
        `INSERT INTO breakins (key, file, line, function, original, replacement, verdict, duration_ms, boot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        breakIn.key,
        breakIn.file,
        breakIn.line,
        breakIn.function,
        breakIn.original,
        breakIn.replacement,
        breakIn.verdict,
        breakIn.durationMs,
        breakIn.boot,
      );
  }

  hasBreakIn(key: string): boolean {
    return this.#db.prepare('SELECT 1 FROM breakins WHERE key = ?').get(key) !== undefined;
  }

  breakIns(): BreakIn[] {
    return this.#rows<BreakIn>(`SELECT ${BREAKIN_COLUMNS} FROM breakins ORDER BY rowid`);
  }

  /** Returns false, and changes nothing, when the job is already there. */
  addJob(job: NewJob): boolean {
    const { changes } = this.#db
      .prepare('INSERT INTO jobs (id, kind, title, payload) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
      .run(job.id, job.kind, job.title, toJson(job.payload));
    return Number(changes) === 1;
  }

  /** Changes only the given fields. */
  updateJob(id: string, progress: Partial<JobProgress>): void {
    const current = this.job(id);
    if (current === undefined) throw new Error(`No job ${id} in the ledger.`);
    const next = { ...current, ...progress };
    this.#db
      .prepare('UPDATE jobs SET state = ?, outcome = ?, reason = ?, pull_request = ?, merge_commit = ? WHERE id = ?')
      .run(next.state, next.outcome, next.reason, next.pullRequest, next.mergeCommit, id);
  }

  job(id: string): Job | undefined {
    return this.#rows<Job & { payload: string }>(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`, id).map(withPayload)[0];
  }

  jobs(): Job[] {
    return this.#rows<Job & { payload: string }>(`SELECT ${JOB_COLUMNS} FROM jobs ORDER BY rowid`).map(withPayload);
  }

  /** Throws when the job already has a checkpoint with this sequence. */
  saveCheckpoint(checkpoint: Checkpoint): void {
    this.#db
      .prepare('INSERT INTO checkpoints (job, sequence, body) VALUES (?, ?, ?)')
      .run(checkpoint.job, checkpoint.sequence, toJson(checkpoint.body));
  }

  checkpoints(job: string): Checkpoint[] {
    return this.#rows<Checkpoint & { body: string }>(
      'SELECT job, sequence, body FROM checkpoints WHERE job = ? ORDER BY sequence',
      job,
    ).map((row) => ({ ...row, body: JSON.parse(row.body) as unknown }));
  }

  recordHandoff(handoff: Handoff): void {
    this.#db
      .prepare('INSERT INTO handoffs (job, from_role, to_role, note) VALUES (?, ?, ?, ?)')
      .run(handoff.job, handoff.fromRole, handoff.toRole, handoff.note);
  }

  handoffs(job: string): Handoff[] {
    return this.#rows<Handoff>(
      'SELECT job, from_role AS fromRole, to_role AS toRole, note FROM handoffs WHERE job = ? ORDER BY id',
      job,
    );
  }

  recordEvent(event: NewEvent): number {
    const { lastInsertRowid } = this.#db
      .prepare('INSERT INTO events (time, role, job, kind, message, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(event.time, event.role, event.job, event.kind, event.message, toJson(event.data));
    return Number(lastInsertRowid);
  }

  events(): LedgerEvent[] {
    return this.#rows<LedgerEvent & { data: string }>(
      'SELECT id, time, role, job, kind, message, data FROM events ORDER BY id',
    ).map((row) => ({ ...row, data: JSON.parse(row.data) as unknown }));
  }

  #rows<Row>(sql: string, ...values: string[]): Row[] {
    // SQLite rows have no prototype; the copy makes them ordinary objects.
    return this.#db.prepare(sql).all(...values).map((row) => ({ ...row }) as Row);
  }

  #createTables(path: string): void {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (this.#version() === 0) this.#db.exec(`${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION};`);
      else this.#checkVersion(path);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #version(): unknown {
    return this.#db.prepare('PRAGMA user_version').get()?.['user_version'];
  }

  #checkVersion(path: string): void {
    const version = this.#version();
    if (version === SCHEMA_VERSION) return;
    throw new Error(`${path} has ledger version ${String(version)}; this crew reads version ${SCHEMA_VERSION}.`);
  }
}

/**
 * SQLite's own timeout does not always cover this switch: it can be refused at once when somebody else has the
 * ledger. So it is tried again here, and each try has only the time that is left, or the two waits would add up.
 */
function switchToWal(db: DatabaseSync, timeoutMs: number): void {
  const deadline = performance.now() + timeoutMs;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const leftMs = deadline - performance.now();
    try {
      db.exec(`PRAGMA busy_timeout = ${Math.ceil(leftMs)}; PRAGMA journal_mode = WAL;`);
      return;
    } catch (error) {
      if (leftMs <= 0 || !(error instanceof Error && /database is locked/.test(error.message))) throw error;
    }
    Atomics.wait(pause, 0, 0, Math.min(leftMs, TRY_AGAIN_MS));
  }
}

/**
 * Even a reader leaves files next to a ledger in WAL mode, unless it says that nobody will change it. A crew that
 * was killed leaves such a file with its last lines in it, and then the ledger has to be opened the usual way.
 */
function openToRead(path: string, timeoutMs: number): DatabaseSync {
  if (existsSync(`${path}-wal`)) return new DatabaseSync(path, { readOnly: true, timeout: timeoutMs });
  const address = pathToFileURL(path);
  address.searchParams.set('immutable', '1');
  return new DatabaseSync(address, { readOnly: true });
}

function withPayload(row: Job & { payload: string }): Job {
  return { ...row, payload: JSON.parse(row.payload) as unknown };
}

function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}
