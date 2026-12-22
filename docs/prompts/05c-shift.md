# Brief 5c: the shift, with a better order

I stopped your session, because its test run was stuck for good. Your files are as you left them. Read this before you go on; where it differs from brief 5, this one counts.

## 0. Finish `src/crew/job.ts`
I read it and have no change to ask for. The test that kills the crew in every step hangs, and the crew is not at fault: `town.ts` serves the stand-in SonarQube from the test's own process, and that test starts the crew with `spawnSync`, which blocks the process it is called from. The crew waits for a server that cannot answer, forever. The two bodies `gate` and `noVerdict` then repeat without a pause, because waits last no time in tests. Start the crew without blocking, or make the stand-in a program of its own like the other two. Give every test that starts a process a time limit, so that a hang fails instead of waiting. Then commit `job.ts` with its tests, and merge `main`: it now has the watchman, the audit and the newspaper.

## 1. SonarQube decides where the night starts
We measured the real target. It has 269 holes, which make about 80 wire jobs, and SonarQube reports about 13 issues. The functions that may be renovated hold 0, 2, 3, 13 and 13 holes. Four of those five are in `lib/parse.js`, which has 133 holes in all. With every wire job of a file before its first renovation, that file's first SonarQube fix would come after about 40 jobs, near dawn. So the order is now:

1. **Functions with a SonarQube issue that may be renovated**, fewest holes first. For each one: its wire jobs, then its renovation right after them. A function without holes is renovated at once.
2. **All other holes**, in the file with the fewest holes first.

- A renovation waits only for the holes in its own function. That replaces "inside one file, every wire job comes before any renovate job".
- After a merged renovation, plant the bugs of **that function** again, not those of the whole file: new code can have new holes. New holes there become wire jobs that go next. A second issue in the same function gets its job only after this look, with the bugs of the new code.
- The Scout may reorder the functions within 1 and the files within 2, and nothing else. Code checks that it did.
- A function's complexity is in SonarQube's own message ("from 26 to the 15 allowed"). An issue inside a function above 60 gets no renovation, whatever its rule is.
- The rest stays: at most four holes in a job, from one function; ids that planning twice gives again; one job at a time.

## 2. `findAgain` loses holes
Most jobs in `lib/parse.js` now run on a file that a renovation has shifted, so this matters. We added four lines at the top of the real files and looked for every hole again: `findAgain` lost 32 of 145 in `parse.js`, 6 of 66 in `scan.js` and 12 of 40 in the two small files. All of them are identical operators on one line, such as the two `&&` in `a && b && c`. Record the column in `WayIn`. A match at the same line of the function and the same column is the same bug; only when there is none, choose as you do now. Add a test in which nothing is lost when code above moves.

## 3. Joining the parts
- `writeReport(ledger, runDir, editor)` from `src/report/edition.ts` exists now. Call it at clock-out, also after the breaker and after a stop by signal.
- `docs/EVENTS.md` grew: `openIssues` in `clock-in` and `clock-out`, `tests` in `survey-started`, and `wait` is logged when the wait begins. `main` already counts the tests for the survey command; use the same code.
- Commands in `src/cli.ts` now return their exit code. The crew's are 0, 3 and anything else, as in brief 5.
- The watchman sets `INSIDE_JOB_RESTART_CAUSE=drill` for a crew that it starts after a drill, and nothing after a crash. Log `restart` on every boot after the first, with that cause.
- The watchman keeps `ledger.db` open all night, so the check for a second crew must not mean "nobody else has the file open".

## 4. Settings the rehearsal needs
A rehearsal runs two or three real jobs and stops. `--files lib/picomatch.js --hours 0.5` must do that without a special case: clock out in time, write the report, exit 0.

## Tests
The tests of brief 5 still stand. Add: the order above on a target with two files, a function with an issue and one without; a renovation that starts while other holes in its file are open; a wire job that finds its holes after a renovation moved them; new holes after a renovation going next.

## Done when
`npm run check` passes, and `node src/cli.ts night --hours 0.05` on the tiny target, with your stand-ins, runs the crew under the real watchman and ends with a report. Commit in steps. Tell me what you did not test.
