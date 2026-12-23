import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataOf, inShort, isIdle, isPlanned, ofKind, onNight, pageOf, test, workShift } from './shift-tools.ts';
import { RULES, buildTown, git } from './town.ts';
import type { OpenIssue, Town } from './town.ts';

const NAMING: OpenIssue = { key: 'issue-1', rule: 'javascript:S117', message: 'Rename this.', line: 3, until: '(number)' };

/** Somebody changes the target by day. */
function workByDay(town: Town, change: () => void): void {
  git(town.target, 'pull', '--quiet', 'origin', 'main');
  change();
  git(town.target, 'add', '--all');
  git(town.target, 'commit', '--quiet', '--message=By day');
  git(town.target, 'push', '--quiet', 'origin', 'main');
}

function editRules(town: Town, from: string, to: string): void {
  workByDay(town, () => {
    const file = join(town.target, RULES);
    const text = readFileSync(file, 'utf8');
    assert.ok(text.includes(from));
    writeFileSync(file, text.replace(from, to));
  });
}

test('a harmless bug is not asked about twice, and is again after its function changed', async (t) => {
  const town = await buildTown(t);
  const first = await workShift(town, isIdle);
  assert.deepEqual(first.facts.earlier, { count: 0, unreadable: [], totals: { closed: 0, fixes: 0, merged: 0 } });
  assert.doesNotMatch(pageOf(town), /The story so far/);
  const launches = town.launches().length;

  const second = onNight(town, '2026-12-23-1');
  const { code, events, jobs, facts } = await workShift(second, isIdle);
  assert.equal(code, 0);
  assert.deepEqual([jobs, town.launches().length], [[], launches], 'nobody was asked again');
  assert.equal((dataOf(ofKind(events, 'harmless-before')[0])['bugs'] as unknown[]).length, 2);
  assert.deepEqual(ofKind(events, 'last-look').map((event) => dataOf(event)['jobs']), [[]]);
  const toldAt = new Set(ofKind(first.events, 'harmless').map(({ time }) => time));
  const known = facts.holes.filter(({ function: name }) => name === 'clamp');
  assert.deepEqual(known.map(({ harmlessSince, opinions }) => [toldAt.has(harmlessSince ?? ''), opinions]), [[true, 2], [true, 2]]);
  assert.match(pageOf(second), /Check 2 bugs that Tirion calls harmless.*All of them are known from earlier nights\./);
  assert.match(pageOf(second), /Said twice\. both sides give the same &lt;value&gt; Known since \w+ \d+ \w+ \d{4}\./);
  assert.match(pageOf(second), /after 2 nights: 2 bugs no longer get past the tests, 0 SonarQube fixes are in, and 1 pull request is merged\./);

  // Lines above the function move it, which changes nothing about it.
  editRules(town, "'use strict';\n", "'use strict';\n\n// A comment above everything.\n");
  const moved = await workShift(onNight(town, '2026-12-23-2'), isPlanned);
  assert.deepEqual([moved.jobs, town.launches().length], [[], launches]);

  editRules(town, '  return value;', '  // Neither too low nor too high.\n  return value;');
  const changed = await workShift(onNight(town, '2026-12-23-3'), isPlanned);
  assert.deepEqual(changed.jobs.map(({ payload }) => (payload as { function: string }).function), ['clamp']);
  assert.ok(changed.facts.holes.every(({ harmlessSince }) => harmlessSince === null));
});

test('a job for the human is not repeated, unless the night starts afresh', async (t) => {
  const town = await buildTown(t, { locksmith: ['lazy'], openIssues: [NAMING] });
  const first = await workShift(town, isIdle, { restMs: 1 });
  assert.deepEqual(first.jobs.map(({ outcome }) => outcome), ['needs-human', 'needs-human', 'needs-human']);
  const launches = town.launches().length;
  town.setScript({ openIssues: [NAMING] });

  const second = onNight(town, '2026-12-23-1');
  const { events, jobs, facts } = await workShift(second, isIdle);
  assert.deepEqual([jobs, town.launches().length], [[], launches]);
  assert.ok(events.some(({ message }) => /leaves javascript:S117 .* An earlier night left it to you/.test(message)));
  assert.deepEqual(facts.waiting.map(({ kind, function: name, holes }) => [kind, name, holes.length]), [
    ['wire', 'isSmall', 2],
    ['renovate', 'isSmall', 0],
    ['wire', 'clamp', 2],
  ]);
  assert.deepEqual(facts.waiting.map(({ since }) => since), ofKind(first.events, 'job-finished').map(({ time }) => time));
  assert.match(pageOf(second), /Catch 2 bugs the tests missed in isSmall\(\) near line 4<\/strong> Waiting since \w+ \d+ \w+ \d{4}\. Stopped after 3 tries/);
  assert.match(pageOf(second), /It holds up every SonarQube fix in isSmall\(\)\./);

  const fresh = await workShift(onNight(town, '2026-12-23-2'), isIdle, {}, ['--fresh']);
  assert.deepEqual(inShort(fresh.jobs, fresh.events), [
    'wire isSmall in lib/rules.js: merged',
    'renovate isSmall in lib/rules.js: merged',
    'wire clamp in lib/rules.js: harmless',
    'wire clamp in lib/rules.js: harmless',
  ]);
  assert.deepEqual([fresh.facts.waiting, fresh.facts.earlier?.count], [[], 0]);

  // What the fresh night settled counts, and not what an older one said.
  const last = await workShift(onNight(town, '2026-12-23-3'), isPlanned);
  assert.deepEqual([last.jobs, last.facts.waiting, last.facts.earlier?.count], [[], [], 3]);
  assert.deepEqual(last.facts.earlier?.totals, { closed: 2, fixes: 1, merged: 2 });
});

test('a refused issue is not asked about again until its function changes', async (t) => {
  const town = await buildTown(t, { openIssues: [NAMING], renovator: ['refuses'] }, { tested: true });
  const asked = (): number => town.launches().filter(({ role }) => role === 'renovator').length;
  const first = await workShift(town, isIdle);
  assert.deepEqual([asked(), first.facts.jobs.filter(({ refused }) => refused).length], [1, 1]);
  assert.match(pageOf(town), /Decide about 1 SonarQube issue that Tirion says it cannot fix here/);

  const second = onNight(town, '2026-12-23-1');
  const { facts } = await workShift(second, isIdle);
  assert.equal(asked(), 1);
  assert.deepEqual(facts.waiting.map(({ refused, issue }) => [refused, issue?.rule]), [[true, NAMING.rule]]);
  assert.match(pageOf(second), /Decide about 1 SonarQube issue .+ It is known from an earlier night\./);
  assert.match(pageOf(second), /isSmall\(\) in lib\/rules\.js\. Rule <code>javascript:S117<\/code>\. It needs &lt;at\(\)&gt;, .+ Known since /);

  editRules(town, '  return n < 10;', '  // Ten is not small.\n  return n < 10;');
  const changed = await workShift(onNight(town, '2026-12-23-2'), isIdle);
  assert.deepEqual([asked(), changed.facts.waiting], [2, []]);
});

test('a job whose bugs somebody has wired by day no longer waits', async (t) => {
  const town = await buildTown(t, { locksmith: ['lazy'] });
  await workShift(town, isIdle, { restMs: 1 });
  workByDay(town, () => {
    writeFileSync(join(town.target, 'test/ten.js'), "require('node:assert').strictEqual(require('../lib/rules.js').isSmall(10), false);\n");
  });
  const { jobs, facts } = await workShift(onNight(town, '2026-12-23-1'), isPlanned);
  assert.deepEqual([jobs, facts.waiting.map(({ function: name }) => name)], [[], ['clamp']]);
});
