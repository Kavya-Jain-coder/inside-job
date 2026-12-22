import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join, relative } from 'node:path';
import { test } from 'node:test';
import { findProgram } from '../src/plug/programs.ts';
import { temporaryDirectory } from './helpers.ts';

test('a program is found by its full path, but never in a relative folder or one that everybody may write to', (t) => {
  const directory = temporaryDirectory(t);
  const folder = (name: string, mode: number, fileMode = 0o755): string => {
    const path = join(directory, name);
    mkdirSync(path);
    writeFileSync(join(path, 'tool'), '', { mode: fileMode });
    // Not in `mkdirSync`, because the umask would take the right to write away again.
    chmodSync(path, mode);
    return path;
  };
  const open = folder('open', 0o777);
  const plain = folder('plain', 0o755, 0o644);
  const safe = folder('safe', 0o755);
  const last = folder('last', 0o755);
  const near = relative(process.cwd(), last);
  const pathOf = (...folders: string[]): string => folders.join(delimiter);

  assert.equal(findProgram('tool', pathOf('', near, join(directory, 'none'), open, plain, safe, last)), join(safe, 'tool'));
  assert.throws(() => findProgram('tool', pathOf('', near, open, plain)), /No safe folder of PATH holds the program tool/);
});
