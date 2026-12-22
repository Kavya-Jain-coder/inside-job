import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WayIn } from '../src/burglar/breakin.ts';

export const UTILS = 'lib/utils.js';

/** `isDigit` is tested on both sides of each border; `clamp` only in the middle. */
export const UTILS_SOURCE = `'use strict';

exports.isDigit = function isDigit(code) {
  return code >= 48 && code <= 57;
};

exports.clamp = function clamp(value, low, high) {
  if (value < low) return low;
  if (value > high) return high;
  return value;
};
`;

const UTILS_TEST = `'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
fs.appendFileSync(JOURNAL, fs.readFileSync(path.join(__dirname, '../lib/utils.js'), 'base64') + '\\n');
const { isDigit, clamp } = require('../lib/utils.js');
assert.deepStrictEqual([47, 48, 57, 58].map(isDigit), [false, true, true, false]);
assert.strictEqual(clamp(5, 0, 10), 5);
`;

export const TEST_COMMAND = [process.execPath, 'test/utils.js'];

export type TinyTarget = Readonly<{
  directory: string;
  /** The source of `lib/utils.js` in every test run so far, the baseline included. */
  runs(): string[];
}>;

/** Writes a target with one well-tested and one poorly tested function into `parent`. */
export function tinyTarget(parent: string): TinyTarget {
  const directory = join(parent, 'target');
  const journal = join(parent, 'journal');
  for (const folder of ['lib', 'test', 'node_modules/dependency']) {
    mkdirSync(join(directory, folder), { recursive: true });
  }
  writeFileSync(join(directory, UTILS), UTILS_SOURCE);
  writeFileSync(join(directory, 'test/utils.js'), UTILS_TEST.replace('JOURNAL', JSON.stringify(journal)));
  writeFileSync(join(directory, 'package.json'), '{ "name": "tiny-target", "private": true }\n');
  writeFileSync(join(directory, 'node_modules/dependency/index.js'), 'module.exports = 1;\n');
  return {
    directory,
    runs() {
      if (!existsSync(journal)) return [];
      const lines = readFileSync(journal, 'utf8').trimEnd().split('\n');
      return lines.map((line) => Buffer.from(line, 'base64').toString('utf8'));
    },
  };
}

/** A bug in `lib/utils.js`, written by hand so that these tests need no parser. */
export function bug(name: string, original: string, replacement: string): WayIn {
  const start = UTILS_SOURCE.indexOf(original);
  return {
    key: createHash('sha256').update(`${start} ${replacement}`).digest('hex'),
    file: UTILS,
    kind: 'comparison',
    start,
    end: start + original.length,
    original,
    replacement,
    line: UTILS_SOURCE.slice(0, start).split('\n').length,
    column: start - UTILS_SOURCE.lastIndexOf('\n', start),
    function: { name, startLine: 1, endLine: 1 },
  };
}

export function planted(wayIn: WayIn): string {
  return UTILS_SOURCE.slice(0, wayIn.start) + wayIn.replacement + UTILS_SOURCE.slice(wayIn.end);
}
