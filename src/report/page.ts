import type { Copy } from './desk.ts';
import type { Hole, JobFacts, JobOutcome, Known, NightFacts, PullRequest } from './facts.ts';
import { Html, html } from './html.ts';
import { duration, figure, pullRequestName, webAddress } from './phrases.ts';
import type { Clock } from './phrases.ts';
import { nightStrip, OUTCOME_NAMES } from './strip.ts';
import { STYLE } from './style.ts';
import { bestBreakIns, corrections, decisions, escapeLine, placeOf, renovations, shiftNotes, weather } from './words.ts';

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
${lead(facts, copy)}
${needsYou(facts)}
</div>
${glance(facts, clock)}
${blotter(facts, clock)}
${renovationNews(facts)}
<div class="back">
${correctionNotes(facts, copy, clock)}
${weatherReport(facts)}
${notes(facts, clock)}
</div>
</main>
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

function lead({ bugs }: NightFacts, copy: Copy): Html {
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
</article>`;
}

function bigNumber(value: Known<number>): Html {
  return value.known ? html`<dd>${figure(value.value)}</dd>` : html`<dd class="unknown">Not known. ${value.why}</dd>`;
}

function needsYou(facts: NightFacts): Html {
  const waiting = decisions(facts);
  const items = waiting.map(
    ({ title, why, url, link }) => html`<li><strong>${title}</strong> ${why} ${linked(url, link)}.</li>
`,
  );
  return html`<section class="needs-you" aria-labelledby="needs-you">
<h2 id="needs-you">Needs you</h2>
${waiting.length === 0 ? html`<p>Nothing. Drink your coffee.</p>` : html`<ol>
${items}</ol>`}
</section>`;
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
  return html`<section aria-labelledby="glance">
<h2 id="glance">The night at a glance</h2>
${strip === undefined ? html`<p>Left out, because the ledger does not say when the shift began.</p>` : html`<figure>
${strip}
${legend(facts)}
</figure>`}
</section>`;
}

function legend({ jobs, waits }: NightFacts): Html {
  const outcomes = (Object.keys(OUTCOME_NAMES) as JobOutcome[]).filter((outcome) =>
    jobs.some((job) => job.outcome === outcome),
  );
  const entries = outcomes.map((outcome) => entry(outcome, `Job ${OUTCOME_NAMES[outcome]}`));
  if (waits.length > 0) entries.push(entry('wait', 'Waiting'));
  return html`<figcaption>${entries.length === 0 ? 'No job ran.' : entries}</figcaption>`;
}

function entry(kind: string, name: string): Html {
  return html`<span class="key"><span class="swatch ${kind}"></span>${name}</span> `;
}

function blotter(facts: NightFacts, clock: Clock): Html {
  const best = bestBreakIns(facts);
  const quiet = facts.bugs.planted === 0 ? 'Nobody tried a door last night.' : 'Every planted bug was caught in the act.';
  const items = best.map((hole, index) => blotterEntry(hole, index, clock));
  return html`<section aria-labelledby="blotter">
<h2 id="blotter">Police blotter</h2>
${best.length === 0 ? html`<p>${quiet}</p>` : html`<ul class="columns">
${items}</ul>`}
</section>`;
}

function blotterEntry(hole: Hole, index: number, clock: Clock): Html {
  const time = hole.foundAt === null ? 'Time not recorded' : clock.time(hole.foundAt);
  const suspect = html`Suspect swapped <code>${hole.original}</code> for <code>${hole.replacement}</code>`;
  return html`<li><strong>${time}.</strong> ${placeOf(hole)}${hole.function === null ? '' : `, in ${hole.function}`}. ${suspect} ${escapeLine(index)}. ${aftermath(hole, clock)}</li>
`;
}

function aftermath({ alarm, harmless }: Hole, clock: Clock): Html {
  if (alarm !== null) {
    const when = alarm.at === null ? '' : ` at ${clock.time(alarm.at)}`;
    return html`Alarm fitted${when}: the test that catches it is in ${linkTo(alarm.pullRequest)}.`;
  }
  return harmless === null ? html`No alarm fitted yet.` : html`No alarm fitted: Tirion says it changes nothing.`;
}

function renovationNews(facts: NightFacts): Html {
  const merged = renovations(facts);
  return html`<section aria-labelledby="renovations">
<h2 id="renovations">Renovations</h2>
${merged.length === 0 ? html`<p>None merged.</p>` : html`<ul class="columns">
${merged.map(renovation)}</ul>`}
</section>`;
}

function renovation({ title, file, issue, pullRequest }: JobFacts): Html {
  const rule = issue?.rule ?? null;
  const message = issue?.message ?? null;
  return html`<li><strong>${title}.</strong> ${file === null ? '' : `${file}. `}${rule === null ? 'The ledger does not name the rule.' : html`Rule <code>${rule}</code>.`} ${message === null ? '' : html`SonarQube had said: <q>${message}</q> `}Merged in ${linkTo(pullRequest)}.</li>
`;
}

function correctionNotes(facts: NightFacts, copy: Copy, clock: Clock): Html {
  return html`<section aria-labelledby="corrections">
<h2 id="corrections">Corrections</h2>
${corrections(facts, copy, clock).map((line) => html`<p>${line}</p>
`)}</section>`;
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
