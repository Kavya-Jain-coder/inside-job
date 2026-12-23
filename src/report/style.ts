/** The look of the paper. It uses the reader's own serif fonts and loads nothing. */
export const STYLE = `
:root {
  color-scheme: light dark;
  --paper: #f7f2e6;
  --ink: #1d1a16;
  --soft: #5f574a;
  --rule: #b9ae98;
  --band: #e4dac3;
  --red: #8f1d1d;
}
@media (prefers-color-scheme: dark) {
  :root { --paper: #191713; --ink: #ebe4d4; --soft: #b0a693; --rule: #574f42; --band: #3a3429; --red: #e0776c; }
}
* { box-sizing: border-box; }
body {
  max-width: 72rem;
  margin: 0 auto;
  padding: 1.25rem 1.25rem 2rem;
  background: var(--paper);
  color: var(--ink);
  font: 1.0625rem/1.5 "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif;
  overflow-wrap: break-word;
}
h1, h2, p, ul, ol, dl, dd, figure { margin: 0; padding: 0; }
h1, h2 { font-weight: 700; line-height: 1.1; text-wrap: balance; }
a { color: inherit; text-underline-offset: 0.15em; white-space: nowrap; }
code { font: 0.88em ui-monospace, Menlo, Consolas, monospace; }
.sample { margin-bottom: 1rem; padding: 0.4rem; border: 1px solid var(--ink); text-align: center; font-weight: 700; }
h1 {
  padding-bottom: 0.75rem;
  text-align: center;
  font-family: "Bodoni 72", Didot, "Bodoni MT", "Iowan Old Style", Georgia, serif;
  font-size: clamp(2.5rem, 10vw, 6.25rem);
  letter-spacing: -0.02em;
  line-height: 1;
}
.dateline {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0 1.5rem;
  padding: 0.35rem 0;
  border-top: 3px double var(--ink);
  border-bottom: 1px solid var(--ink);
  font-size: 0.9rem;
  list-style: none;
}
.front { display: grid; margin-bottom: 1.5rem; }
.lead { padding: 1.25rem 0; }
.lead h2 { font-size: clamp(1.9rem, 5.2vw, 3.4rem); }
.lead > p { max-width: 38em; margin-top: 0.75rem; font-size: 1.15rem; }
.numbers { display: grid; grid-template-columns: repeat(3, 1fr); margin-top: 1.25rem; }
.numbers > div { display: flex; flex-direction: column; padding: 0 0.75rem; border-left: 1px solid var(--rule); }
.numbers > div:first-child { padding-left: 0; border-left: 0; }
.numbers dt { order: 2; color: var(--soft); font-size: 0.95rem; line-height: 1.25; }
.numbers dd { font-size: clamp(2.5rem, 8vw, 4.5rem); font-variant-numeric: lining-nums; line-height: 1; }
.numbers dd.unknown { padding-bottom: 0.5rem; font-size: 0.95rem; line-height: 1.35; }
.lead > .later { font-size: 0.95rem; color: var(--soft); }
.needs-you { padding: 1.25rem 0 1.4rem; border-top: 3px solid var(--red); }
.needs-you h2, .needs-you a, .needs-you li::marker { color: var(--red); }
.needs-you h2 { font-size: 1.6rem; }
.needs-you ol { padding-left: 1.2em; }
.needs-you li, .needs-you p { margin-top: 0.6rem; }
section { padding: 0.9rem 0 1.4rem; border-top: 1px solid var(--ink); }
section > h2 { margin-bottom: 0.5rem; font-size: 1.35rem; }
section p + p { margin-top: 0.5rem; }
.columns { columns: 19rem; column-gap: 2.5rem; column-rule: 1px solid var(--rule); list-style: none; }
.columns li { margin-bottom: 0.8rem; break-inside: avoid; }
figure { padding: 0.25rem 1.1rem 0; }
.strip { display: block; overflow: visible; }
.strip text { fill: var(--ink); font-size: 12px; }
.strip .late { text-anchor: end; }
.strip .hour { fill: var(--soft); text-anchor: middle; }
.strip .axis, .strip .mark { stroke: var(--ink); }
.strip .mark { stroke-dasharray: 3 2; }
.strip rect { stroke: var(--paper); }
.strip.crowded rect { stroke-width: 0.5px; }
.strip .merged { fill: var(--ink); }
.strip .needs-human { fill: var(--red); }
.strip .harmless { fill: var(--soft); }
.strip .caught { fill: var(--rule); }
.strip .moot { fill: var(--paper); stroke: var(--soft); stroke-dasharray: 3 2; }
.strip .unfinished, .strip.crowded .unfinished { fill: var(--paper); stroke: var(--ink); stroke-width: 1px; }
.strip .wait { fill: var(--band); }
figcaption { margin-top: 0.5rem; color: var(--soft); font-size: 0.9rem; }
.key { display: inline-block; margin-right: 1.25rem; }
.swatch { display: inline-block; width: 1.1em; height: 0.8em; margin-right: 0.4em; border: 1px solid transparent; }
.swatch.merged { background: var(--ink); }
.swatch.needs-human { height: 0.45em; background: var(--red); }
.swatch.harmless { background: var(--soft); }
.swatch.caught { background: var(--rule); }
.swatch.moot { border: 1px dashed var(--soft); }
.swatch.unfinished { border-color: var(--ink); }
.swatch.wait { background: var(--band); }
.more { margin-top: 0.6rem; }
.more-needs-you ol { padding-left: 1.6em; }
.more-needs-you li { margin-top: 0.5rem; }
summary { cursor: pointer; }
details h3 { margin: 0.9rem 0 0.2rem; font-size: 1rem; break-after: avoid; }
details ul { padding-left: 1.2em; }
.back { display: grid; }
table { width: 100%; border-collapse: collapse; font-size: 0.92rem; }
th, td { padding: 0.2rem 0; border-bottom: 1px solid var(--rule); font-weight: 400; text-align: left; vertical-align: top; }
td { padding-left: 1rem; text-align: right; }
footer { padding-top: 0.6rem; border-top: 3px double var(--ink); font-size: 0.9rem; }
@media (min-width: 52rem) {
  /* Needs you is the tallest part after a busy night, so the strip fills the space under the lead. */
  .front { grid-template: auto 1fr / minmax(0, 2fr) minmax(0, 1fr); }
  .needs-you { grid-area: 1 / 2 / span 2; }
  .glance { margin-right: 2rem; }
  .lead { padding-right: 2rem; }
  .needs-you { margin-top: 1.25rem; padding: 0.6rem 0 0 1.5rem; border-top: 0; border-left: 3px solid var(--red); }
  .back { grid-template-columns: repeat(3, 1fr); }
  .back section { padding-right: 1.5rem; padding-left: 1.5rem; border-left: 1px solid var(--rule); }
  .back section:first-child { padding-left: 0; border-left: 0; }
  .back section:last-child { padding-right: 0; }
}
@media print {
  :root { color-scheme: light; --paper: #fff; --ink: #000; --soft: #444; --rule: #999; --band: #ddd; --red: #8f1d1d; }
  @page { margin: 14mm; }
  body { max-width: none; padding: 0; font-size: 10pt; }
  .swatch { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  h2 { break-after: avoid; }
  figure, table { break-inside: avoid; }
  /* Paper cannot be unfolded. */
  details::details-content { display: block; height: auto; content-visibility: visible; }
}
`;
