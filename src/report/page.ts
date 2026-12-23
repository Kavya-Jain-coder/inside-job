import { changeInWords } from '../burglar/words.ts';
import type { Copy } from './desk.ts';
import { HARMLESS_SECTION, REFUSED_SECTION, decisions, harmlessByFunction, refusals } from './decisions.ts';
import type { Decision, HarmlessGroup, Refusal } from './decisions.ts';
import type { Hole, JobFacts, Known, NightFacts, PullRequest } from './facts.ts';
import { Html, html } from './html.ts';
import { clip, count, duration, figure, pullRequestName, sentence, webAddress } from './phrases.ts';
import type { Clock } from './phrases.ts';
import { nightStrip, OUTCOME_NAMES, outcomeCounts } from './strip.ts';
import { STYLE } from './style.ts';
import {
  bestBreakIns,
  branchNote,
  complaintOf,
  corrections,
  escapeLine,
  harmlessNote,
  laterLookNote,
  noFixes,
  placeOf,
  quietBlotter,
  renovations,
  shiftNotes,
  siteOf,
  storySoFar,
  unconfirmedNote,
  waitingSince,
  wasDoubted,
  weather,
} from './words.ts';

const MOST_DECISIONS = 5;
const MOST_RENOVATIONS = 6;
const LONGEST_CODE = 60;
const LONGEST_TEXT = 200;
/** One or two sentences, with what a human would have to decide at the end. */
const LONGEST_REFUSAL = 500;

export type PageParts = Readonly<{
  facts: NightFacts;
  copy: Copy;
  clock: Clock;
  /** The command that checks the page against GitHub and SonarQube. */
  auditCommand: string;
  /** Set only for an edition with made-up events. */
  sample: string | null;
}>;

/** The front page. It loads nothing and runs nothing, and its policy tells the browser to keep it so. */
export function frontPage(parts: PageParts): string {
  const { facts, copy, clock, auditCommand, sample } = parts;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>The Morning After: ${copy.headline}</title>
<style>${new Html(STYLE)}</style>
</head>
<body>
${sample === null ? null : html`<p class="sample">${sample}</p>
`}${masthead(facts, clock)}
<main>
<div class="front">
${lead(facts, copy, clock)}
${needsYou(facts, clock)}
${glance(facts, clock)}
</div>
${blotter(facts, clock)}
${renovationNews(facts)}
<div class="back">
${correctionNotes(facts, copy, clock)}
${weatherReport(facts)}
${notes(facts, clock)}
</div>
${moreNeedsYou(facts, clock)}${harmlessList(facts, clock)}${refusedList(facts, clock)}</main>
<footer><p>Check this page against GitHub and SonarQube: <code>${auditCommand}</code></p></footer>
</body>
</html>
`.markup;
}

function masthead({ edition, shift, unattendedMs }: NightFacts, clock: Clock): Html {
  const hours = unattendedMs.known ? `The crew worked alone for ${duration(unattendedMs.value)}` : unattendedMs.why;
  return html`<header>
<h1>The Morning After</h1>
<ul class="dateline">
<li>${shift.endedAt === null ? 'Date not recorded' : clock.date(shift.endedAt)}</li>
<li>${edition.known ? `No. ${edition.value}` : 'Number not recorded'}</li>
<li>${hours}</li>
<li>Price: one coffee</li>
</ul>
</header>`;
}

function lead(facts: NightFacts, copy: Copy, clock: Clock): Html {
  const { bugs } = facts;
  const notes = [harmlessNote(facts), laterLookNote(facts, clock), storySoFar(facts), branchNote(facts)].filter((note) => note !== null);
  const underNumbers = notes.map((note) => html`<p class="later">${note}</p>
`);
  const numbers: ReadonlyArray<readonly [string, Known<number>]> = [
    ['Bugs planted', { known: true, value: bugs.planted }],
    ['Missed before the night', bugs.missedBefore],
    ['Missed now', bugs.missedNow],
  ];
  return html`<article class="lead">
<h2>${copy.headline}</h2>
<p>${copy.sentences.join(' ')}</p>
<dl class="numbers">
${numbers.map(([name, value]) => html`<div><dt>${name}</dt>${bigNumber(value)}</div>
`)}</dl>
${underNumbers}</article>`;
}

function bigNumber(value: Known<number>): Html {
  return value.known ? html`<dd>${figure(value.value)}</dd>` : html`<dd class="unknown">Not known. ${value.why}</dd>`;
}

function needsYou(facts: NightFacts, clock: Clock): Html {
  const waiting = decisions(facts);
  const more = waiting.length - MOST_DECISIONS;
  const moreBelow = more <= 0 ? null : html`<p><a href="#more-needs-you">and ${figure(more)} more below</a></p>
`;
  return html`<section class="needs-you" aria-labelledby="needs-you">
<h2 id="needs-you">Needs you</h2>
${waiting.length === 0 ? html`<p>Nothing. Drink your coffee.</p>` : html`<ol>
${waiting.slice(0, MOST_DECISIONS).map((decision) => decisionEntry(decision, clock))}</ol>`}
${moreBelow}</section>`;
}

function decisionEntry({ title, why, code: evidence, holdsUp, url, link, section, since }: Decision, clock: Clock): Html {
  const where = section === null ? linked(url, link) : html`<a href="#${section}">The list is below</a>`;
  const consequence = holdsUp === null ? '' : `${holdsUp} `;
  const shown = evidence === undefined ? null : html`To see it: <code>${evidence}</code>. `;
  return html`<li><strong>${title}</strong> ${waitingSince({ since }, clock)}${why} ${shown}${consequence}${where}.</li>
`;
}

/** The decisions that did not fit at the top. */
function moreNeedsYou(facts: NightFacts, clock: Clock): Html | null {
  const rest = decisions(facts).slice(MOST_DECISIONS);
  if (rest.length === 0) return null;
  return html`<section class="more-needs-you" aria-labelledby="more-needs-you">
<h2 id="more-needs-you">More that needs you</h2>
<ol start="${MOST_DECISIONS + 1}">
${rest.map((decision) => decisionEntry(decision, clock))}</ol>
</section>
`;
}

function harmlessList(facts: NightFacts, clock: Clock): Html | null {
  const groups = harmlessByFunction(facts);
  if (groups.length === 0) return null;
  const bugs = groups.reduce((sum, group) => sum + group.holes.length, 0);
  return html`<section aria-labelledby="${HARMLESS_SECTION}">
<h2 id="${HARMLESS_SECTION}">Called harmless</h2>
<p>Tirion says these planted bugs change nothing, so they got no alarm. Nobody has confirmed it yet. Each line number is from the survey that found the bug.</p>
<details>
<summary>${count(bugs, 'bug')} in ${count(groups.length, 'function')}</summary>
${groups.map((group) => harmlessGroup(group, clock))}</details>
</section>
`;
}

function harmlessGroup({ file, name, holes }: HarmlessGroup, clock: Clock): Html {
  return html`<h3>${name} in ${file}</h3>
<ul>
${holes.map((hole) => harmlessEntry(hole, clock))}</ul>
`;
}

function harmlessEntry({ line, harmless, opinions, harmlessSince, ...change }: Hole, clock: Clock): Html {
  const twice = opinions > 1 ? 'Said twice. ' : '';
  const since = harmlessSince === null ? '' : ` Known since ${clock.date(harmlessSince)}.`;
  return html`<li>Line ${line}: ${changeOf(change)}. ${twice}${clip(harmless ?? '', LONGEST_TEXT)}${since}</li>
`;
}

function refusedList(facts: NightFacts, clock: Clock): Html | null {
  const refused = refusals(facts);
  if (refused.length === 0) return null;
  const [these, them] = refused.length === 1 ? ['this SonarQube issue', 'it'] : ['these SonarQube issues', 'them'];
  return html`<section aria-labelledby="${REFUSED_SECTION}">
<h2 id="${REFUSED_SECTION}">Cannot be fixed here</h2>
<p>Tirion says it cannot fix ${these} within the rules of its task, so it changed nothing. The crew does not try ${them} again until the code there changes.</p>
<details>
<summary>${count(refused.length, 'issue')}</summary>
<ul>
${refused.map((refusal) => refusedEntry(refusal, clock))}</ul>
</details>
</section>
`;
}

function refusedEntry({ place, rule, reason, since }: Refusal, clock: Clock): Html {
  const known = since === null ? '' : ` Known since ${clock.date(since)}.`;
  const why = clip(reason ?? 'The ledger does not give the reason.', LONGEST_REFUSAL);
  return html`<li>${place}. ${brokenRule(rule)} ${why}${known}</li>
`;
}

function brokenRule(rule: string | null): Html {
  return rule === null ? html`The ledger does not name the rule.` : html`Rule <code>${rule}</code>.`;
}

type Change = Pick<Hole, 'original' | 'replacement'>;

function changeOf(change: Change): Html {
  const { before, after, newCode } = changeInWords(change);
  return html`${before}${code(change.original)}${after}${newCode === null ? null : code(newCode)}`;
}

function code(text: string): Html {
  return html`<code>${clip(text, LONGEST_CODE)}</code>`;
}

function linked(url: string | null, text: string): Html {
  return url === null ? html`${text}` : html`<a href="${url}" rel="noreferrer">${text}</a>`;
}

function linkTo(pullRequest: PullRequest | null): Html {
  if (pullRequest === null) return html`a pull request the ledger does not name`;
  return linked(webAddress(pullRequest.url), pullRequestName(pullRequest));
}

function glance(facts: NightFacts, clock: Clock): Html {
  const strip = nightStrip(facts, clock);
  return html`<section class="glance" aria-labelledby="glance">
<h2 id="glance">The night at a glance</h2>
${strip === undefined ? html`<p>Left out, because the ledger does not say when the shift began.</p>` : html`<figure>
${strip}
${legend(facts)}
</figure>`}
</section>`;
}

function legend(facts: NightFacts): Html {
  const entries = outcomeCounts(facts).map(({ outcome, jobs }) => entry(outcome, `${count(jobs, 'job')} ${OUTCOME_NAMES[outcome]}`));
  if (facts.waits.length + facts.rests.length > 0) entries.push(entry('wait', facts.rests.length === 0 ? 'Waiting' : 'Waiting or resting'));
  return html`<figcaption>${entries.length === 0 ? 'No job ran.' : entries}</figcaption>`;
}

function entry(kind: string, name: string): Html {
  return html`<span class="key"><span class="swatch ${kind}"></span>${name}</span> `;
}

function blotter(facts: NightFacts, clock: Clock): Html {
  const best = bestBreakIns(facts);
  const items = best.map((hole, index) => blotterEntry(hole, index, clock));
  return html`<section aria-labelledby="blotter">
<h2 id="blotter">Police blotter</h2>
${best.length === 0 ? html`<p>${quietBlotter(facts)}</p>` : html`<ul class="columns">
${items}</ul>`}
</section>`;
}

function blotterEntry(hole: Hole, index: number, clock: Clock): Html {
  const time = hole.foundAt === null ? 'Time not recorded' : clock.time(hole.foundAt);
  const room = hole.function === null ? '' : `, in ${hole.function}`;
  return html`<li><strong>${time}.</strong> ${placeOf(hole)}${room}. Suspect ${deedOf(hole)} ${escapeLine(index, hole.tests)}. ${aftermath(hole, clock)}</li>
`;
}

function deedOf(hole: Hole): Html {
  switch (changeInWords(hole).kind) {
    case 'left-out':
      return html`left out ${code(hole.original)}`;
    case 'turned-round':
      return html`turned round the condition ${code(hole.original)}`;
    case 'replaced':
      return html`swapped ${code(hole.original)} for ${code(hole.replacement)}`;
  }
}

function aftermath(hole: Hole, clock: Clock): Html {
  const { alarm, caughtByNow, harmless } = hole;
  if (alarm !== null) {
    const time = alarm.at === null ? '' : ` at ${clock.time(alarm.at)}`;
    const doubt = wasDoubted(hole) ? ', after a second opinion on a first “harmless”' : '';
    const when = `${time}${doubt}`;
    if (alarm.test === null) return html`Alarm fitted${when}: the test that catches it is in ${linkTo(alarm.pullRequest)}.`;
    return html`Alarm fitted${when}: caught by <q>${clip(alarm.test, LONGEST_TEXT)}</q> in ${linkTo(alarm.pullRequest)}.`;
  }
  if (caughtByNow !== null) {
    const { at, file, pullRequest } = caughtByNow;
    const since = html`Caught by now, as a check at ${clock.time(at)} showed`;
    if (file !== null) return html`${since}: ${code(file)} sets off an alarm for this one too.`;
    if (pullRequest !== null) return html`${since}: the alarm from ${linkTo(pullRequest)} works for this one too.`;
    return html`${since}. The ledger does not say which alarm did it.`;
  }
  return harmless === null ? html`No alarm fitted yet.` : html`No alarm fitted: Tirion says it changes nothing.`;
}

function renovationNews(facts: NightFacts): Html {
  const merged = renovations(facts);
  const more = merged.length - MOST_RENOVATIONS;
  const moreFixes = more <= 0 ? null : html`<p class="more">and ${count(more, 'more fix', 'more fixes')}.</p>
`;
  const note = unconfirmedNote(facts);
  const notConfirmed = note === '' ? null : html`<p class="more">${note}</p>
`;
  return html`<section aria-labelledby="renovations">
<h2 id="renovations">Renovations</h2>
${merged.length === 0 ? html`<p>${noFixes(facts)}.</p>` : html`<ul class="columns">
${merged.slice(0, MOST_RENOVATIONS).map(renovation)}</ul>`}
${moreFixes}${notConfirmed}</section>`;
}

function renovation(job: JobFacts): Html {
  const { text, isQuote } = complaintOf(job);
  const words = clip(text, LONGEST_TEXT);
  const complaint = isQuote ? html`SonarQube had said: <q>${words}</q>` : html`${sentence(words)}`;
  const tries = job.tries === 1 ? '' : ` after ${count(job.tries, 'try', 'tries')}`;
  const confirmed = job.lastWord === 'gone' ? ' SonarQube no longer reports the issue.' : '';
  return html`<li><strong>${siteOf(job)}.</strong> ${complaint} ${brokenRule(job.issue?.rule ?? null)} Merged in ${linkTo(job.pullRequest)}${tries}.${confirmed}</li>
`;
}

function correctionNotes(facts: NightFacts, copy: Copy, clock: Clock): Html {
  const lines = corrections(facts, copy, clock).map((line) => html`<p>${line}</p>
`);
  return html`<section aria-labelledby="corrections">
<h2 id="corrections">Corrections</h2>
${lines}</section>`;
}

function weatherReport(facts: NightFacts): Html {
  const { outlook, gate, issues } = weather(facts);
  return html`<section aria-labelledby="weather">
<h2 id="weather">Weather</h2>
<p><strong>${outlook}.</strong> ${gate}</p>
<p>${issues}</p>
</section>`;
}

function notes(facts: NightFacts, clock: Clock): Html {
  return html`<section aria-labelledby="notes">
<h2 id="notes">Shift notes</h2>
<table>
${shiftNotes(facts, clock).map(({ name, value }) => html`<tr><th scope="row">${name}</th><td>${value}</td></tr>
`)}</table>
</section>`;
}
