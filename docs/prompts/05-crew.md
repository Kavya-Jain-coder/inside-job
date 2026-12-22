# Brief 5: the crew on Omega

Read `AGENTS.md`, `docs/PLAN.md`, `docs/EVENTS.md` and `docs/omega-notes.md` first. Join the parts into a crew that runs all night. The notes hold the Omega calls we have already run; read the `.d.ts` files of `@future-agi/omega-core` for any other API. Log exactly the events in `docs/EVENTS.md`, because the report and the audit are built against them.

## `src/crew/model.ts`
An Omega `ModelProvider` with the id `tirion/ask`, so the crew needs one login. `generate` runs Tirion without a chat window in Ask mode, with `--ephemeral`, and returns its final answer. `INSIDE_JOB_MODEL` may name any `vendor:model` string instead, built with `createProviderFromModel`.

## `src/crew/agents.ts`
Three Omega agents with typed output through `app.runJson`. Each answer is checked by code before it is used, and each agent has a plain fallback, so a model that is down or wrong never stops the shift.
- **Scout** orders the jobs and gives a one-sentence reason for each. It may only pick ids it was given. Fallback: most holes first.
- **Inspector** reads a failed gate, the SonarQube issues, or a failed proof, and writes the note that goes back to Tirion, or decides the job needs a human. Fallback: send the raw findings back.
- **Night Editor** writes the headline and short paragraphs from a list of facts. Fallback: template sentences.

## `src/crew/job.ts`
One Omega workflow per job, one step per role:
`case` (Burglar confirms the holes on today's code), `fit` (Locksmith), `prove` (green on the real code, red on each bug), `renovate` and `prove-again` (only for jobs with a SonarQube issue), `open` (pull request with the proof table), `gate` (wait for SonarQube and for GitHub's own checks; when the gate fails, the pull request adds an issue, or a check fails, the Inspector's note goes back to Tirion), `merge`, `close`.
- Save every `workflow.checkpointed` event to the ledger, and resume with `AgentWorkflowRunner.resume`.
- `case` confirms every hole with `confirm` on the current code. When the file changed since the survey, `findAgain` finds the bug again; a hole that cannot be found again is dropped and logged.
- The task for Tirion names the versions of Node that the target supports, from `engines` in its `package.json`, because a test or a fix that only runs on a new version breaks the target for its users.
- Each step first checks whether its effect already exists. A step that was interrupted runs again without harm.
- `prove` runs the target's full check (`INSIDE_JOB_CHECK_COMMAND`) once on the real code, then plants each bug with the fast test command. After a pass it posts a commit status named `inside-job/proof` on the pushed commit, such as `6 of 6 planted bugs caught`, so anyone who opens the pull request sees it next to SonarQube's.
- Pull requests are written for a reviewer in a hurry. The title says what changed, such as `Catch 5 bugs the tests missed in parse() near line 1208`. The body has one table: the planted bug, what the tests said before, and the test that catches it now. Bugs that Tirion called harmless are listed below it with the reason. Credit Tirion for the tests, and name no other AI tool.
- Commit messages are one imperative line without trailers.
- Every handoff is a delivery in Omega's `FileAgentMailboxStore`: sent by one role, claimed and acknowledged by the next, and logged.
- A renovation is allowed only when every bug in that function is caught or marked as harmless, and only for functions of complexity 60 or less. Bigger ones get alarms only, and the report says so.

## `src/crew/shift.ts`
- Clock in: record the boot, survey the target, read SonarQube's open issues, let the Scout plan, and put the jobs in Omega's `createWorkQueue` with the job's id as the idempotency key.
- Make the jobs in code, not with a model. A `wire` job holds up to six holes from one function, nearest lines together. A `renovate` job holds one SonarQube issue in one function. The id comes from the file, the function and the holes or the issue, so planning twice gives the same jobs.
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
`node src/cli.ts night` starts the watchman, a small parent process that starts the crew and starts it again when it dies. Five deaths within ten minutes stop it, with the reason in the log. `--drill-at HH:MM` makes it kill the crew once with SIGKILL while a job is running, after logging a `drill` event. A drill that already happened is never repeated. SIGINT and SIGTERM stop the crew after its current step and write the report. The watchman does no other work, so there is little in it that can fail.

## Commands
`npm run night` runs `node --env-file-if-exists=.env src/cli.ts night`. `npm run survey` does the same for `survey`. Logs, the ledger and the report of a night go to `runs/<date>-<n>/`; scratch copies, clones and sessions stay in `.night`.

## Tests
Use the tiny target and the stand-ins from earlier briefs, with labels that say they are stand-ins. Cover: a whole job from hole to merge; SIGKILL during each step followed by a restart, with no finished step run twice; a gate that fails once and passes after the fix; the watchman restarting a killed crew; one drill and no second one; a gate that never passes ends with the human; a quota pause; the circuit breaker; the Scout inventing a job id.

## Done when
`npm run check` passes, and `node src/cli.ts night --hours 0.05` on the tiny target ends with a report.
