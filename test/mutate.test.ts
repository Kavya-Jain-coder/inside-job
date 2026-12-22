import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findAgain, findWaysIn, functionsIn } from '../src/burglar/mutate.ts';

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

const CLAMP = `function clamp(value, low, high) {
  if (value < low) return low;
  log(value);
  return value < high ? value : high;
}
`;

/** The second `<` in `clamp`, on its line 4. */
function secondBorder() {
  const wayIn = findWaysIn('lib/a.js', CLAMP, 'suite').findLast(({ original }) => original === '<');
  assert.equal(wayIn?.line, 4);
  return wayIn;
}

test('a bug is found again after its function moved and changed', () => {
  // The first `<` is now on line 5 and so nearer to the old line 4, but it is the wrong one.
  const moved = `// one\n// two\n// three\n${CLAMP}`;
  const found = findAgain(secondBorder(), moved, 'new suite');
  assert.equal(found?.line, 7);
  assert.deepEqual(found, findWaysIn('lib/a.js', moved, 'new suite').find(({ key }) => key === found.key));
  assert.equal(findAgain(secondBorder(), CLAMP.replace('  log(value);\n', ''), 'suite')?.line, 3);
});

test('a bug is looked for in the nearest function of its name', () => {
  const box = (name: string): string => `class ${name} {\n  isOpen() {\n    return true;\n  }\n}\n`;
  const [first, second] = findWaysIn('lib/a.js', box('Door') + box('Window'), 'suite');
  assert.ok(first && second);
  const newer = `// moved\n${box('Door')}${box('Window')}`;
  assert.equal(findAgain(first, newer, 'suite')?.line, 4);
  assert.equal(findAgain(second, newer, 'suite')?.line, 9);
});

test('nothing is lost when code above moves, not even identical operators on one line', () => {
  const text = [
    'const ready = a && b && c;',
    'function check(a, b, c) {',
    '  if (a && b && c && a > 0 && b > 0) return a - b - c;',
    '  const inner = () => a || b || c;',
    '  return inner() && a && b;',
    '}',
    'const twice = (x) => (x > 1 && x > 1) || x > 1;',
  ].join('\n');
  const above = '// one\n// two\n// three\n// four\n';
  const before = findWaysIn('lib/a.js', text, 'suite');
  assert.ok(before.length > 20);
  for (const wayIn of before) {
    const found = findAgain(wayIn, above + text, 'suite');
    assert.equal(found?.start, wayIn.start + above.length, `${wayIn.line}:${wayIn.column} ${wayIn.original}`);
  }
  assert.deepEqual(before.filter(({ line }) => line === 1).map(({ column }) => column), [17, 22]);
});

test('an operator keeps its identity when another one like it joins its line', () => {
  const found = findAgain(secondBorder(), CLAMP.replace('? value', '&& low < high ? value'), 'suite');
  assert.deepEqual([found?.line, found?.column], [4, 16]);
});

test('the functions of a file are listed with their lines, and nameless ones are not', () => {
  const text = 'function outer() {\n  const inner = () => 1;\n  list.map((x) => x);\n}\n';
  assert.deepEqual(functionsIn('lib/a.js', text), [
    { name: 'outer', startLine: 1, endLine: 4 },
    { name: 'inner', startLine: 2, endLine: 2 },
  ]);
});

test('a bug that is gone or has two equally good matches is not found again', () => {
  const wayIn = secondBorder();
  assert.equal(findAgain(wayIn, CLAMP.replaceAll('<', '<='), 'suite'), undefined);
  assert.equal(findAgain(wayIn, CLAMP.replace('clamp', 'limit'), 'suite'), undefined);
  assert.equal(findAgain(wayIn, CLAMP.replace('value < high', 'low < high && low < value'), 'suite'), undefined);
  const above = CLAMP.replace('log(value)', 'log(value < 1)').replace('return value < high ? value : high', '\n  f(value < high)');
  assert.equal(findAgain(wayIn, above, 'suite'), undefined);
});

test('a file that does not parse is refused by name', () => {
  assert.throws(() => findWaysIn('lib/a.js', 'if (', 'suite'), { name: 'SurveyError', message: /^lib\/a\.js cannot be parsed/ });
});
