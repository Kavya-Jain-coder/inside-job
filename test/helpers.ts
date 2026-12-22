import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

/** A new directory that is removed when the test ends. */
export function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'inside-job-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** How long a hostile text is. A pattern that looks at each part of it again and again needs many seconds. */
export const HOSTILE_LENGTH = 100_000;

/** Returns what `work` returns, and fails when it took a second or longer. */
export function withinASecond<T>(work: () => T): T {
  const start = performance.now();
  const result = work();
  const tookMs = performance.now() - start;
  assert.ok(tookMs < 1000, `It took ${Math.round(tookMs)} ms.`);
  return result;
}
