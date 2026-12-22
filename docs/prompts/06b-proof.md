# Brief 6b: the plug test and the audit

Read `AGENTS.md`, `docs/PLAN.md` and `docs/EVENTS.md` first.

## `src/plug-test.ts`
`npm run plug-test` needs no account or key. It copies the sample target from `examples/tiny-house`, starts a real shift as a child process, kills it with SIGKILL in the middle of a job, and starts it again. It then prints what had finished before the kill, where the crew picked up, and how many finished steps and break-ins ran twice. It exits with an error unless that number is zero. The coder and SonarQube are stand-ins here, and the output says so in its first line. With `--live` it uses the real Tirion.

## `src/audit.ts`
`npm run audit -- runs/<night>` compares the log with the outside world: each pull request's creation and merge times and commits from GitHub, and each gate from SonarQube. It also reports the longest gap between log lines. It prints one line per claim, `confirmed`, `differs` or `cannot check`, and exits with an error if any differs.

## Tests
Cover: the plug test fails when a step is made to repeat on purpose; the audit catches a merge time that was edited in the log.

## Done when
`npm run check` and `npm run plug-test` pass from a clean clone.
