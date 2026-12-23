import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findWaysIn } from '../../src/burglar/mutate.ts';
import type { SonarIssue } from '../../src/coder.ts';
import {
  breaksTheRules,
  bugsToLookAt,
  jobsAfterLastLook,
  jobsAfterLook,
  jobsInOrder,
  nextIssue,
  secondOpinions,
  sortFindings,
} from '../../src/crew/plan.ts';
import type { PlannedJob, SurveyedFile } from '../../src/crew/plan.ts';
import { HOSTILE_LENGTH, withinASecond } from '../helpers.ts';

const NIGHT = { id: 'night', holesPerJob: 4 };

/** `isAbove` has one bug for each comparison and number, so `size` decides how many holes it can have. */
const compare = (name: string, size: number): string =>
  [`function ${name}(n) {`, ...Array.from({ length: size }, (_, index) => `  const is${index} = n === ${index};`), '}'].join('\n');

/** The tests miss every bug, or only those in the functions named. */
function surveyed(file: string, text: string, missedIn?: readonly string[]): SurveyedFile {
  const waysIn = findWaysIn(file, text, 'suite');
  const missed = waysIn.filter((bug) => missedIn === undefined || missedIn.includes(bug.function?.name ?? ''));
  return { file, text, suiteHash: 'suite', waysIn, missed: new Set(missed.map(({ key }) => key)) };
}

const issue = (file: string, line: number, message = 'Rename this.', key = `${file}:${line}`): SonarIssue => ({
  key,
  rule: 'javascript:S1',
  severity: 'MINOR',
  message,
  file,
  line,
});

const complexity = (value: number): string =>
  `Refactor this function to reduce its Cognitive Complexity from ${value} to the 15 allowed.`;

const inShort = (jobs: readonly PlannedJob[]): string[] =>
  jobs.map(({ kind, payload }) => `${kind} ${payload.file} ${payload.function}${kind === 'wire' ? ` ${payload.bugs.length}` : ''}`);

// `one` has 2 holes, `three` has 6 and `none` has none. In `b.js` there are 2 holes, and in `a.js` 8.
const A = surveyed('a.js', [compare('three', 3), compare('one', 1), compare('none', 2), compare('other', 1)].join('\n'), ['three', 'one', 'other']);
const B = surveyed('b.js', compare('small', 1));
const C = surveyed('c.js', compare('large', 4));
const lineOf = (name: string): number => A.text.split('\n').findIndex((line) => line.includes(`function ${name}(`)) + 1;
const ISSUES = ['three', 'one', 'none'].map((name) => issue('a.js', lineOf(name)));

test('functions with an issue come first, each with its alarms before its renovation, and then the other files', () => {
  const batch = sortFindings([A, C, B], ISSUES, NIGHT);
  assert.deepEqual(inShort(jobsInOrder(batch, [], NIGHT)), [
    'renovate a.js none',
    'wire a.js one 2',
    'renovate a.js one',
    'wire a.js three 4',
    'wire a.js three 2',
    'renovate a.js three',
    'wire a.js other 2',
    'wire b.js small 2',
    'wire c.js large 4',
    'wire c.js large 4',
  ]);
});

test('the Scout can reorder the functions and the files, and nothing else', () => {
  const batch = sortFindings([A, B, C], ISSUES, NIGHT);
  const idOf = (name: string): string => {
    const units = [...batch.renovations, ...batch.rests].map(({ unit }) => unit);
    return units.find((unit) => (unit.function ?? unit.file) === name)?.id ?? '';
  };
  const picked = ['c.js', 'three', 'a.js', 'none'].map(idOf);
  const order = inShort(jobsInOrder(batch, ['made-up', ...picked], NIGHT));
  assert.deepEqual(order.filter((job) => job.startsWith('renovate')), ['renovate a.js three', 'renovate a.js none', 'renovate a.js one']);
  assert.deepEqual(order.slice(6), ['wire c.js large 4', 'wire c.js large 4', 'wire a.js other 2', 'wire b.js small 2']);
  assert.equal(order[2], 'renovate a.js three', 'a renovation follows its own alarms');
  assert.ok(breaksTheRules(batch, picked));
  assert.ok(!breaksTheRules(batch, ['three', 'one', 'c.js', 'a.js'].map(idOf)));
  assert.ok(!breaksTheRules(batch, []));
});

test('planning twice gives the same jobs, and another night gives others', () => {
  const ids = (id: string): string[] => {
    const night = { ...NIGHT, id };
    return jobsInOrder(sortFindings([A, B, C], ISSUES, night), [], night).map((job) => job.id);
  };
  assert.deepEqual(ids('one'), ids('one'));
  assert.equal(new Set([...ids('one'), ...ids('two')]).size, 2 * ids('one').length);
  for (const id of ids('one')) assert.match(id, /^(?:wire|renovate)-\w+-\d+-[\da-f]{10}$/);
});

test('a function with a hostile name gets the id of its job within a second', () => {
  const [first] = jobsInOrder(sortFindings([B], [], NIGHT), [], NIGHT);
  assert.ok(first);
  const name = `${'-'.repeat(HOSTILE_LENGTH)}parse${'-'.repeat(HOSTILE_LENGTH)}`;
  const jobs = withinASecond(() => nextIssue({ ...first.payload, function: name, later: [issue('b.js', 7)] }, NIGHT));
  assert.match(jobs[0]?.id ?? '', /^renovate-parse-7-[\da-f]{10}$/);
});

test('the setting decides how many holes a job gets', () => {
  const sizes = (holesPerJob: number): number[] => {
    const night = { ...NIGHT, holesPerJob };
    return jobsInOrder(sortFindings([C], [], night), [], night).map(({ payload }) => payload.bugs.length);
  };
  assert.deepEqual([sizes(10), sizes(3), sizes(1).length], [[8], [3, 3, 2], 8]);
});

test('a second opinion is a new job with the first reasons, for up to four bugs of one function', () => {
  const first = jobsInOrder(sortFindings([B, C], [], NIGHT), [], NIGHT);
  const claims = first.flatMap(({ payload }) => payload.bugs.map((bug) => ({ payload, bug, reason: `about ${bug.line}` })));
  const jobs = secondOpinions([...claims, ...claims], { ...NIGHT, holesPerJob: 10 });
  assert.deepEqual(inShort(jobs), ['wire b.js small 2', 'wire c.js large 4', 'wire c.js large 4']);
  assert.equal(jobs[0]?.title, 'Doubt 2 bugs called harmless in small() near line 2');
  assert.deepEqual(Object.values(jobs[0]?.payload.doubted ?? {}), ['about 2', 'about 2']);
  assert.ok(jobs.every(({ id }) => !first.some((job) => job.id === id)));
});

test('after the last look only holes that nobody has settled become jobs, in the code as it is now', () => {
  const moved = surveyed('b.js', `// moved\n${B.text}\n${compare('newer', 1)}`);
  const other = surveyed('c.js', `// moved\n${C.text}`);
  const jobs = jobsAfterLastLook([other, moved], [...B.waysIn, ...C.waysIn.slice(0, 5)], NIGHT);
  assert.deepEqual(inShort(jobs), ['wire b.js newer 2', 'wire c.js large 3']);
  assert.ok(jobs[1]?.payload.bugs.every((bug) => other.text.slice(bug.start, bug.end) === bug.original));
});

test('nothing inside a function above 60 is renovated, and one job tells the human', () => {
  const text = ['function big() {', '  const inner = (n) => n > 1;', '  return inner(2);', '}', compare('fine', 1)].join('\n');
  const file = surveyed('big.js', text);
  const found = [issue('big.js', 1, complexity(61), 'c'), issue('big.js', 2), issue('big.js', 3), issue('big.js', 5, complexity(60), 'f')];
  const { renovations, refusals } = sortFindings([file], found, NIGHT);
  assert.deepEqual(renovations.map(({ unit }) => unit.function), ['fine']);
  assert.deepEqual(refusals.map(({ issue: { line } }) => line), [1, 2, 3]);
  assert.deepEqual(refusals.map(({ job }) => job?.title), [`Fix big(): ${complexity(61).slice(0, -1)}`, undefined, undefined]);
  assert.match(refusals[0]?.why ?? '', /^The complexity of big\(\) is 61\./);
});

test('the highest complexity of a function counts, whatever the order of its issues', () => {
  const text = [
    'function big(list) {',
    '  function named(n) {',
    '    return n > 1;',
    '  }',
    '  return list.map((n) => n > 2).filter(named);',
    '}',
  ].join('\n');
  const file = surveyed('big.js', text);
  const own = issue('big.js', 1, complexity(380));
  const inside = issue('big.js', 3);
  // The callback has no name, so its complexity is reported for `big` as well.
  const callback = issue('big.js', 5, complexity(20));
  for (const found of [[own, inside, callback], [callback, inside, own]]) {
    const { renovations, refusals } = sortFindings([file], found, NIGHT);
    assert.deepEqual(renovations.map(({ unit }) => unit.function), []);
    assert.deepEqual(refusals.map(({ issue: { line } }) => line), [1, 3, 5]);
    assert.deepEqual(refusals.map(({ job }) => job?.payload.function), ['big', undefined, undefined]);
    assert.ok(refusals.every(({ why }) => why.startsWith('The complexity of big() is 380.')));
  }
});

test('two functions of the same name that are too complex each get a job for the human', () => {
  const text = ['class A {', '  run(n) { return n > 1; }', '}', 'class B {', '  run(n) { return n > 2; }', '}'].join('\n');
  const found = [issue('a.js', 2, complexity(61)), issue('a.js', 5, complexity(62))];
  const { refusals } = sortFindings([surveyed('a.js', text)], found, NIGHT);
  assert.deepEqual(refusals.map(({ job }) => job?.payload.issue?.line), [2, 5]);
});

test('an issue where no bug can be planted is left alone', () => {
  const file = surveyed('a.js', `const list = [];\nfunction empty() {}\n${compare('f', 1)}`);
  const { renovations, refusals } = sortFindings([file], [issue('a.js', 1), issue('a.js', 2), { ...issue('a.js', 3), line: undefined }], NIGHT);
  assert.deepEqual(renovations, []);
  assert.equal(refusals.length, 3);
  assert.ok(refusals.every(({ job, why }) => job === undefined && why.startsWith('No bug can be planted')));
});

test('the holes of a function inside another one with an issue are wired once', () => {
  const file = surveyed('a.js', 'function outer(a) {\n  const inner = (n) => n > 1;\n  return inner(a) && a;\n}');
  const batch = sortFindings([file], [issue('a.js', 1), issue('a.js', 2)], NIGHT);
  assert.deepEqual(inShort(jobsInOrder(batch, [], NIGHT)), [
    'wire a.js inner 2',
    'renovate a.js inner',
    'wire a.js outer 2',
    'renovate a.js outer',
  ]);
});

test('after a renovation its new holes go first, then the next issue, with the bugs of the new code', () => {
  const text = `${compare('f', 1)}\n${compare('g', 1)}`;
  const file = surveyed('a.js', text);
  const jobs = jobsInOrder(sortFindings([file], [issue('a.js', 1), issue('a.js', 2)], NIGHT), [], NIGHT);
  const renovation = jobs[1]?.payload;
  assert.equal(renovation?.later?.length, 1);

  // The new `f` got a line, and a helper that the file did not have.
  const newer = `${compare('helper', 1)}\n${text.replace('const is0 = n === 0;', 'const is0 = n === 0;\n  const is7 = n === 7;')}`;
  const all = findWaysIn('a.js', newer, 'suite');
  const waysIn = bugsToLookAt(renovation, all, newer, new Set(['f', 'g']));
  assert.deepEqual([...new Set(waysIn.map((bug) => bug.function?.name))], ['helper', 'f']);

  const looked = { file: 'a.js', text: newer, suiteHash: 'suite', waysIn, missed: new Set(waysIn.map(({ key }) => key)) };
  const next = jobsAfterLook(renovation, looked, renovation.bugs, NIGHT);
  // Both old bugs of `f` were called harmless, so only the new line needs alarms.
  assert.deepEqual(inShort(next), ['wire a.js helper 2', 'wire a.js f 2', 'renovate a.js f']);
  const last = next.at(-1)?.payload;
  assert.deepEqual([last?.issue?.line, last?.bugs.length, last?.harmless.length, last?.later], [2, 4, 2, []]);
  assert.ok(last?.bugs.every((bug) => newer.slice(bug.start, bug.end) === bug.original));

  assert.deepEqual(inShort(nextIssue(renovation, NIGHT)), ['renovate a.js f']);
  assert.deepEqual(last && nextIssue(last, NIGHT), []);
});
