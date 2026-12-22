/** A bug that the tests of `examples/tiny-house` miss, by the code it leaves behind, and a check that catches it. */
const CHECKS: ReadonlyArray<Readonly<{ bug: string; call: string; result: number | boolean }>> = [
  { bug: 'guests >= 2', call: 'priceOfStay(1, 2, 3)', result: 80 },
  { bug: 'guests > 3', call: 'priceOfStay(1, 3, 3)', result: 95 },
  { bug: 'month > 6', call: 'priceOfStay(1, 1, 6)', result: 110 },
  { bug: 'month >= 7', call: 'priceOfStay(1, 1, 6)', result: 110 },
  { bug: 'month < 8', call: 'priceOfStay(1, 1, 8)', result: 110 },
  { bug: 'month <= 9', call: 'priceOfStay(1, 1, 9)', result: 80 },
  { bug: 'nights > 7', call: 'priceOfStay(7, 1, 3)', result: 490 },
  { bug: 'nights >= 8', call: 'priceOfStay(7, 1, 3)', result: 490 },
  { bug: 'guests < 4', call: 'canStay(4, 0)', result: true },
  { bug: 'guests <= 5', call: 'canStay(5, 0)', result: false },
  { bug: 'pets <= 2', call: 'canStay(1, 2)', result: false },
  { bug: 'pets < 3', call: 'canStay(1, 2)', result: false },
];

/** Adds one test for each bug in its task to the alarm file, and answers in the way that Tirion is asked to. */
export const STAND_IN_TIRION = `#!${process.execPath}
// A stand-in for Tirion. It calls no model, and it knows examples/tiny-house only.
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('ask')) {
  process.stderr.write('stand-in tirion: no answer');
  process.exit(1);
}
const task = fs.readFileSync(0, 'utf8');
const alarm = /The only file you may write:\\n<[^>]+>\\n(.+)\\n/.exec(task)[1];
const bugs = [...task.matchAll(/^Bug (\\d+) of \\d+:\\n[\\s\\S]*?with the bug:\\n(.*)/gm)].map(([, bug, code]) => ({
  bug: Number(bug),
  check: ${JSON.stringify(CHECKS)}.find((check) => code.includes(check.bug)),
}));

const nameOf = ({ call, result }) => call + ' is ' + result;
const HEAD = [
  "import assert from 'node:assert/strict';",
  "import { test } from 'node:test';",
  "import * as house from '../lib/house.js';",
  '',
].join('\\n');
let text = fs.existsSync(alarm) ? fs.readFileSync(alarm, 'utf8') : '';
if (!text.includes(HEAD)) text += HEAD;
for (const { check } of bugs) {
  if (check === undefined || text.includes(nameOf(check))) continue;
  text += "\\ntest('" + nameOf(check) + "', () => {\\n  assert.equal(house." + check.call + ', ' + check.result + ');\\n});\\n';
}
fs.writeFileSync(alarm, text);

const verdicts = bugs.map(({ bug, check }) => ({
  bug,
  test: check === undefined ? null : nameOf(check),
  harmless: check === undefined ? 'The stand-in for Tirion knows no test for this bug.' : null,
}));
const answer = 'stand-in tirion: done\\n\\n\`\`\`json\\n' + JSON.stringify(verdicts) + '\\n\`\`\`\\n';
fs.writeFileSync(args[args.indexOf('--result-file') + 1], JSON.stringify({ final_text: answer }));
process.stdout.write(answer);
`;
