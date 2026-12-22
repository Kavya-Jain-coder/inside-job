# Brief 6b: the plug test

Read `AGENTS.md`, `docs/PLAN.md` and `docs/EVENTS.md` first. The hackathon's judges pull the plug on every finalist: they kill the agents in the middle of a job, start them again, and look whether finished work is done twice. This command lets anyone do that in under a minute, without an account.

## `npm run plug-test`
1. Copy the sample target from `examples/tiny-house` to a temporary directory. It is a small library with good-looking tests that miss something, and enough holes in two functions for three jobs.
2. Start a real shift on it with `night`.
3. In the middle of the second job, kill the watchman and the crew with SIGKILL at the same moment, as when the power goes.
4. Run the same command again. It has to continue the same night by itself.
5. Compare the ledger before the kill with the ledger at the end, and count what was finished before the kill and done again: steps, break-ins, Tirion sessions, commits, pull requests, merges. Exit with an error unless every count is zero and all jobs are finished.

The crew, the watchman, Omega, git and the kill are real. Tirion, GitHub and SonarQube are stand-ins, and the first line of the output says so. Move what you need out of `test/crew/town.ts` to a place that both can use; `src/` must not import from `test/`. With `--live`, the real `tirion` does the coding and the first line changes with it.

## Output
Made to be filmed: at most 15 short lines, each with its time, and nothing else. Such as:
```
Plug test. Real: the crew, Omega, git, the kill. Stand-ins: Tirion, GitHub, SonarQube.
21:04:03  The night starts on examples/tiny-house.
21:04:12  Job 2 of 3 is at step 4 of 7 (open). Finished so far: 1 job, 10 steps, 31 break-ins.
21:04:12  kill -9 41234 41250: watchman and crew are gone.
21:04:13  The same command again.
21:04:14  Picked up again at step 4 of 7.
21:04:21  3 of 3 jobs are finished.

Done twice: 0 steps, 0 break-ins, 0 Tirion sessions, 0 commits, 0 pull requests, 0 merges.
PASS
```

## Tests
The plug test fails when a step is made to repeat on purpose. It leaves no process and no temporary directory behind, also when it fails or is stopped with Ctrl-C.

## Done when
`npm run check` and `npm run plug-test` pass from a clean clone, on macOS and on Linux, and `.github/workflows/check.yml` runs the plug test after the check.
