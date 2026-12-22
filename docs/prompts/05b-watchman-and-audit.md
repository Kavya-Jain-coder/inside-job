# Brief 5b: the watchman and the audit

Read `AGENTS.md`, `docs/PLAN.md` and `docs/EVENTS.md` first. Another session builds the crew (`docs/prompts/05-crew.md`) at the same time, in `src/crew/job.ts` and `src/crew/shift.ts`. You do not need its code: the watchman starts it as a program.

## `src/crew/watchman.ts`
`node src/cli.ts night` starts the watchman, a small parent process that starts the crew and starts it again when it dies. Five deaths within ten minutes stop it, with the reason in the log. `--drill-at HH:MM` makes it kill the crew once with SIGKILL while a job is running, after logging a `drill` event. A drill that already happened is never repeated. SIGINT and SIGTERM stop the crew after its current step and write the report. The watchman does no other work, so there is little in it that can fail.

- The crew is `node src/cli.ts crew --run-dir <directory>` with the flags and environment that `night` got. Exit code 0 is a normal end and 3 means do not start it again. Anything else, a signal included, is a crash.
- Every night has its own directory, `runs/<date>-<n>/`. When the newest one has no `clock-out` event yet, `night` continues it instead of starting a new one, so a night also survives the death of the watchman and a restart of the computer. The log says which of the two it did.
- The crew logs its own `restart`. For a restart after a drill, the watchman tells it through the environment that the cause was a drill.
- `npm run night` runs `node --env-file-if-exists=.env src/cli.ts night`, and `npm run survey` does the same for `survey`.
- Everything the crew prints goes to the watchman's own output, so one terminal shows the whole night: the lines of `night-shift.log`, with one colour per role when it is a terminal.

## `src/audit.ts`
`npm run audit -- runs/<night>` compares the log with the outside world: each pull request's creation and merge times and commits from GitHub, and each gate from SonarQube. It also reports the longest gap between log lines. It prints one line per claim, `confirmed`, `differs` or `cannot check`, and exits with an error if any differs.

## Tests
Use a small stand-in for the crew that the test writes. Cover: a killed crew is started again; five quick deaths stop it; exit codes 0 and 3 are final; one drill and no second one, also when the watchman itself was started again; a night without a clock-out is continued; a stop signal reaches the crew and is waited for. For the audit: a true log is confirmed; a merge time that was edited in the log is found; a gate that SonarQube no longer has is `cannot check`.

## Done when
`npm run check` passes.
