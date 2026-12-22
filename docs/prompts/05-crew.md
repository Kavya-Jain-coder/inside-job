# Brief 5: the crew on Omega

Read `AGENTS.md` and `docs/PLAN.md` first. Join the parts into a crew that runs all night. Read the `.d.ts` files of `@future-agi/omega-core` for every API you use.

## `src/crew/model.ts`
An Omega `ModelProvider` with the id `tirion/ask`, so the crew needs one login. `generate` runs Tirion without a chat window in Ask mode, with `--ephemeral`, and returns its final answer. `INSIDE_JOB_MODEL` may name any `vendor:model` string instead, built with `createProviderFromModel`.

## `src/crew/agents.ts`
Three Omega agents with typed output through `app.runJson`. Each answer is checked by code before it is used, and each agent has a plain fallback, so a model that is down or wrong never stops the shift.
- **Scout** orders the jobs and gives a one-sentence reason for each. It may only pick ids it was given. Fallback: most holes first.
- **Inspector** reads a failed gate, the SonarQube issues, or a failed proof, and writes the note that goes back to Tirion, or decides the job needs a human. Fallback: send the raw findings back.
- **Night Editor** writes the headline and short paragraphs from a list of facts. Fallback: template sentences.

## `src/crew/job.ts`
One Omega workflow per job, one step per role:
`case` (Burglar confirms the holes on today's code), `fit` (Locksmith), `prove` (green on the real code, red on each bug), `renovate` and `prove-again` (only for jobs with a SonarQube issue), `open` (pull request with the proof table), `gate` (wait for SonarQube; on failure the Inspector's note goes back to Tirion), `merge`, `close`.
- Save every `workflow.checkpointed` event to the ledger, and resume with `AgentWorkflowRunner.resume`.
- Each step first checks whether its effect already exists. A step that was interrupted runs again without harm.
- Every handoff is a delivery in Omega's `FileAgentMailboxStore`: sent by one role, claimed and acknowledged by the next, and logged.
- A renovation is allowed only when every bug in that function is caught or marked as harmless, and only for functions of complexity 60 or less. Bigger ones get alarms only, and the report says so.

## `src/crew/shift.ts`
- Clock in: record the boot, survey the target, read SonarQube's open issues, let the Scout plan, and put the jobs in Omega's `createWorkQueue` with the job's id as the idempotency key.
- Work one job at a time: lease, renew the lease while working, then complete or fail.
- After a crash: find the job that was running, log `picked up again at step 4 of 9`, and continue it from its last checkpoint.
- Clock out at `--until` or after `--hours`: finish the current step, save, write the report. When the queue is empty before that, survey the next files and carry on.
- Out of quota or no connection: wait with a growing delay, log why, and continue. Waiting is not a failed try.
- Three failed jobs in a row stop new work, and the report says why.
- A second process on the same ledger refuses to start.

## Tests
Use the tiny target and the stand-ins from earlier briefs, with labels that say they are stand-ins. Cover: a whole job from hole to merge; SIGKILL during each step followed by a restart, with no finished step run twice; a gate that fails once and passes after the fix; a gate that never passes ends with the human; a quota pause; the circuit breaker; the Scout inventing a job id.

## Done when
`npm run check` passes, and `node src/cli.ts night --hours 0.05` on the tiny target ends with a report.
