import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineNow } from '../../src/crew/issues.ts';

const FILE = 'lib/a.js';
const BEFORE = `function one(a) {
  if (a) return 1;
  return 2;
}
function two(a) {
  if (a) return 1;
  return 2;
}
`;

test('a line is found again by its function and its text, not by its number', () => {
  const now = BEFORE.replace('function one(a) {', '// New.\nfunction one(number) {\n  if (number > 9) return 0;');
  assert.equal(lineNow(FILE, 6, BEFORE, BEFORE), 6);
  assert.equal(lineNow(FILE, 2, BEFORE, now), 4);
  assert.equal(lineNow(FILE, 6, BEFORE, now), 8, 'the same text in the other function is another line');
  assert.equal(lineNow(FILE, 1, BEFORE, now), 2, 'the first line stands for the function, also when it was rewritten');
});

test('a line that was rewritten is gone', () => {
  const now = BEFORE.replace('  if (a) return 1;\n', '  if (a) { return 1; }\n');
  assert.equal(lineNow(FILE, 2, BEFORE, now), undefined);
  assert.equal(lineNow(FILE, 3, BEFORE, now), 3);
});

test('of equal lines in one function the same one is found, or else the nearest', () => {
  const text = (middle: string): string => `function f() {\n  go();\n${middle}  go();\n}\n`;
  assert.equal(lineNow(FILE, 3, text(''), text('  stop();\n')), 4);
  assert.equal(lineNow(FILE, 3, text(''), text('  go();\n')), 3);
});

test('code outside any function, and a file that does not parse, go by the text alone', () => {
  assert.equal(lineNow(FILE, 1, 'let a = 1;\n', '\n\nlet a = 1;\n'), 3);
  assert.equal(lineNow(FILE, 1, 'let a = 1;\n', 'let b = 1;\n'), undefined);
  assert.equal(lineNow(FILE, 2, '(((\nlet a = 1;\n', '\n(((\nlet a = 1;\n'), 3);
});
