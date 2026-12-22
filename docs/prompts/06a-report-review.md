# Review of brief 6a

The page is excellent: it reads like a newspaper, the corrections are honest, and it says what it does not know. Your three gaps in the event contract were right, and `docs/EVENTS.md` on `main` now closes them. First merge `main` into this branch, then make these changes, with tests.

1. **A real night is ten times bigger than the sample.** A survey of all of picomatch planted 1,224 bugs and missed 269, which makes about 80 jobs of five minutes. Every section has to stay readable at that size, and `Needs you` most of all, because it is the reason to open the page.
   - `Needs you` shows at most five entries, the ones that block something first, and then `and 3 more below` with a link.
   - The bugs that Tirion called harmless become one entry, such as `Check 41 bugs that Tirion calls harmless`. It links to a section near the end that lists them by function, each with its place, the change and the reason, folded in a `details` element.
   - The blotter prefers break-ins that now have an alarm, and takes one from each function before it takes a second from any.
   - `Renovations` shows at most six and then the number that is left.
   - The strip stays legible with 80 bars side by side, and its text alternative sums them up instead of listing them.
2. **Use the new facts.** `proof` now has `caughtBy`, so an alarm entry can name its test. `survey-started` has `tests`, so the suspect can walk past `1,998 tests`. `clock-in` and `clock-out` have `openIssues`, so the weather can say how SonarQube's total changed. Each may be missing in an older ledger, and then your present wording is right.
3. **`Missed now` comes from the latest evidence.** When the crew surveyed a file again later in the night, its newest verdicts count, and the page says when that second look was.
4. In `survey()` in `src/burglar/breakin.ts`, add `tests` to `survey-started`: the number of tests that the target's own runner reports in the baseline run, or null when its output does not say. Mocha, `node:test`, Jest and Vitest are enough.
5. Make the sample a big night of this size, still made up and still labelled.

Stay within `src/report`, `test/report`, `docs/sample`, `src/burglar/breakin.ts` and its test. Finish only when `npm run check` passes.
