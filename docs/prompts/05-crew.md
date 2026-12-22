# Brief 5: the crew on Omega

Read `AGENTS.md`, `docs/PLAN.md`, `docs/EVENTS.md` and `docs/omega-notes.md` first. Join the parts into a crew that runs all night. The notes hold the Omega calls we have already run; read the `.d.ts` files of `@future-agi/omega-core` for any other API. Log exactly the events in `docs/EVENTS.md`, because the report and the audit are built against them.

## The thinking part
`src/crew/model.ts` and `src/crew/agents.ts` come from brief 5a. Use its `createThinkers`.

## `src/crew/job.ts`
One Omega workflow per job, one step per role:
`case` (Burglar confirms the holes on today's code), `fit` (Locksmith), `prove` (green on the real code, red on each bug), `renovate` and `prove-again` (only for jobs with a SonarQube issue), `open` (pull request with the proof table), `gate` (wait for SonarQube and for GitHub's own checks; when the gate fails, the pull request adds an issue, or a check fails, the Inspector's note goes back to Tirion), `merge`, `close`.
- Save every `workflow.checkpointed` event to the ledger, and resume with `AgentWorkflowRunner.resume`.
- `case` confirms every hole with `confirm` on the current code. When the file changed since the survey, `findAgain` finds the bug again; a hole that cannot be found again is dropped and logged.
- The task for Tirion names the versions of Node that the target supports, from `engines` in its `package.json`, because a test or a fix that only runs on a new version breaks the target for its users.
- Each step first checks whether its effect already exists. A step that was interrupted runs again without harm.
- The merge rule lives in one place: `mergeWhenPassed` in `src/inspector/github.ts` also takes the result of `waitForChecks`, and refuses unless the gate passed, it lists no issue, and the checks passed, all for the same commit.
- A hole counts as closed when the new test catches it. A bug that is still missed after the first try, and that Tirion called harmless with a reason, is recorded as `harmless` and does not fail the proof. A bug that is still missed without a reason fails it. A job in which every bug is harmless ends as `harmless`, without a pull request.
- `prove` runs the target's full check (`INSIDE_JOB_CHECK_COMMAND`) once on the real code, then plants each bug with the fast test command. After a pass it posts a commit status named `inside-job/proof` on the pushed commit, such as `4 of 4 planted bugs caught`, so anyone who opens the pull request sees it next to SonarQube's.
- Pull requests are written for a reviewer in a hurry. The title says what changed, such as `Catch 5 bugs the tests missed in parse() near line 1208`. The body has one table: the planted bug, what the tests said before, and the test that catches it now. Bugs that Tirion called harmless are listed below it with the reason. Credit Tirion for the tests, and name no other AI tool.
- Commit messages are one imperative line without trailers.
- Every handoff is a delivery in Omega's `FileAgentMailboxStore`: sent by one role, claimed and acknowledged by the next, and logged.
- A renovation is allowed only when every bug in that function is caught or marked as harmless, and only for functions of complexity 60 or less. Bigger ones get alarms only, and the report says so.

## `src/crew/shift.ts`
- Clock in: record the boot, survey the target, read SonarQube's open issues, let the Scout plan, and put the jobs in Omega's `createWorkQueue` with the job's id as the idempotency key.
- Make the jobs in code, not with a model. A `wire` job holds up to four holes from one function, nearest lines together. In a rehearsal with real Tirion on real picomatch code, one job of six holes took 46 seconds and its proof 6 seconds, so waiting for SonarQube will take most of the night, and small jobs are easier to review. A `renovate` job holds one SonarQube issue in one function. The id comes from the file, the function and the holes or the issue, so planning twice gives the same jobs.
- Inside one file, every `wire` job comes before any `renovate` job, because a renovation moves the code that the other holes point to. Files with the fewest holes come first, so the first renovation happens early in the night. The Scout orders jobs only within these rules, and code checks that it did.
- After a merged renovation, survey that file again before planning more work in it.
- A survey belongs to the shift that made it. After a restart the crew continues with the jobs it had. It does not start the survey again because merged tests changed the suite.
- Work one job at a time: lease, renew the lease while working, then complete or fail. A lease lasts 20 seconds and is renewed every 5, so a killed crew never waits long for its own job. When the computer sleeps, the lease runs out; on waking, take the same job again and continue it.
- After a crash: find the job that was running, log `picked up again at step 4 of 9`, and continue it from its last checkpoint.
- Clock out at `--until` or after `--hours`: finish the current step, save, write the report. When the queue is empty before that, survey the next files and carry on.
- Out of quota or no connection: wait with a growing delay, log why, and continue. GitHub, SonarQube and `git fetch` or `git push` failing because of the network count as no connection too. Waiting is not a failed try. While Tirion is out of quota the Burglar goes on surveying, because it needs no model.
- Never go more than ten minutes without a log line.
- Three failed jobs in a row stop new work, and the report says why.
- A second process on the same ledger refuses to start.

## `src/crew/watchman.ts`
Another session builds the watchman, the small parent process that starts the crew and restarts it (`docs/prompts/05b-watchman-and-audit.md`). It runs `node src/cli.ts crew --run-dir <directory>` with the same settings, so add that command. Exit codes: 0 after a normal clock-out or a stop by signal, 3 when the shift must not be started again (the breaker, a bad setting, or another crew on the same ledger), and anything else is a crash.

## Where things go
The ledger, both log files and the report go to `config.runDir`. Scratch copies, clones and sessions stay in `config.nightDir`. The report itself comes from another branch: call `writeReport(ledger, runDir, editor)` from `src/report/edition.ts` when that file exists on `main`, and until then write the facts as plain text.

## What the parts give you
- `House.prepare` returns `{ name, commit }`. `alarmFile(workbench, 'alarm.parse-1208')` names the Locksmith's one file. `enforce(changes, [file], { newFilesOnly: true })` checks it. `supportedNode(workbench)` goes into both tasks.
- `Coder.work` returns `verdicts`. Ignore verdicts for bugs you did not give it. Its costs are running totals for the session, so do not add them up.
- `locksmithTask` takes `findings`, as `renovatorTask` does.
- `waitForGate` returns `issues`; when the gate is `none`, an empty list may mean that they were never read.
- A thinker that fell back returns `source: 'fallback'`. Log the source.

## Tests
Use the tiny target and the stand-ins from earlier briefs, with labels that say they are stand-ins. Cover: a whole job from hole to merge; SIGKILL during each step followed by a restart, with no finished step run twice; a gate that fails once and passes after the fix; a gate that never passes ends with the human; a quota pause; the circuit breaker; the Scout inventing a job id.

## Done when
`npm run check` passes, and `node src/cli.ts crew --run-dir <dir> --hours 0.05` on the tiny target ends with a report.
