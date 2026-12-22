import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WayInKind } from '../src/burglar/breakin.ts';
import { findAgain, findWaysIn, functionsIn } from '../src/burglar/mutate.ts';

/** Each bug as the whole text after planting it, of all kinds or of the given ones. No two may be the same, and each must parse. */
function plantedIn(text: string, kinds?: readonly WayInKind[]): string[] {
  const all = findWaysIn('lib/a.js', text, 'suite').map((wayIn) => {
    assert.equal(text.slice(wayIn.start, wayIn.end), wayIn.original);
    const planted = text.slice(0, wayIn.start) + wayIn.replacement + text.slice(wayIn.end);
    assert.doesNotThrow(() => functionsIn('lib/a.js', planted), planted);
    return { kind: wayIn.kind, planted };
  });
  assert.equal(new Set(all.map(({ planted }) => planted)).size, all.length, 'the same bug twice');
  return all.filter(({ kind }) => kinds === undefined || kinds.includes(kind)).map(({ planted }) => planted);
}

type Row = readonly [what: string, text: string, planted: readonly string[], kinds?: readonly WayInKind[]];

const PLANTED: readonly Row[] = [
  ['strict equality', 'a === b; a !== b', ['a !== b; a !== b', 'a === b; a === b']],
  ['less than', 'a < b; a <= b', ['a <= b; a <= b', 'a < b; a < b']],
  ['greater than', 'a > b; a >= b', ['a >= b; a >= b', 'a > b; a > b']],
  ['logic', 'a && b; a || b', ['a || b; a || b', 'a && b; a && b']],
  ['boolean literals', '[true, false]', ['[false, false]', '[true, true]']],
  ['numbers', '[0, 0x10, 1.5]', ['[1, 0x10, 1.5]', '[0, 17, 1.5]', '[0, 0x10, 2.5]']],
  ['a number with a method', '[1..toFixed()]', ['[(2).toFixed()]']],
  ['a negated condition', 'if (a) {}', ['if (!(a)) {}']],
  ['a condition that is a comparison, once', 'if (a === b) {}; if (!(a !== b)) {}', ['if (a !== b) {}; if (!(a !== b)) {}', 'if (a === b) {}; if (!(a === b)) {}']],
  ['subtraction', 'a - b', ['a + b']],
  ['signs that would join up', 'a.length+-b; a-+b', ['a.length- -b; a-+b', 'a.length+-b; a+ +b']],
  ['addition of a length', 'a.length + b', ['a.length - b']],
  ['an operator after comments and brackets', '(a) /* === ) */ // <\n === b', ['(a) /* === ) */ // <\n !== b']],
  ['no string concatenation', '"a" + b; a + `b`; a + b.length + "c"; String(a) + b.length; a + (b ? "c" : "c")', []],
  ['no addition of unknown types', 'a + b', []],
  ['no imports or loose equality', 'import a from "a"; a == b', []],
  ['a skipped call, assignment and step', 'a(); b = c; d++', ['; b = c; d++', 'a(); ; d++', 'a(); b = c; ;', 'a(); b = c; d--']],
  ['a skipped call that is awaited or optional', 'await a(); b?.c()', ['; b?.c()', 'await a(); ;']],
  ['a skipped statement without a semicolon', 'if (a == b) c()\nelse d()', ['if (a == b) ;\nelse d()', 'if (a == b) c()\nelse ;'], ['skipped-line']],
  ['a skipped break and continue', 'for (;;) { if (a) continue; break }', ['for (;;) { if (a) ; break }', 'for (;;) { if (a) continue; ; }'], ['skipped-line']],
  ['a skipped return', 'function f() { if (a) return; return b; }', ['function f() { if (a) ; return b; }', 'function f() { if (a) return; ; }'], ['skipped-line']],
  ['no return that ends its function anyway', 'function f() { if (a) { return; } else return; }; () => { b; return; }', [], ['skipped-line']],
  ['no directive, declaration or other expression', '"use strict"; const a = b; a; a.b', []],
  ['no super()', 'class A extends B { constructor() { super(); } }', []],
  ['no exports', 'module.exports = a; exports.b = a; module.exports.c = a; d = exports = a; exported = a', ['module.exports = a; exports.b = a; module.exports.c = a; d = exports = a; ;']],
  ['swapped branches', 'x = a ? b : c', ['x = a ? c : b'], ['swapped-branches']],
  ['swapped branches with brackets and comments', 'x = (a) /* ? */ ? (b, d) // : )\n : /* c */ (c)', ['x = (a) /* ? */ ? (c) // : )\n : /* c */ (b, d)'], ['swapped-branches']],
  ['swapped branches inside each other', 'x = a ? b : c ? d : e', ['x = a ? c ? d : e : b', 'x = a ? b : c ? e : d'], ['swapped-branches']],
  ['no swap that is the same as another bug', '[a === b ? c : d, !a ? c : d, !(a !== b) ? c : d, true ? c : d, a ? b : (b)]', ['[a === b ? c : d, !a ? c : d, !(a !== b) ? c : d, true ? c : d, a ? (b) : b]'], ['swapped-branches']],
  ['a lost not', '[!a, ! (b == c), !d.e]', ['[a, ! (b == c), !d.e]', '[!a, (b == c), !d.e]', '[!a, ! (b == c), d.e]']],
  ['a lost not in part of a condition', 'if (!a && b) {}', ['if (a && b) {}'], ['lost-not']],
  ['a lost not that would join up', '() => { return!a }; +!+b', ['() => { return a }; +!+b', '() => { return!a }; + +b'], ['lost-not']],
  ['a double not, once', '[!!a]', ['[!a]']],
  ['a whole condition with a not, once', 'if (!a) {}; if (!!b) {}', ['if (!(!a)) {}; if (!!b) {}', 'if (!a) {}; if (!(!!b)) {}']],
  ['no lost not that is the same as another bug', '[!(a === b), !true]', ['[!(a !== b), !true]', '[!(a === b), !false]']],
  ['a wrong step', '[a++, --b]', ['[a--, --b]', '[a++, ++b]']],
  ['a wrong step that would join up', '[a-++b, a+--b, (a)++-b]', ['[a- --b, a+--b, (a)++-b]', '[a-++b, a+ ++b, (a)++-b]', '[a-++b, a+--b, (a)---b]'], ['wrong-step']],
  ['an addition that forgets the old value', '[a += b, (a.b) /* += */ += c, d -= e]', ['[a = b, (a.b) /* += */ += c, d -= e]', '[a += b, (a.b) /* += */ = c, d -= e]']],
];

for (const [what, text, planted, kinds] of PLANTED) {
  test(`ways in: ${what}`, () => assert.deepEqual(plantedIn(text, kinds), planted));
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
  assert.deepEqual(found, [[4, '5'], [4, 'return (a as 8) === b!;'], [4, '==='], [5, 'true']]);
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
  const waysIn = findWaysIn('lib/a.js', text, 'suite');
  assert.deepEqual(waysIn.filter(({ kind }) => kind === 'skipped-line').map((wayIn) => [wayIn.line, wayIn.function?.name]), [
    [3, 'outer'],
    [7, 'open'],
    // The call of the nameless function, which stands outside it, and its `return`.
    [8, undefined],
    [8, '(anonymous)'],
  ]);
  const functions = waysIn.filter(({ kind }) => kind !== 'skipped-line').map((wayIn) => [wayIn.line, wayIn.function]);
  assert.deepEqual(functions, [
    [1, null],
    [3, { name: 'outer', startLine: 2, endLine: 4 }],
    [6, { name: 'arrow', startLine: 5, endLine: 6 }],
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
  assert.equal(new Set(first).size, 6);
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
  const [first, second] = findWaysIn('lib/a.js', box('Door') + box('Window'), 'suite').filter(({ kind }) => kind === 'boolean');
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

const EVERY_NEW_KIND = [
  'go();',
  'function step(list) {',
  '  for (let i = 0; i < list.length; i++) {',
  '    if (!list[i] && i) continue;',
  '    total += list[i];',
  '    if (!list[i] || i) continue;',
  '    total += list[i]; total += list[i];',
  '  }',
  '  return ready ? total : 0;',
  '}',
  'go();',
  '(() => { left--; return left ? 1 : 2; })();',
  '(() => { left--; return left ? 1 : 2; })();',
  'go();',
].join('\n');

test('every new kind is found again after code above moved, also among bugs that look the same', () => {
  const waysIn = findWaysIn('lib/a.js', EVERY_NEW_KIND, 'suite');
  const kinds: readonly WayInKind[] = ['skipped-line', 'swapped-branches', 'lost-not', 'wrong-step'];
  for (const kind of kinds) assert.ok(waysIn.some((wayIn) => wayIn.kind === kind), kind);
  // Three lines more put the second `go()` nearer to the old place of the third.
  for (const lines of [1, 3, 10, 200]) {
    const above = '// moved\n'.repeat(lines);
    for (const wayIn of waysIn) {
      const found = findAgain(wayIn, above + EVERY_NEW_KIND, 'suite');
      assert.equal(found?.start, wayIn.start + above.length, `${wayIn.line}:${wayIn.column} ${wayIn.original}`);
    }
  }
});

test('a skipped line is found by its place in the function when there are more like it now', () => {
  const second = findWaysIn('lib/a.js', EVERY_NEW_KIND, 'suite').filter(({ original }) => original === 'continue;')[1];
  assert.equal(second?.line, 6);
  const newer = `// moved\n${EVERY_NEW_KIND.replace('  return ready', '  for (const a of list) if (a) continue;\n  return ready')}`;
  assert.equal(findAgain(second, newer, 'suite')?.line, 7);
  assert.equal(findAgain(second, EVERY_NEW_KIND.replaceAll('continue;', 'break;'), 'suite'), undefined);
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
