# Brief 6b: the plug test

Read `AGENTS.md`, `docs/PLAN.md` and `docs/EVENTS.md` first.

## `src/plug-test.ts`
`npm run plug-test` needs no account or key. It copies the sample target from `examples/tiny-house`, starts a real shift as a child process, kills it with SIGKILL in the middle of a job, and starts it again. It then prints what had finished before the kill, where the crew picked up, and how many finished steps and break-ins ran twice. It exits with an error unless that number is zero. The coder and SonarQube are stand-ins here, and the output says so in its first line. With `--live` it uses the real Tirion.

## Tests
Cover: the plug test fails when a step is made to repeat on purpose.

## Done when
`npm run check` and `npm run plug-test` pass from a clean clone.
