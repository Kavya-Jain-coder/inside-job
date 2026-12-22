import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { onlyKnownNumbers } from '../../src/report/desk.ts';
import type { Editor, EditorFacts } from '../../src/report/desk.ts';
import { buildEdition, writeReport } from '../../src/report/edition.ts';
import type { Edition } from '../../src/report/edition.ts';
import { nightFacts } from '../../src/report/facts.ts';
import { temporaryDirectory } from '../helpers.ts';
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
      paragraphs: ['The crew planted 150 bugs. It also saved 4,321 kittens. Nobody was hurt.'],
    });
  const { html, markdown } = await print(night, editor);
  assert.match(html, /<h2>Doors rattled in 9 places<\/h2>/);
  assert.match(html, /<p>The crew planted 150 bugs\. The crew planted 150 small bugs \(46 .+ go unnoticed\. Nobody was hurt\.<\/p>/);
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

test('the page has every part of the paper, in order', async () => {
  const { html } = await sampleEdition();
  const parts = [
    'Sample edition', 'The Morning After</h1>', 'Wednesday 23 December 2026', 'No. 3', 'alone for 8 h', 'Price: one coffee',
    'Burglar gets in 9 times', 'Bugs planted', 'Missed before the night', 'Missed now', '>Needs you<',
    '>The night at a glance<', '>Police blotter<', '>Renovations<', '>Corrections<', '>Weather<', '>Shift notes<',
    'npm run audit',
  ];
  const places = parts.map((part) => html.indexOf(part, html.indexOf('<body>')));
  assert.ok(places.every((place) => place >= 0), `missing: ${parts.filter((_, index) => places[index] === -1).join()}`);
  assert.deepEqual(places, places.toSorted((a, b) => a - b));
  assert.match(section(html, 'blotter'), /22:03\. lib\/door\.js, line 12, .+ swapped &lt; for &lt;= .+ Alarm fitted at 23:09/);
  assert.equal(section(html, 'blotter').match(/Suspect/g)?.length, 8);
  assert.match(section(html, 'renovations'), /javascript:S3776/);
});

test('the strip tells the same facts in words', async () => {
  const { html } = await sampleEdition();
  const words = /<desc[^>]*>([^<]*)<\/desc>/.exec(html)?.[1] ?? '';
  assert.match(words, /03:52 to 05:01: Catch 2 bugs the tests missed in oilHinge\(\), left to you\./);
  assert.match(words, /23:30: drill\. 03:12: crash\. 01:47: a wait of 48 min \(quota\)\./);
  assert.equal(html.match(/<rect class="(?:merged|needs-human|unfinished)"/g)?.length, 7);
});

test('the notice has under 15 lines and the bulletin takes about 30 seconds', async () => {
  const { markdown, bulletin } = await sampleEdition();
  assert.ok(markdown.trimEnd().split('\n').length < 15);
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
