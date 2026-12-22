# Review of the shift

I read all of `shift.ts`, `plan.ts` and `lease.ts`. The order of the night, the leases and the way a crew comes back are right, and the comments explain the parts that are not obvious. Four changes before the first real night.

## 1. Rest instead of giving up
Three failed jobs in a row end the night today. If SonarQube is down at 2 a.m., the crew goes home although everything works again at 3. Make the breaker close again:
- After three failures in a row, log `breaker` with `failures` and `ms`, rest for 30 minutes, and then try the next job. If that one fails too, rest twice as long as the last time. A job that ends as `merged` or `harmless` closes the breaker, and the next rest is 30 minutes again.
- A rest never goes past the end of the shift, and a crew that is restarted during a rest finishes that rest, not a new one.
- The shift now always ends at its time. Its reason is `breaker` only when it ended during a rest. Exit code 3 stays for bad settings and a second crew.
- The report says when the crew rested, for how long, and what the failures had in common.

## 2. The last look
The night has to be measured with the yardstick it started with. When no job is left, or when just enough time is left, survey every file of the night once more on the current code, with the same events as the first survey. How long that takes is in the ledger; allow ten minutes more than the first one took. "Missed now" in the report then comes from this look.
- Holes in it that nobody called harmless and that no job has failed on become jobs, when there is time for them. There is no third look.
- Start no job that would push the last look past the end of the shift. A job takes as long as the slowest merged job so far.

## 3. A second opinion
That a bug is harmless is the one claim of the night that nothing checks. When the other jobs are done, and before the last look, every harmless bug gets one more job, with up to four bugs from one function:
- The task quotes the first reason and asks the Locksmith to prove it wrong: look for an input for which the two versions behave differently, and write the test that shows it.
- If it finds one, the job goes the normal way and is merged. If not, the bug is logged as `harmless` again, with the new reason and `opinion: 2`, and the job ends as `harmless`.
- `INSIDE_JOB_SECOND_MODEL` (`--second-model`) names a stronger model for these jobs. Without it, the same model is asked again.
- In the report, the entry for harmless bugs says how many were called harmless twice, and a hole that the second opinion closed is worth a line in the blotter.

## 4. A setting
`INSIDE_JOB_HOLES_PER_JOB` (`--holes-per-job`), from 1 to 10, 4 by default.

## 5. From your own list
- **"Missed now" after a second look.** You found that new holes in a renovated function are left out of it. Fix `src/report/facts.ts`: a look at one function replaces what was known about that function, and nothing else.
- **A power cut inside a git command** can leave lock files. The judges may really pull the plug. On every boot, after the crew holds its own lock, remove git lock files that an earlier boot left in the crew's own clone and workbenches, never anywhere else.
- Test a kill during the second look, one while the report is being written, and a lost connection at clock-in. Test the rule "never ten minutes without a log line" on a mocked clock.

Update `docs/EVENTS.md` with whatever you add or change in the events.

## Tests
A breaker that rests, tries again and closes; one that is still open at the end; a restart in the middle of a rest; a last look that finds a lost hole and closes it; a shift that is too short for a last look; a second opinion that proves the first one wrong, and one that agrees.

## Done when
`npm run check` passes. Tell me what you did not test.
