import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findWaysIn } from '../src/burglar/mutate.ts';

/** Each bug as the whole text after planting it. */
function plantedIn(text: string, file = 'lib/a.js'): string[] {
  return findWaysIn(file, text, 'suite').map((wayIn) => {
    assert.equal(text.slice(wayIn.start, wayIn.end), wayIn.original);
    return text.slice(0, wayIn.start) + wayIn.replacement + text.slice(wayIn.end);
  });
}

const PLANTED: ReadonlyArray<readonly [what: string, text: string, planted: readonly string[]]> = [
  ['strict equality', 'a === b; a !== b', ['a !== b; a !== b', 'a === b; a === b']],
  ['less than', 'a < b; a <= b', ['a <= b; a <= b', 'a < b; a < b']],
  ['greater than', 'a > b; a >= b', ['a >= b; a >= b', 'a > b; a > b']],
  ['logic', 'a && b; a || b', ['a || b; a || b', 'a && b; a && b']],
  ['boolean literals', 'f(true, false)', ['f(false, false)', 'f(true, true)']],
  ['numbers', '[0, 0x10, 1.5]', ['[1, 0x10, 1.5]', '[0, 17, 1.5]', '[0, 0x10, 2.5]']],
  ['a number with a method', '1..toFixed()', ['(2).toFixed()']],
  ['a negated condition', 'if (a) b()', ['if (!(a)) b()']],
  ['a condition that is a comparison, once', 'if (a === b) c()', ['if (a !== b) c()']],
  ['subtraction', 'a - b', ['a + b']],
  ['signs that would join up', 'a.length+-b; a-+b', ['a.length- -b; a-+b', 'a.length+-b; a+ +b']],
  ['addition of a length', 'a.length + b', ['a.length - b']],
  ['an operator after comments and brackets', '(a) /* === ) */ // <\n === b', ['(a) /* === ) */ // <\n !== b']],
  ['no string concatenation', '"a" + b; a + `b`; a + b.length + "c"; String(a) + b.length; a + (b ? "c" : d)', []],
  ['no addition of unknown types', 'a + b', []],
  ['no imports or loose equality', 'import a from "a"; a == b', []],
];

for (const [what, text, planted] of PLANTED) {
  test(`ways in: ${what}`, () => assert.deepEqual(plantedIn(text), planted));
}

test('types, enums and declarations are skipped, and the code between them is not', () => {
  const text = [
    'enum Size { Small = 1, Large = 2 }',
    'type Flag = true | 1;',
    'declare const limit: 3;',
    'function f<T extends 4>(a: T | false, b = 5 as 6): a is 7 { return (a as 8) === b!; }',
    'namespace N { export const x: 9 = y satisfies 9; export const z = true; }',
  ].join('\n');
  const found = findWaysIn('src/a.ts', text, 'suite').map(({ line, original }) => [line, original]);
  assert.deepEqual(found, [[4, '5'], [4, '==='], [5, 'true']]);
  assert.deepEqual(findWaysIn('src/a.d.ts', 'export const a: 1;', 'suite'), []);
});

test('each way in names the function around it', () => {
  const text = `const top = 1;
function outer(list) {
  return list.map((item) => item - top);
}
exports.arrow = (a) =>
  !a || false;
class Box { open() { return true; } }
(function () { return 2; })();
`;
  const functions = findWaysIn('lib/a.js', text, 'suite').map((wayIn) => [wayIn.line, wayIn.function]);
  assert.deepEqual(functions, [
    [1, null],
    [3, { name: 'outer', startLine: 2, endLine: 4 }],
    [6, { name: 'arrow', startLine: 5, endLine: 6 }],
    [6, { name: 'arrow', startLine: 5, endLine: 6 }],
    [7, { name: 'open', startLine: 7, endLine: 7 }],
    [8, { name: '(anonymous)', startLine: 8, endLine: 8 }],
  ]);
});

test('keys are stable, unique, and follow the path, the text and the suite', () => {
  const text = 'if (a > 1 && b) c(true)';
  const keys = (file: string, source: string, suite: string): string[] =>
    findWaysIn(file, source, suite).map((wayIn) => wayIn.key);
  const first = keys('a.js', text, 'suite');
  assert.equal(new Set(first).size, 5);
  assert.deepEqual(keys('a.js', text, 'suite'), first);
  for (const other of [keys('b.js', text, 'suite'), keys('a.js', `${text};`, 'suite'), keys('a.js', text, 'changed')]) {
    assert.equal(other.length, first.length);
    assert.ok(!other.some((key) => first.includes(key)));
  }
});

test('a file that does not parse is refused by name', () => {
  assert.throws(() => findWaysIn('lib/a.js', 'if (', 'suite'), { name: 'SurveyError', message: /^lib\/a\.js cannot be parsed/ });
});
