# Review of brief 2

This is strong work: the scratch copies, the processor limit that outlives a killed crew, and the clean environment for the target's code all stay as they are. `@babel/parser` 8.1.9 is now installed and committed, and all 57 tests pass with it. First merge `main` into this branch, then make these changes, with a test for each.

1. **A slow machine must not count as an alarm.** The time limit comes from one baseline at the start. When the computer slows down later in the night, a bug that nobody noticed can run past the limit and be recorded as `timed-out`, which counts as caught. So when a break-in runs past its limit, time the untouched tests again in the same copy. When they now take more than twice the baseline, use the new time as the baseline and try that break-in again. Record `timed-out` only when the tests are still about as fast as before.
2. **Log the survey from `survey()` itself**: `survey-started` and `survey-finished`, with the data that `docs/EVENTS.md` lists. When there is nothing left to try, log neither.
3. **`confirm(copy, waysIn, options)`** for the crew: tries the given bugs in a copy and returns each verdict without writing to the `breakins` table. The crew uses it before a job, to see that a hole is still there, and after a job, to prove that the new test catches it. It uses the same time rule as the survey.
4. **`findAgain(wayIn, text, suiteHash)`** in `mutate.ts`: finds the same bug in a newer version of its file, by function, kind, original and replacement, then by the nearest line. It returns undefined when no match or more than one equally good match is left.

Stay within `src/burglar`, `src/cli.ts` and their tests. Finish only when `npm run check` passes.
