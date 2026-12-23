import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { onlyKnownNumbers } from '../../src/report/desk.ts';
import type { Editor, EditorFacts } from '../../src/report/desk.ts';
import { buildEdition, writeReport } from '../../src/report/edition.ts';
import type { Edition } from '../../src/report/edition.ts';
import type { LogData } from '../../src/log.ts';
import { nightFacts } from '../../src/report/facts.ts';
import { HOSTILE_LENGTH, temporaryDirectory, withinASecond } from '../helpers.ts';
import { fillBigNight } from './big-night.ts';
import {
  clockIn,
  fillBusyNight,
  finishJob,
  gate,
  mergeJob,
  openMadeUpNight,
  openPullRequest,
  restart,
  startJob,
  step,
  surveyFiles,
} from './nights.ts';
import type { MadeUpNight } from './nights.ts';
import { SAMPLE_PAGE, sampleEdition } from './write-sample.ts';

function openNight(t: TestContext): MadeUpNight {
  const night = openMadeUpNight(temporaryDirectory(t));
  t.after(() => night.ledger.close());
  return night;
}

function print(night: MadeUpNight, editor?: Editor): Promise<Edition> {
  return buildEdition(nightFacts(night.ledger), editor, { timeZone: 'UTC' });
}

/** The text of one section of the page, without its markup. */
function section(page: string, id: string): string {
  const body = page.split(`aria-labelledby="${id}"`)[1]?.split('</section>')[0];
  assert.ok(body !== undefined, `the page has no section ${id}`);
  return body.slice(body.indexOf('>') + 1).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

test('a sentence with an invented number is replaced by the template, and the paper says so', async (t) => {
  const night = openNight(t);
  fillBusyNight(night);
  const editor: Editor = () =>
    Promise.resolve({
      headline: 'Doors rattled in 9 places',
      paragraphs: ['The crew planted 104 bugs. It also saved 4,321 kittens. Nobody was hurt.'],
    });
  const { html, markdown } = await print(night, editor);
  assert.match(html, /<h2>Doors rattled in 9 places<\/h2>/);
  assert.match(html, /<p>The crew planted 104 bugs\. The crew planted 104 small bugs; the tests .+ go unnoticed\. Nobody was hurt\.<\/p>/);
  assert.doesNotMatch(html + markdown, /4,321|kittens/);
  assert.match(section(html, 'corrections'), /The Night Editor wrote 1 sentence with a number nobody could source\. Cut\./);
});

test('an invented number in the headline brings back the standard headline', async (t) => {
  const night = openNight(t);
  fillBusyNight(night);
  const { html } = await print(night, () => Promise.resolve({ headline: 'Burglar gets in ninety times', paragraphs: [] }));
  assert.match(html, /<h2>Burglar gets in 9 times; 5 of those doors now have alarms<\/h2>/);
});

test('an editor that fails, or falls back, leaves the standard story and a correction', async (t) => {
  const night = openNight(t);
  fillBusyNight(night);
  const editors: Editor[] = [
    () => Promise.reject(new Error('out of quota')),
    () => {
      throw new Error('broken at once');
    },
    () => Promise.resolve({ headline: 'Standard', paragraphs: ['Standard.'], source: 'fallback' }),
  ];
  for (const editor of editors) {
    const { html } = await print(night, editor);
    assert.match(html, /<h2>Burglar gets in 9 times/);
    assert.match(section(html, 'corrections'), /The Night Editor filed no copy/);
  }
});

test('numbers in digits, in words and inside text facts are checked', () => {
  const facts: EditorFacts = { planted: 1998, missed: 41, fixed: 2, hours: '7 h 42 min' };
  const holds = [
    'The crew planted 1,998 bugs and 1998 is a lot.',
    'Forty-one got away.',
    'It happened twice, after 7 h 42 min.',
    'No one was hurt.',
  ];
  const invented = [
    'The crew planted 1,999 bugs.',
    'Forty-two got away.',
    'It caught 42 bugs.',
    'It worked for 17 h 42 min.',
    'It caught 41% of them.',
    'It cost $41.',
    'It took 41k tries.',
    'Half of them got away.',
    'Dozens got away.',
    'One hundred and five got away.',
    'It caught ٤١ bugs.',
    'It caught ½ of them.',
  ];
  for (const sentence of holds) assert.ok(onlyKnownNumbers(sentence, facts), sentence);
  for (const sentence of invented) assert.ok(!onlyKnownNumbers(sentence, facts), sentence);
});

test('a number with a hostile run of dots is checked within a second', () => {
  const dots = '.'.repeat(HOSTILE_LENGTH);
  assert.ok(withinASecond(() => onlyKnownNumbers(`It caught 41${dots}`, { missed: 41 })));
  assert.ok(!withinASecond(() => onlyKnownNumbers(`It caught 41${dots}x`, { missed: 41 })));
});

test('markup from the target, SonarQube and the model is escaped, and only https addresses are links', async (t) => {
  const night = openNight(t);
  const evil = '<img src=x onerror="alert(1)">';
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [
    { key: 'k', file: `lib/${evil}.js`, function: evil, original: evil, replacement: '</code><script>alert(2)</script>' },
  ]);
  startJob(night, '22:10', { id: 'r', jobKind: 'renovate', title: evil, issue: { rule: evil, message: `Fix ${evil} @everyone` } });
  mergeJob(night, '22:20', 'r', 1, ['k']);
  startJob(night, '22:30', { id: 'h', title: `${evil} @everyone` });
  const url = 'javascript:alert(3)';
  night.at('22:31', 'inspector', 'opened', { kind: 'pull-request', job: 'h', number: 2, url, branch: 'h', head: 'a' });
  finishJob(night, '22:40', 'h', 'needs-human', `</p>${evil}`);

  const { html, markdown } = await print(night, () => Promise.resolve({ headline: evil, paragraphs: [evil] }));
  assert.doesNotMatch(html, /<img|<script|javascript:/i);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(section(html, 'needs-you'), /Pull request #2/);
  assert.doesNotMatch(markdown, /<img|<\/|@everyone|javascript:/);
});

test('the page has no script and asks for nothing from outside', async () => {
  const { html } = await sampleEdition();
  assert.doesNotMatch(html, /<(?:script|link|img|iframe|object|embed|base|form)\b|\son\w+=|\ssrc=|@import|url\(/i);
  assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"/);
  const addresses = [...html.matchAll(/(.{0,9})https?:\/\//g)].map((match) => match[1]);
  assert.ok(addresses.length > 0 && addresses.every((before) => before?.endsWith('<a href="')), 'an address outside a link');
});

test('the page has every part of the paper, in order', async (t) => {
  const night = openNight(t);
  fillBusyNight(night);
  const { html } = await print(night);
  const parts = [
    'The Morning After</h1>', 'Wednesday 23 December 2026', 'No. 3', 'alone for 8 h', 'Price: one coffee',
    'Burglar gets in 9 times', 'Bugs planted', 'Missed before the night', 'Missed now', '>Needs you<',
    '>The night at a glance<', '>Police blotter<', '>Renovations<', '>Corrections<', '>Weather<', '>Shift notes<',
    '>Called harmless<', 'npm run audit',
  ];
  const places = parts.map((part) => html.indexOf(part, html.indexOf('<body>')));
  assert.ok(places.every((place) => place >= 0), `missing: ${parts.filter((_, index) => places[index] === -1).join()}`);
  assert.deepEqual(places, places.toSorted((a, b) => a - b));
  assert.match(section(html, 'blotter'), /22:03\. lib\/door\.js, line 12, .+ swapped &lt; for &lt;= .+ Alarm fitted at 23:09/);
  assert.equal(section(html, 'blotter').match(/Suspect/g)?.length, 8);
  assert.match(section(html, 'renovations'), /javascript:S3776/);
});

/** The text alternative of the strip. */
function stripText(page: string): string {
  return /<desc[^>]*>([^<]*)<\/desc>/.exec(page)?.[1] ?? '';
}

test('the strip tells the same facts in words', async (t) => {
  const night = openNight(t);
  fillBusyNight(night);
  const { html } = await print(night);
  assert.equal(
    stripText(html),
    '7 jobs ran: 5 merged, 1 left to you and 1 not finished. Those left to you began at 03:52. ' +
      'Drill at 23:30. Crash at 03:12. 1 wait (quota), 48 min in all, at 01:47.',
  );
  assert.equal(html.match(/<rect class="(?:merged|needs-human|unfinished)"/g)?.length, 7);
  assert.ok(html.lastIndexOf('<rect class="wait"') > html.lastIndexOf('<rect class="merged"'), 'a job covers its wait');
});

test('every section stays short on a night ten times as big', async (t) => {
  const night = openNight(t);
  fillBigNight(night);
  const { html } = await print(night);
  const entries = (id: string): number => (html.split(`aria-labelledby="${id}"`)[1]?.split('</section>')[0]?.match(/<li>/g) ?? []).length;
  const { jobs, bugs } = nightFacts(night.ledger);
  assert.ok(jobs.length >= 80 && bugs.missedBefore.known && bugs.missedBefore.value > 250);

  assert.equal(entries('needs-you'), 5);
  assert.match(html, /<a href="#more-needs-you">and 4 more below<\/a>/);
  assert.equal(entries('more-needs-you'), 4);
  assert.match(section(html, 'more-needs-you'), /Check \d+ bugs that Tirion calls harmless .+ The list is below\.$/);
  assert.equal(entries('blotter'), 8);
  const rooms = [...section(html, 'blotter').matchAll(/, in (\w+)\./g)].map((match) => match[1]);
  assert.equal(new Set(rooms).size, 8, 'a function came up twice');
  assert.equal(section(html, 'blotter').match(/Alarm fitted at/g)?.length, 8);
  assert.equal(entries('renovations'), 6);
  assert.match(section(html, 'renovations'), /and 10 more fixes\.$/);
  assert.match(html, /<svg class="strip crowded"/);
  assert.ok(stripText(html).length < 500);
  assert.match(section(html, 'corrections'), /crashed once/);
});

test('every link inside the page leads somewhere', async () => {
  const { html } = await sampleEdition();
  const targets = [...html.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(targets.toSorted(), ['harmless', 'more-needs-you']);
  for (const id of targets) assert.equal(html.split(` id="${id}"`).length, 2, id);
});

test('what holds up other work comes first, and what is settled holds up nothing', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [
    { key: 'settled', function: 'knock' },
    { key: 'open', function: 'lockDoor', original: '&&', replacement: '||' },
  ]);
  startJob(night, '22:10', { id: 'first', title: 'No pull request', function: 'knock', holes: ['settled'] });
  finishJob(night, '22:11', 'first', 'needs-human', 'Reason 1.');
  startJob(night, '22:20', { id: 'second', title: 'Open pull request', jobKind: 'renovate' });
  openPullRequest(night, '22:21', 'second', 1);
  finishJob(night, '22:22', 'second', 'needs-human', 'Reason 2.');
  startJob(night, '22:30', { id: 'third', title: 'Hole in the way', function: 'lockDoor', holes: ['open'] });
  finishJob(night, '22:31', 'third', 'needs-human', `Reason 3. ${'very long '.repeat(50)}`);
  startJob(night, '22:40', { id: 'fourth', holes: ['settled'], function: 'knock' });
  mergeJob(night, '22:41', 'fourth', 2, ['settled']);
  const needs = section((await print(night)).html, 'needs-you');
  assert.match(needs, /Hole in the way Reason 3\..+… It holds up every SonarQube fix in lockDoor\(\)\. .+Open pull request.+No pull request Reason 1/);
  assert.equal(needs.match(/holds up/g)?.length, 1);
  assert.ok(needs.length < 600, 'a long reason was not cut');
});

test('what waits since an earlier night comes after what is new, with its date, and is told once', async (t) => {
  const night = openNight(t);
  const wait = (time: string, id: string, more: object): void =>
    night.at(time, 'crew', 'still waits', {
      kind: 'waiting', waitsFor: id, title: `Work on ${id}`, jobKind: 'wire', since: '2026-12-21T02:00:00Z', file: 'lib/door.js', function: 'openDoor', reason: 'It is hard.', ...more,
    });
  clockIn(night, '22:00');
  wait('22:01', 'pull', { open: true, number: 9, url: 'https://github.example/pull/9' });
  wait('22:01', 'old', {});
  wait('22:01', 'solved', {});
  const totals = { closed: 1200, fixes: 4, merged: 13 };
  night.at('22:01', 'crew', 'knows', { kind: 'earlier-nights', nights: ['b', 'a'], unreadable: ['c'], totals });
  surveyFiles(night, ['22:02', '22:03'], ['lib/door.js'], [{ key: 'a' }, { key: 'b', original: '&&', replacement: '||' }]);
  night.at('22:04', 'scout', 'known', { kind: 'harmless-before', file: 'lib/door.js', bugs: [{ key: 'b', reason: 'Never read.', since: '2026-12-20T02:00:00Z', opinion: 1 }] });
  wait('22:04', 'old', { holes: ['a'] });
  wait('22:04', 'solved', { holes: [], settled: true });
  startJob(night, '22:10', { id: 'new', file: 'lib/lock.js', function: 'lock' });
  finishJob(night, '22:20', 'new', 'needs-human', 'It is new.');

  const { html, markdown } = await print(night);
  const needsYou = section(html, 'needs-you');
  assert.match(needsYou, /Work on new It is new\..*Check 1 bug that Tirion calls harmless.*It is known from an earlier night\..*Finish or close: Work on pull Waiting since Monday 21 December 2026\. It is hard\. Pull request #9\..*Work on old Waiting since Monday 21 December 2026\. It is hard\. It holds up every SonarQube fix in openDoor\(\)\./);
  assert.doesNotMatch(needsYou, /solved/);
  assert.match(markdown, /\*\*Needs you:\*\* 4 decisions/);
  assert.match(section(html, 'harmless'), /Never read\. Known since Sunday 20 December 2026\./);
  assert.match(html, /The story so far, after 3 nights: 1,200 bugs no longer get past the tests, 4 SonarQube fixes are in, and 13 pull requests are merged\./);
  assert.match(section(html, 'corrections'), /The crew could not use the ledger of c, so this paper leaves out what it knows\./);
});

test('the bugs called harmless are one entry, listed by function in a folded section', async (t) => {
  const night = openNight(t);
  const claim = (time: string, key: string, reason: string): void =>
    night.at(time, 'locksmith', 'harmless', { kind: 'harmless', job: 'j', key, reason });
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [
    { key: 'b', line: 40, function: 'lockDoor', original: '0', replacement: '1' },
    { key: 'a', line: 12 },
    { key: 'c', line: 14, original: '&&', replacement: '||' },
  ]);
  startJob(night, '22:10', { id: 'j', holes: ['a', 'b', 'c'] });
  claim('22:11', 'a', 'Never read.');
  claim('22:11', 'b', '<b>Set again</b> later.');
  claim('22:11', 'c', 'Same on both sides.');
  // Found again on another line and called harmless again: still one bug to check.
  surveyFiles(night, ['23:00', '23:01'], ['lib/door.js'], [{ key: 'a2', line: 15 }]);
  claim('23:10', 'a2', 'Still never read.');

  const { html } = await print(night);
  assert.match(section(html, 'needs-you'), /^Needs you Check 3 bugs that Tirion calls harmless/);
  assert.match(html, /<details>\n<summary>3 bugs in 2 functions<\/summary>/);
  assert.match(
    section(html, 'harmless'),
    /openDoor\(\) in lib\/door\.js Line 14: &amp;&amp; became \|\|\. Same on both sides\. Line 15: &lt; became &lt;=\. Still never read\. lockDoor\(\) in lib\/door\.js Line 40: 0 became 1\. &lt;b&gt;Set again/,
  );
});

/** A made-up night in which Tirion refused this many issues, and nothing else happened. */
function refuse(night: MadeUpNight, issues: number): void {
  clockIn(night, '22:00');
  for (let number = 1; number <= issues; number += 1) {
    const id = `refused-${number}`;
    const issue = { key: id, rule: `javascript:S${number}`, message: 'Prefer something newer.' };
    startJob(night, `22:${number}0`, { id, jobKind: 'renovate', issue });
    const reason = `Node 12 has no <at()> for number ${number}.`;
    night.at(`22:${number}5`, 'crew', 'refused', { kind: 'job-finished', job: id, outcome: 'needs-human', reason, refused: true });
  }
}

test('one refusal is a decision that reads well, and no failure', async (t) => {
  const night = openNight(t);
  refuse(night, 1);
  const { html, markdown, bulletin } = await print(night);
  assert.equal(
    section(html, 'needs-you'),
    'Needs you Decide about 1 SonarQube issue that Tirion says it cannot fix here A human can lift what stands in the way, or accept the issue in SonarQube. The list is below.',
  );
  assert.match(section(html, 'refused'), /cannot fix this SonarQube issue .+ 1 issue openDoor\(\) in lib\/door\.js\. Rule javascript:S1\. Node 12 has no &lt;at\(\)&gt; for number 1\.$/);
  assert.doesNotMatch(section(html, 'corrections'), /gave up/);
  assert.match(markdown, /\*\*Needs you:\*\* 1 decision\n {2}- \*\*Decide about 1 SonarQube issue .+ The list is in the paper\.\n/);
  assert.match(bulletin, /^1 decision needs you\.$/m);
});

test('three refusals are one decision, with the place, the rule and the reason of each further down', async (t) => {
  const night = openNight(t);
  refuse(night, 3);
  startJob(night, '23:00', { id: 'other' });
  step(night, '23:01', 'other', 'case', 'started');
  finishJob(night, '23:10', 'other', 'needs-human', 'It is hard.');
  const { html, markdown, bulletin } = await print(night);
  assert.match(section(html, 'needs-you'), /^Needs you Work on other It is hard\. .+ Decide about 3 SonarQube issues .+ or accept the issues in SonarQube\. The list is below\.$/);
  const listed = section(html, 'refused');
  for (const number of [1, 2, 3]) {
    assert.ok(listed.includes(`openDoor() in lib/door.js. Rule javascript:S${number}. Node 12 has no &lt;at()&gt; for number ${number}.`), listed);
  }
  assert.match(section(html, 'corrections'), /gave up on 1 job and left it to you/);
  assert.match(markdown, /\*\*Needs you:\*\* 2 decisions/);
  assert.match(bulletin, /^2 decisions need you\.$/m);
});

test('a skipped line was left out, in the blotter, the notice and the list of harmless bugs', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a', line: 12, original: 'lock(door);', replacement: ';' }]);
  startJob(night, '22:10', { id: 'j', holes: ['a'] });
  night.at('22:11', 'locksmith', 'harmless', { kind: 'harmless', job: 'j', key: 'a', reason: 'Locked already.' });
  const { html, markdown } = await print(night);
  assert.match(section(html, 'blotter'), /Suspect left out lock\(door\); /);
  assert.match(section(html, 'harmless'), /Line 12: lock\(door\); was left out\. Locked already\./);
  assert.match(markdown, /line 12, lock\(door\); was left out \(called harmless\)/);
  assert.doesNotMatch(section(html, 'blotter') + section(html, 'harmless') + markdown, /(?:became|for) ;/);
});

test('a condition that was turned round is told in words, and a hole that is caught by now says what did it', async (t) => {
  const night = openNight(t);
  const condition = 'key !== undefined && (door.isShut || door.isStuck)';
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [
    { key: 'a', at: '22:01', original: condition, replacement: `!(${condition})` },
    { key: 'b', function: 'lockDoor', line: 41 },
    { key: 'c', function: 'knock', line: 50 },
  ]);
  const caught = { kind: 'caught-by-now', job: 'j' };
  startJob(night, '22:10', { id: 'j', holes: ['b', 'c'] });
  night.at('22:11', 'burglar', 'caught', { ...caught, key: 'b', by: 'test/alarm.door.js' });
  night.at('22:11', 'burglar', 'caught', { ...caught, key: 'c' });

  const { html, markdown } = await print(night);
  const blotter = section(html, 'blotter');
  assert.match(blotter, /Suspect turned round the condition key !== undefined &amp;&amp; \(door\.isShut \|\| door\.isStuck\) and /);
  assert.doesNotMatch(blotter, /!\(/);
  assert.match(blotter, /Caught by now, as a check at 22:11 showed: test\/alarm\.door\.js sets off an alarm for this one too\./);
  assert.match(blotter, /showed\. The ledger does not say which alarm did it\./);
  assert.match(markdown, /the condition key .+ was turned round \(no alarm yet\).+became .+ \(caught by now\)/);
});

test('an alarm names its test, the suspect passes the whole suite by number, and the weather counts the issues', async (t) => {
  async function printed(openIssues: readonly [unknown, unknown], tests?: number): Promise<string> {
    const night = openNight(t);
    clockIn(night, '22:00', { openIssues: openIssues[0] });
    surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }], 0, tests);
    startJob(night, '22:10', { id: 'j', holes: ['a'] });
    mergeJob(night, '22:20', 'j', 1, ['a'], tests === undefined ? undefined : { a: 'stays <shut>' });
    night.at('23:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time', openIssues: openIssues[1] });
    return (await print(night)).html;
  }
  const full = await printed([1214, 1198], 1998);
  assert.match(section(full, 'blotter'), /walked past 1,998 tests\. Alarm fitted at 22:20: caught by stays &lt;shut&gt; in pull request #1\./);
  assert.match(section(full, 'weather'), /total went from 1,214 to 1,198 open issues, 16 fewer\./);
  assert.match(section(full, 'corrections'), /Nothing went wrong/);

  const worse = await printed([5, 6]);
  assert.match(section(worse, 'weather'), /went from 5 to 6 open issues, 1 more\./);
  assert.match(section(worse, 'corrections'), /counts 1 more open issue than when the night began/);
  assert.match(section(await printed([0, 0]), 'weather'), /stayed at 0 open issues\./);
  assert.match(section(await printed([5, null]), 'weather'), /5 open issues at the start of the night\. .+ no total for the end\./);
  assert.match(section(await printed([null, 5]), 'weather'), /5 open issues at the end of the night\. .+ no total for the start\./);

  const older = await printed([undefined, undefined]);
  assert.match(section(older, 'blotter'), /walked past the whole test suite\. Alarm fitted at 22:20: the test that catches it is in/);
  assert.match(section(older, 'weather'), /left out, because the ledger does not record SonarQube&#39;s total\./);
});

test('what a later look planted is in the shift notes and nowhere else', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }, { key: 'b' }], 53);
  assert.doesNotMatch((await print(night)).html, /Planted again/);
  surveyFiles(night, ['23:01', '23:02'], ['lib/door.js'], [{ key: 'c' }], 76);

  let told: EditorFacts = {};
  const { html, markdown, bulletin } = await print(night, (facts) => {
    told = facts;
    return Promise.reject(new Error('no copy'));
  });
  assert.deepEqual([told['bugs planted'], told['bugs the tests caught'], told['bugs the tests missed before the night']], [55, 53, 2]);
  assert.match(section(html, 'notes'), /Planted again to check77/);
  assert.match(html, /<dt>Bugs planted<\/dt><dd>55<\/dd>/);
  assert.match(html, /The crew planted 55 small bugs; the tests missed 2 before the night/);
  assert.match(markdown, /55 planted, 2 missed before the night, 1 missed now\./);
  assert.match(bulletin, /It planted 55 small bugs\. Your tests missed 2 before the night, and miss 1 now\./);
  const text = html.replace(/<style>[\s\S]*<\/style>|<svg[\s\S]*<\/svg>|Planted again to check.*/g, '').replace(/<[^>]+>/g, '');
  assert.doesNotMatch(text + markdown + bulletin, /\b(?:77|132)\b/);
});

test('the paper counts the fixes that SonarQube confirmed, and says what became of the others', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00', { confirmsFixes: true });
  for (const [index, gone] of [true, false, null].entries()) {
    const id = `r${index + 1}`;
    startJob(night, `22:${index + 1}0`, { id, jobKind: 'renovate', title: `Repair number ${id}` });
    mergeJob(night, `22:${index + 1}5`, id, index + 1, []);
    night.at(`22:${index + 1}6`, 'inspector', 'asked', { kind: 'last-word', renovation: id, number: index + 1, gone });
  }
  night.at('22:50', 'locksmith', 'Tirion hung', { kind: 'hung', job: 'r3' });
  let told: EditorFacts = {};
  const { html, markdown, bulletin } = await print(night, (facts) => {
    told = facts;
    return Promise.reject(new Error('no copy'));
  });
  const unconfirmed = '1 more repair is merged but unconfirmed: SonarQube had not looked at it again in time.';
  const news = section(html, 'renovations');
  assert.match(news, /Repair number r1\./);
  assert.doesNotMatch(news, /number r[23]/);
  for (const text of [news, section(html, 'weather'), markdown, bulletin]) assert.ok(text.includes(unconfirmed), text);
  assert.match(section(html, 'weather'), /1 SonarQube fix merged\./);
  assert.match(section(html, 'corrections'), /1 merged repair was not enough: SonarQube still reported the issue after pull request #2\./);
  assert.match(bulletin, /3 pull requests merged, with 1 SonarQube fix among them\./);
  assert.match(section(html, 'notes'), /Waited too long for one commandonce, ended by the crew/);
  assert.deepEqual(
    ['SonarQube fixes merged', 'merged repairs that SonarQube has not confirmed', 'merged repairs that did not solve their SonarQube issue'].map((name) => told[name]),
    [1, 1, 1],
  );
});

/** Prints the paper, and tells what the Night Editor was given. */
async function printAndTell(night: MadeUpNight): Promise<Edition & { told: EditorFacts }> {
  let told: EditorFacts = {};
  const edition = await print(night, (facts) => {
    told = facts;
    return Promise.reject(new Error('no copy'));
  });
  return { ...edition, told };
}

function calledBefore(night: MadeUpNight, time: string, keys: readonly string[]): void {
  const bugs = keys.map((key) => ({ key, reason: 'Never read.', since: '2026-12-20T02:00:00Z', opinion: 2 }));
  night.at(time, 'scout', 'known', { kind: 'harmless-before', file: 'lib/door.js', bugs });
}

/** A made-up night in which every missed bug had been called harmless before, and one repair was merged and confirmed. */
function nightOfRepairs(t: TestContext): MadeUpNight {
  const night = openNight(t);
  clockIn(night, '22:00', { confirmsFixes: true, openIssues: 9 });
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }, { key: 'b', original: '&&', replacement: '||' }], 5);
  calledBefore(night, '22:03', ['a', 'b']);
  startJob(night, '22:10', { id: 'r', jobKind: 'renovate' });
  mergeJob(night, '22:20', 'r', 1, []);
  night.at('22:21', 'inspector', 'asked', { kind: 'last-word', renovation: 'r', number: 1, gone: true });
  return night;
}

const KNOWN_HARMLESS = 'missed bugs that an earlier night had already called harmless';
const ALARMS = 'missed bugs that now set off an alarm';
const LEAD = 'the lead story';

test('a night that fitted no alarm and merged repairs leads with the repairs', async (t) => {
  const night = nightOfRepairs(t);
  night.at('23:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time', openIssues: 8 });
  const { html, told } = await printAndTell(night);
  const lead = html.replaceAll('&#39;', "'");
  assert.match(lead, /<h2>A night of repairs: 1 SonarQube issue fixed<\/h2>/);
  assert.match(lead, /The crew merged 1 repair, and SonarQube no longer reports that issue\. SonarQube's total went from 9 to 8 open issues, 1 fewer\. The crew planted 7 small bugs, and the tests missed 2, which an earlier night had already called harmless\./);
  assert.match(String(told[LEAD]), /^the repairs/);
  assert.deepEqual([told['SonarQube fixes merged'], told[KNOWN_HARMLESS]], [1, 2]);
  for (const name of [ALARMS, 'planned kills', 'crashes the crew recovered from']) assert.ok(!(name in told), name);
});

test('an alarm keeps the burglar in the lead, and so does a repair that SonarQube did not confirm', async (t) => {
  const wired = nightOfRepairs(t);
  surveyFiles(wired, ['22:30', '22:31'], ['lib/roof.js'], [{ key: 'c', file: 'lib/roof.js' }]);
  const before = await printAndTell(wired);
  assert.equal(before.told[ALARMS], 0, 'a hole without an alarm is worth a zero');
  assert.match(before.html, /the tests missed 3 before the night, and 3 would still go unnoticed\. An earlier night had already called 2 of those harmless\./);
  startJob(wired, '22:40', { id: 'w', holes: ['c'] });
  mergeJob(wired, '22:50', 'w', 2, ['c']);
  const { html, told } = await printAndTell(wired);
  assert.match(html, /<h2>Burglar gets in 3 times; 1 of those doors now has an alarm<\/h2>/);
  assert.deepEqual([told[LEAD], told[ALARMS]], [undefined, 1]);

  const survived = nightOfRepairs(t);
  survived.at('22:30', 'inspector', 'asked again', { kind: 'last-word', renovation: 'r', number: 1, gone: false });
  assert.match((await print(survived)).html, /<h2>Burglar gets in 2 times; all of it known to be harmless<\/h2>/);
});

const SENT_BACK = 'repairs that passed every test but were refused, because planted bugs that the tests used to catch got past them';

/** A made-up renovation whose first try let bug `x` past, although every test was green. */
function sendBack(night: MadeUpNight, minute: number, id: string): void {
  const proof = { kind: 'proof', job: id, green: true, attempt: 1 };
  startJob(night, `22:${minute}`, { id, jobKind: 'renovate', function: id });
  night.at(`22:${minute}`, 'burglar', 'before', { ...proof, caught: ['x', 'y'], stillOpen: [] });
  night.at(`22:${minute + 1}`, 'burglar', 'after', { ...proof, caught: ['y'], stillOpen: ['x'] });
}

test('a repair that was sent back is told with its end, and is no failed proof', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  sendBack(night, 10, 'knock');
  night.at('22:12', 'burglar', 'after', { kind: 'proof', job: 'knock', green: true, caught: ['x', 'y'], stillOpen: [], attempt: 2 });
  openPullRequest(night, '22:13', 'knock', 7);
  night.at('22:14', 'inspector', 'merged', { kind: 'merged', job: 'knock', number: 7 });
  const first = await printAndTell(night);
  const story = "Tirion's first try at repairing knock() passed every test, but 1 planted bug that the tests used to catch got past them. The crew sent it back, and the next try was merged in pull request #7.";
  assert.ok(section(first.html, 'corrections').replaceAll('&#39;', "'").includes(story));
  assert.doesNotMatch(first.html, /proofs? failed/);
  assert.match(first.bulletin, /In corrections: 1 repair passed every test but let planted bugs past, so the crew refused it\./);
  assert.doesNotMatch(first.bulletin, /knock/);
  assert.equal(first.told[SENT_BACK], 1);

  sendBack(night, 20, 'swing');
  finishJob(night, '22:23', 'swing', 'needs-human', 'Three tries.');
  sendBack(night, 30, 'creak');
  sendBack(night, 40, 'latch');
  const { html, told } = await printAndTell(night);
  const corrections = section(html, 'corrections');
  assert.match(corrections, /swing\(\) passed every test, .+ in the end it left the job to you\. The same happened to 2 more repairs\./);
  assert.doesNotMatch(corrections, /creak|proofs? failed/);
  assert.equal(told[SENT_BACK], 4);
});

test('the blotter leaves out what an earlier night called harmless, and has what only a later look found', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }, { key: 'b', original: '&&', replacement: '||' }]);
  calledBefore(night, '22:03', ['a', 'b']);
  const quiet = 'Nothing new: 2 bugs that got past the tests are left out, because an earlier night had called them harmless.';
  const nothing = await print(night);
  assert.ok(section(nothing.html, 'blotter').endsWith(quiet));
  assert.ok(nothing.markdown.includes(`**Police blotter:** ${quiet}\n`));

  surveyFiles(night, ['23:01', '23:02'], ['lib/door.js'], [{ key: 'a2', line: 14 }, { key: 'new', line: 30, function: 'findKey' }]);
  surveyFiles(night, ['23:11', '23:12'], ['lib/door.js'], [{ key: 'a3', line: 15 }, { key: 'new2', line: 31, function: 'findKey' }]);
  const blotter = section((await print(night)).html, 'blotter');
  assert.match(blotter, /23:02\. lib\/door\.js, line 30, in findKey\./);
  assert.equal(blotter.match(/Suspect/g)?.length, 1);
});

const STOPPED = 'when somebody stopped the crew by hand';
const TIME_LEFT = 'time that was left until the planned end';

test('a shift that somebody stopped says so, with the time that was left when the ledger gives its end', async (t) => {
  async function stopped(hours: number | null, reason = 'stopped') {
    const night = openNight(t);
    clockIn(night, '22:00', { hours, until: null });
    night.at('23:30', 'crew', 'clocked out', { kind: 'clock-out', reason });
    const { html, bulletin, told } = await printAndTell(night);
    return { corrections: section(html, 'corrections'), notes: section(html, 'notes'), bulletin, told };
  }
  const early = await stopped(4);
  assert.match(early.corrections, /Somebody stopped the shift by hand at 23:30, 2 h 30 min before the planned end\./);
  assert.match(early.notes, /Clocked out23:30, stopped by hand, 2 h 30 min before the planned end/);
  assert.match(early.bulletin, /In corrections: Somebody stopped the shift by hand/);
  assert.deepEqual([early.told[STOPPED], early.told[TIME_LEFT]], ['23:30', '2 h 30 min']);

  // Without a planned end, and after it, only the time is known.
  for (const hours of [null, 1]) {
    const { corrections, notes, told } = await stopped(hours);
    assert.match(corrections, /by hand at 23:30\./);
    assert.match(notes, /Clocked out23:30, stopped by hand Restarts/);
    assert.deepEqual([told[STOPPED], TIME_LEFT in told], ['23:30', false]);
  }
  const usual = await stopped(4, 'time');
  assert.doesNotMatch(usual.corrections + usual.notes, /by hand/);
  assert.ok(!(STOPPED in usual.told));
});

test('the shift notes say how many restarts were planned, and say it shortly when all were', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  const restarts = async (): Promise<string | undefined> => /Restarts: ([^;]*);/.exec((await print(night)).markdown)?.[1];
  assert.equal(await restarts(), '0');
  restart(night, '22:10', 'drill', 'fit');
  assert.equal(await restarts(), '1, planned');
  restart(night, '22:20', 'drill', 'fit');
  assert.equal(await restarts(), '2, all planned');
  restart(night, '22:30', 'crash', 'fit');
  assert.equal(await restarts(), '3, 2 of them planned');

  const crashed = openNight(t);
  clockIn(crashed, '22:00');
  restart(crashed, '22:10', 'crash', 'fit');
  assert.match((await print(crashed)).markdown, /Restarts: 1, none of them planned;/);
});

test('a job that the crew never began is not one it gave up on, and still needs a human', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  startJob(night, '22:10', { id: 'complex', jobKind: 'renovate' });
  finishJob(night, '22:10', 'complex', 'needs-human', 'Above 60 the crew only adds tests.');
  const { html } = await print(night);
  assert.match(section(html, 'corrections'), /Nothing went wrong/);
  assert.match(section(html, 'needs-you'), /Work on complex Above 60/);
});

test('the bugs still missed have their reason when every one was called harmless, also under new keys', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }, { key: 'b', original: '&&', replacement: '||' }]);
  calledBefore(night, '22:03', ['a']);
  const some = await print(night);
  assert.doesNotMatch(some.html + some.bulletin, /still missed were|all of them called harmless/);

  startJob(night, '22:10', { id: 'j', holes: ['b'] });
  night.at('22:11', 'locksmith', 'harmless', { kind: 'harmless', job: 'j', key: 'b', reason: 'Same on both sides.' });
  surveyFiles(night, ['23:01', '23:02'], ['lib/door.js'], [{ key: 'a2', line: 14 }, { key: 'b2', line: 15, original: '&&', replacement: '||' }]);
  const { html, markdown, bulletin } = await print(night);
  for (const text of [html, markdown]) assert.match(text, /All 2 bugs that are still missed were called harmless\./);
  assert.match(bulletin, /and miss 2 now, all of them called harmless\./);

  surveyFiles(night, ['23:11', '23:12'], ['lib/door.js'], [{ key: 'a3' }, { key: 'twin', line: 20 }]);
  assert.doesNotMatch((await print(night)).html, /still missed were/, 'only 1 of the 2 was called harmless');
});

/** Four places in one function where the same bug can be planted. */
const TWINS = [12, 20, 30, 40].map((line) => ({ key: `twin-${line}`, line, original: '0', replacement: '1' }));

/** A made-up job that calls all its bugs harmless. */
function callHarmless(night: MadeUpNight, time: string, id: string, holes: readonly string[]): void {
  startJob(night, time, { id, holes });
  for (const key of holes) night.at(time, 'locksmith', 'harmless', { kind: 'harmless', job: id, key, reason: 'Never read.' });
  finishJob(night, time, id, 'harmless');
}

/** The last look at the door. It misses `missed`, of which only `planted` are new to the ledger, and makes the job `last`. */
function takeLastLook(night: MadeUpNight, missed: typeof TWINS, planted: typeof TWINS): void {
  const about = { files: ['lib/door.js'], last: true };
  const alreadyKnown = missed.length - planted.length;
  const breakInsBefore = night.ledger.breakIns().length;
  night.at('23:01', 'burglar', 'casing', { kind: 'survey-started', ...about, waysIn: missed.length, alreadyKnown, breakInsBefore });
  for (const bug of planted) night.plant('23:02', bug);
  const counts = { planted: missed.length, caught: 0, gotAway: missed.length, timedOut: 0, ms: 1 };
  night.at('23:03', 'burglar', 'surveyed', { kind: 'survey-finished', ...about, ...counts, missed: missed.map(({ key }) => key) });
  night.at('23:04', 'scout', 'looked', { kind: 'last-look', jobs: ['last'] });
}

/** Every part of the paper that counts the harmless bugs has to give these numbers. */
async function assertHarmless(night: MadeUpNight, called: number, missed: number): Promise<void> {
  const { html, markdown, bulletin, told } = await printAndTell(night);
  const decision = `Check ${called} bugs that Tirion calls harmless`;
  for (const text of [section(html, 'needs-you'), markdown]) assert.ok(text.includes(decision), text);
  assert.ok(html.includes(`<summary>${called} bugs in 1 function</summary>`));
  assert.equal(section(html, 'harmless').match(/Never read\./g)?.length, called);
  assert.equal(told['bugs still missed that were called harmless'], called);
  assert.equal(told['bugs the tests still miss now'], missed);
  const note = `All ${missed} bugs that are still missed were called harmless.`;
  for (const text of [html, markdown]) assert.equal(text.includes(note), called === missed, text);
  assert.equal(bulletin.includes(`and miss ${missed} now, all of them called harmless.`), called === missed, bulletin);
}

test('a bug that only a job of the last look called harmless counts beside its twins, with and without new keys', async (t) => {
  const again = TWINS.map((bug) => ({ ...bug, key: `${bug.key}-again` }));
  for (const [found, planted] of [[again, again], [TWINS, []]] as const) {
    const night = openNight(t);
    clockIn(night, '22:00');
    surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], TWINS);
    callHarmless(night, '22:10', 'first', TWINS.slice(0, 3).map(({ key }) => key));
    takeLastLook(night, [...found], [...planted]);
    await assertHarmless(night, 3, 4);
    callHarmless(night, '23:10', 'last', found.slice(3).map(({ key }) => key));
    await assertHarmless(night, 4, 4);
  }
});

test('a bug that an earlier night called harmless counts once, whether or not a job of the last look asks again', async (t) => {
  const again = TWINS.map((bug) => ({ ...bug, key: `${bug.key}-again` }));
  // In a function that has changed, the last look asks about all four. Otherwise it leaves out the two that are known.
  for (const asked of [again, again.slice(2)]) {
    const night = openNight(t);
    clockIn(night, '22:00');
    surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], TWINS);
    calledBefore(night, '22:03', ['twin-12', 'twin-20']);
    takeLastLook(night, again, again);
    await assertHarmless(night, 2, 4);
    callHarmless(night, '23:10', 'last', asked.map(({ key }) => key));
    await assertHarmless(night, 4, 4);
  }
});

test('a bug called harmless twice under two keys counts once, also beside one from a job of the last look', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], TWINS);
  callHarmless(night, '22:10', 'first', TWINS.slice(0, 3).map(({ key }) => key));
  const second = TWINS.map((bug) => ({ ...bug, key: `${bug.key}-second` }));
  surveyFiles(night, ['22:21', '22:22'], ['lib/door.js'], second);
  callHarmless(night, '22:30', 'second', second.slice(0, 2).map(({ key }) => key));
  await assertHarmless(night, 3, 4);
  const third = TWINS.map((bug) => ({ ...bug, key: `${bug.key}-third` }));
  takeLastLook(night, third, third);
  callHarmless(night, '23:10', 'last', third.slice(3).map(({ key }) => key));
  await assertHarmless(night, 4, 4);
});

test('a renovation says each thing once: the place, the complaint, the rule, the pull request and what came of it', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00', { confirmsFixes: true });
  const message = 'Refactor this function to reduce its Cognitive Complexity from 33 to the 15 allowed.';
  const title = 'Fix openDoor(): Refactor this function to reduce its Cognitive Complexity from 33 to…';
  startJob(night, '22:10', { id: 'r', jobKind: 'renovate', title, issue: { key: 'i', rule: 'javascript:S3776', message } });
  night.at('22:12', 'renovator', 'Tirion: done', { kind: 'tirion', job: 'r', session: 's', result: 'done', costUsd: 1, attempt: 2 });
  mergeJob(night, '22:20', 'r', 7, []);
  night.at('22:21', 'inspector', 'asked', { kind: 'last-word', renovation: 'r', number: 7, gone: true });
  const { html, markdown } = await print(night);
  assert.equal(
    section(html, 'renovations'),
    `Renovations openDoor() in lib/door.js. SonarQube had said: ${message} Rule javascript:S3776. Merged in pull request #7 after 2 tries. SonarQube no longer reports the issue.`,
  );
  assert.match(markdown, /\*\*Renovations:\*\* openDoor\(\) in lib\/door\.js, javascript:S3776 \(pull request #7\)\.\n/);
  assert.doesNotMatch(html + markdown, /…\./);

  const older = openNight(t);
  clockIn(older, '22:00');
  startJob(older, '22:10', { id: 'r', jobKind: 'renovate', title, function: null });
  mergeJob(older, '22:20', 'r', 7, []);
  const news = section((await print(older)).html, 'renovations');
  assert.match(news, /^Renovations The code outside any function in lib\/door\.js\. Fix openDoor\(\): .+ from 33 to… The ledger does not name the rule\. Merged in pull request #7\.$/);
});

test('the notice stays under its limit when the corrections are long, too', async (t) => {
  const night = nightOfRepairs(t);
  for (const [index, letter] of ['q', 'w', 'e'].entries()) {
    sendBack(night, 30 + index * 5, letter.repeat(150));
    finishJob(night, `22:${32 + index * 5}`, letter.repeat(150), 'needs-human', 'Too hard. '.repeat(30));
  }
  const { markdown } = await print(night);
  assert.ok(markdown.length <= 2000, `${markdown.length} characters`);
});

/** A made-up night for a human, with three jobs on its branch. */
function nightForHuman(t: TestContext, verdict: LogData | null): MadeUpNight {
  const night = openNight(t);
  clockIn(night, '22:00', { confirmsFixes: true, merge: 'human', branch: 'inside-job/night-3', into: 'main', openIssues: 9 });
  startJob(night, '22:10', { id: 'a', holes: [] });
  mergeJob(night, '22:15', 'a', 1, []);
  startJob(night, '22:20', { id: 'b', holes: [] });
  mergeJob(night, '22:25', 'b', 3, []);
  startJob(night, '22:30', { id: 'r', jobKind: 'renovate', title: 'Repair the door' });
  mergeJob(night, '22:35', 'r', 4, []);
  startJob(night, '22:40', { id: 'c' });
  finishJob(night, '22:45', 'c', 'needs-human', 'Too hard.');
  const pull = { number: 45, url: 'https://github.example/tiny-house/pull/45' };
  night.at('22:46', 'inspector', 'opened', { kind: 'night-pull-request', ...pull, jobs: ['a', 'b', 'r'], opened: true });
  if (verdict !== null) {
    const passed = { status: 'passed', issues: [], checksStatus: 'passed', mergeState: 'BLOCKED' };
    night.at('05:59', 'inspector', 'verdict', { kind: 'night-verdict', ...pull, head: 'abcdef1234567', ...passed, ...verdict });
  }
  night.at('06:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time', openIssues: 9 });
  return night;
}

test('a night for a human begins "Needs you" with its one pull request, and says once where the work is', async (t) => {
  const { html, markdown, bulletin } = await print(nightForHuman(t, {}));
  const needs = section(html, 'needs-you').replaceAll('&#39;', "'");
  assert.match(needs, /^Needs you Merge pull request 45 It holds 3 jobs: 2 alarms and 1 repair\. On its last commit, abcdef123, SonarQube's gate passed, and GitHub's checks passed\. Pull request #45\./);
  assert.ok(needs.indexOf('Merge pull request 45') < needs.indexOf('Too hard.'));
  const note = 'All this is on the branch of the night until you merge pull request 45.';
  for (const text of [html, markdown, bulletin]) assert.equal(text.split(note).length, 2);
  const confirmed = '1 repair is confirmed only after your merge, when SonarQube looks at the default branch.';
  for (const text of [section(html, 'renovations'), section(html, 'weather'), markdown, bulletin]) assert.ok(text.includes(confirmed), text);
  assert.match(section(html, 'renovations'), /None confirmed\./);
  assert.match(section(html, 'weather'), /No SonarQube fix is confirmed yet\..*9 open issues on the default branch, which does not have the night&#39;s work yet\./);
  assert.match(bulletin, /3 pull requests merged, with 0 SonarQube fixes among them\./);
});

const NOTICED = "places in the project's own code where Tirion says something is wrong, which nobody has confirmed";

test('what Tirion noticed comes before every other decision, and only its number leaves the list', async (t) => {
  const night = nightForHuman(t, {});
  const remark = { file: 'lib/door.js', function: 'openDoor', what: 'It never returns for a negative zebra.', code: 'openDoor(`-1`)' };
  for (const job of ['a', 'b']) night.at('22:50', 'locksmith', 'noticed', { kind: 'noticed', job, ...remark });
  const { html, markdown, bulletin, told } = await printAndTell(night);
  const needs = section(html, 'needs-you').replaceAll('&#39;', "'");
  assert.match(needs, /^Needs you Check the project's own code: openDoor\(\) in lib\/door\.js Tirion says: “It never returns for a negative zebra\.” Nobody has confirmed it\. 2 jobs met it\. To see it: openDoor\(`-1`\)\. It is nowhere else .+ Merge pull request 45/);
  assert.ok(html.includes('<code>openDoor(`-1`)</code>'));
  const lines = markdown.split('\n');
  const first = lines[lines.findIndex((line) => line.includes('**Needs you:**')) + 1] ?? '';
  assert.match(first, /negative zebra.+Nobody has confirmed it\. 2 jobs met it\. To see it: `` openDoor\(`-1`\) ``\. It is nowhere else/);
  assert.match(bulletin, /^Tirion says it met 1 problem in the project's own code; nobody has confirmed it\.$/m);
  assert.doesNotMatch(bulletin + JSON.stringify(told), /zebra|openDoor|door\.js/);
  assert.equal(told[NOTICED], 1);
  assert.ok(!(NOTICED in (await printAndTell(nightForHuman(t, {}))).told));
});

test('a hostile remark is escaped and shortened, notifies nobody, and leaves the notice under its limit', async (t) => {
  const night = nightForHuman(t, {});
  const evil = '</code><img src=x onerror="alert(1)"> @everyone <!channel> ``` *_`|'.repeat(50);
  for (const job of ['a', 'b', 'c', 'r']) {
    night.at('22:50', 'locksmith', 'noticed', { kind: 'noticed', job, what: evil, file: `${job}${evil}`, function: evil, code: evil });
  }
  const { html, markdown } = await print(night);
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(markdown, /<img|<\/|<!|@everyone/);
  assert.ok(section(html, 'needs-you').length < 6000);
  assert.ok(markdown.length <= 2000, `${markdown.length} characters`);
  assert.ok(markdown.trimEnd().split('\n').length < 15);
});

test('a pull request of the night that did not pass, or got no answer, is one to look at, with the reason', async (t) => {
  const cases: ReadonlyArray<readonly [LogData | null, RegExp]> = [
    [{ status: 'failed' }, /SonarQube's gate failed, and GitHub's checks passed\./],
    [{ issues: [{}, {}] }, /SonarQube's gate passed and it found 2 new issues, and GitHub's checks passed\./],
    [{ status: 'none', checksStatus: 'failed' }, /SonarQube gave no verdict in time, and GitHub's checks failed\./],
    [{ checksStatus: 'none' }, /and GitHub's checks gave no result in time\./],
    [{ checksStatus: 'none', mergeState: 'DIRTY' }, /and GitHub found a conflict with main\./],
    [null, /Nobody has asked SonarQube and GitHub about its last commit yet\./],
  ];
  for (const [verdict, reason] of cases) {
    const needs = section((await print(nightForHuman(t, verdict))).html, 'needs-you').replaceAll('&#39;', "'");
    assert.match(needs, /^Needs you Look at pull request 45 It holds 3 jobs/);
    assert.match(needs, reason);
  }
});

test('a pull request of the night that somebody has settled by now needs nobody, and the whole paper knows it', async (t) => {
  const cases = [
    {
      state: 'merged',
      note: 'You merged pull request 45 while the crew was still at work, so all this went into main.',
      repair: '1 repair is merged but unconfirmed: nobody has asked SonarQube about it since your merge.',
      issues: 'No SonarQube fix is confirmed yet. REPAIR SonarQube counted 9 open issues on the default branch when the night ended. Nobody has asked whether it had looked at your merge by then.',
      story: '0 SonarQube fixes are in, and 7 pull requests are merged.',
      told: ['in the default branch, where a human merged it', 'repairs that nobody has asked SonarQube about since a human merged the night'],
    },
    {
      state: 'closed',
      note: 'Somebody closed pull request 45 while the crew was still at work, so none of this is in main.',
      repair: '1 repair is not in the default branch, because the pull request of the night was closed, so SonarQube cannot confirm it.',
      issues: "No SonarQube fix is confirmed. REPAIR SonarQube counts 9 open issues on the default branch, which does not have the night's work.",
      story: '0 SonarQube fixes are in, and 4 pull requests are merged.',
      told: ['not in the default branch, because somebody closed its pull request', 'repairs that are not in the default branch'],
    },
  ] as const;
  for (const { state, note, repair, issues, story, told: [place, repairs] } of cases) {
    const night = nightForHuman(t, null);
    night.at('22:01', 'crew', 'knows one night', { kind: 'earlier-nights', nights: ['2026-12-21-1'], unreadable: [], totals: { closed: 0, fixes: 0, merged: 4 } });
    night.at('05:58', 'crew', 'settled', { kind: 'night-decided', number: 45, state });
    let told: EditorFacts = {};
    const edition = await print(night, (facts) => {
      told = facts;
      return Promise.reject(new Error('no copy'));
    });
    const html = edition.html.replaceAll('&#39;', "'");
    const { markdown, bulletin } = edition;
    assert.doesNotMatch(section(html, 'needs-you'), /pull request 45/);
    for (const text of [html, markdown, bulletin]) assert.equal(text.split(note).length, 2);
    for (const text of [section(html, 'renovations'), section(html, 'weather'), markdown, bulletin]) assert.ok(text.includes(repair), text);
    for (const text of [section(html, 'weather'), markdown]) assert.ok(text.includes(issues.replace('REPAIR', repair)), text);
    assert.ok(html.includes(story), html);
    assert.doesNotMatch(html + markdown + bulletin, /night's work yet|only after your merge|until you merge/);
    assert.deepEqual([told['where the work is'], told[repairs]], [place, 1]);
    assert.ok(!Object.keys(told).some((name) => name.includes('only after a human merges')));
  }
});

test('a job that the merged pull request of the night did not list is not said to be in the default branch', async (t) => {
  const night = nightForHuman(t, null);
  night.at('05:57', 'inspector', 'updated', { kind: 'night-pull-request', number: 45, jobs: ['a', 'b'], opened: false });
  night.at('05:58', 'crew', 'settled', { kind: 'night-decided', number: 45, state: 'merged' });
  const { html } = await print(night);
  assert.match(html, /so the jobs that it listed went into main\. The crew merged 1 more job into the branch of the night, and nobody has checked whether it is in main too\./);
  assert.doesNotMatch(html, /all this went into main/);
});

test('a night whose only repair was not enough shows no fix', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00', { confirmsFixes: true });
  startJob(night, '22:10', { id: 'r', jobKind: 'renovate' });
  mergeJob(night, '22:15', 'r', 1, []);
  night.at('22:16', 'inspector', 'asked', { kind: 'last-word', renovation: 'r', number: 1, gone: false });
  const { html, markdown } = await print(night);
  assert.match(section(html, 'renovations'), /None confirmed\./);
  assert.match(markdown, /\*\*Renovations:\*\* None confirmed\./);
  assert.match(section(html, 'weather'), /No SonarQube fix was merged\./);
});

test('jobs with nothing left to do have their own names in the strip', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  startJob(night, '22:10', { id: 'a' });
  night.at('22:11', 'burglar', 'caught', { kind: 'caught-by-now', job: 'a', key: 'a' });
  finishJob(night, '22:12', 'a', 'harmless');
  startJob(night, '22:20', { id: 'b', jobKind: 'renovate' });
  finishJob(night, '22:22', 'b', 'harmless');
  const { html } = await print(night);
  assert.match(stripText(html), /^2 jobs ran: 1 already caught and 1 no longer needed\./);
  assert.match(section(html, 'glance'), /1 job already caught 1 job no longer needed/);
  assert.doesNotMatch(html, /called harmless/i);
});

test('the page says when the later looks were', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  const files = ['a', 'b', 'c', 'd'].map((name) => `lib/${name}.js`);
  surveyFiles(night, ['22:01', '22:02'], files, [], 8);
  assert.doesNotMatch((await print(night)).html, /newest look/);
  surveyFiles(night, ['23:01', '23:02'], ['lib/a.js'], [{ key: 'late', file: 'lib/a.js' }]);
  const { html, markdown } = await print(night);
  assert.match(html, /<h2>Burglar finds every door shut, then gets in once on a later round<\/h2>/);
  for (const text of [html, markdown]) assert.match(text, /The crew looked again at lib\/a\.js at 23:02\./);
  files.slice(1).forEach((file, index) => surveyFiles(night, [`23:${index + 1}0`, `23:${index + 1}5`], [file], [], 2));
  assert.match((await print(night)).html, /The crew looked again at 4 files between 23:02 and 23:35\./);
});

test('the notice fits in a message and has under 15 lines, and the bulletin takes about 30 seconds', async () => {
  const { markdown, bulletin } = await sampleEdition();
  assert.ok(markdown.trimEnd().split('\n').length < 15);
  assert.ok(markdown.length <= 2_000, `${markdown.length} characters`);
  for (const part of ['Needs you', 'Police blotter', 'Renovations', 'Corrections', 'Weather', 'Shift notes', 'npm run audit']) {
    assert.ok(markdown.includes(part), part);
  }
  const words = bulletin.trim().split(/\s+/).length;
  assert.ok(words >= 60 && words <= 95, `${words} words`);
});

test('a night where nothing happened', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  night.at('06:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time' });
  const { html, bulletin } = await print(night);
  assert.match(html, /<h2>Quiet night: nobody tried a door<\/h2>/);
  assert.match(html, /<dd class="unknown">Not known\. No bug was planted/);
  assert.match(section(html, 'needs-you'), /Nothing\. Drink your coffee\.$/);
  assert.match(section(html, 'blotter'), /Nobody tried a door last night/);
  assert.match(section(html, 'corrections'), /Nothing went wrong/);
  assert.match(section(html, 'weather'), /No forecast/);
  assert.match(section(html, 'notes'), /At list pricesLeft out\. No Tirion session ran\./);
  assert.match(bulletin, /Nothing needs you\./);
});

test('a spending limit is in the shift notes and the chat message, and in the corrections when jobs were left', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  const why = 'the night has cost $5.10, and its limit is $5.00';
  night.at('02:14', 'crew', 'takes no new job', { kind: 'spending-limit', maxCostUsd: 5, costUsd: 5.1, why, jobsLeft: 1 });
  const nothingLeft = await print(night);
  assert.match(section(nothingLeft.html, 'notes'), /Spending limit\$5\.00, reached at 02:14/);
  assert.match(nothingLeft.markdown, /Shift notes:.*Spending limit: \$5\.00, reached at 02:14/);
  assert.match(section(nothingLeft.html, 'corrections'), /Nothing went wrong/);

  night.ledger.addJob({ id: 'a', kind: 'wire', title: 'Never begun', payload: {} });
  const { html, markdown } = await print(night);
  assert.match(section(html, 'corrections'), /The spending limit left 1 job undone: the night has cost \$5\.10, and its limit is \$5\.00\./);
  assert.match(markdown, /Corrections:.*The spending limit left 1 job undone/);
});

test('a limit that could not be kept without a price says so', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  night.at('02:14', 'crew', 'takes no new job', { kind: 'spending-limit', maxCostUsd: 5, costUsd: null, why: 'no price', jobsLeft: 0 });
  const { html } = await print(night);
  assert.match(section(html, 'notes'), /Spending limit\$5\.00, could not be kept without a price, so no new job began after 02:14/);
});

test('an empty ledger still makes a paper', async (t) => {
  const { html } = await print(openNight(t));
  assert.match(html, /Date not recorded/);
  assert.match(section(html, 'glance'), /Left out/);
});

test('a night where everything failed', async (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
  ['a', 'b', 'c'].forEach((key, index) => {
    const time = `22:${index + 1}0`;
    startJob(night, time, { id: key, holes: [key] });
    openPullRequest(night, time, key, index + 1);
    gate(night, time, key, index + 1, 'failed');
    finishJob(night, time, key, 'needs-human', `Reason ${key}.`);
  });
  restart(night, '22:40', 'crash', 'fit');
  night.at('22:50', 'crew', 'stopped', { kind: 'breaker', failures: 3 });
  night.at('22:51', 'crew', 'clocked out', { kind: 'clock-out', reason: 'breaker' });

  const { html, markdown } = await print(night);
  assert.match(html, /<h2>Burglar gets in 3 times; no alarm fitted yet<\/h2>/);
  assert.match(section(html, 'needs-you'), /Reason a\. .+Reason b\. .+Reason c\. /);
  assert.match(section(html, 'renovations'), /None merged/);
  assert.match(section(html, 'weather'), /Stormy\. Of 3 pull requests, SonarQube&#39;s gate failed on 3\./);
  const wrong = section(html, 'corrections');
  assert.match(wrong, /crashed once and was back at 22:40/);
  assert.match(wrong, /3 jobs in a row failed/);
  assert.match(wrong, /gave up on 3 jobs/);
  assert.match(markdown, /3 decisions/);
});

test('writing the report twice leaves the same three files and names the night to audit', async (t) => {
  const night = openNight(t);
  fillBusyNight(night);
  const directory = join(temporaryDirectory(t), "the crew's night");
  const first = await writeReport(night.ledger, directory);
  assert.deepEqual(await writeReport(night.ledger, directory), first);
  assert.deepEqual(readdirSync(directory).toSorted(), ['bulletin.txt', 'morning.html', 'morning.md']);
  assert.equal(readFileSync(join(directory, 'morning.html'), 'utf8'), first.html);
  assert.ok(first.markdown.includes(`npm run audit -- '${directory.replace("'", String.raw`'\''`)}'`));
  assert.doesNotMatch(first.html, /Sample edition/);
});

test('the page in docs/sample is up to date and says it is a sample', async () => {
  const { html } = await sampleEdition();
  assert.equal(readFileSync(SAMPLE_PAGE, 'utf8'), html, 'renew it with: node test/report/write-sample.ts');
  assert.match(html, /<body>\n<p class="sample">Sample edition\. Every event in it is made up/);
});
