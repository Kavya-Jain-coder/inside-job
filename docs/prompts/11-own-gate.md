# Our own gate is red

SonarQube's quality gate failed on `main` at `a86c344`: reliability and security of new code are below A. A crew that lets nothing merge without a green gate cannot live in a house with a red one. Fix all eleven findings in the code.

| Place | Rule | What SonarQube says |
| --- | --- | --- |
| `src/coder.ts:351` | S8786 | Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtracking. |
| `src/crew/job.ts:1009` | S8786 | the same |
| `src/crew/job.ts:1176` | S8786 | the same |
| `src/crew/plan.ts:285` | S8786 | the same |
| `src/report/desk.ts:92` | S8786 | the same |
| `src/plug/processes.ts:47` | S4036 | Make sure the "PATH" variable only contains fixed, unwriteable directories. |
| `src/plug/site.ts:165` | S4036 | the same |
| `src/plug/site.ts:176` | S4036 | the same |
| `src/burglar/mutate.ts:370` | S2201 | The return value of "test" must be used. |
| `src/burglar/breakin.ts:138` | S2871 | Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically. |
| `src/config.ts:262` | S8707 | Path Traversal via faulty LLM-supplied CLI arguments. The path runs from `process.argv` (line 235) through `target` into `statSync`. |

## What counts as fixed

- The cause is gone. No `NOSONAR`, no exclusions, no change to the gate or the rules, and no trick that only hides the code from the rule.
- Nothing the crew does changes, apart from the target folder below.

## Hints

- **S8786:** look for two neighbouring parts of a pattern that can match the same characters. Plain string methods are often clearer than a cleverer pattern. For each of the five, add a test with a hostile text of 100,000 characters that has to be done within a second; check that the test for at least one of them is slow without your fix.
- **S4036:** `ps` has the fixed place `/bin/ps` on macOS and Linux. Use it in `src/coder.ts` too. For `git` and `tirion` there is no fixed place, so look the program up once and run it by its full path. The lookup skips entries of `PATH` that are not absolute and folders that everybody may write to.
- **S2871:** the hash must not depend on the language of the computer, so `localeCompare` is the wrong order here. Compare by code units and say so in one line.
- **S8707:** the crew writes, commits and deletes files in its target, so it has no business in system folders. Allow only a target inside the home directory, the current directory or the temporary directory, after links are resolved (`/tmp` is a link on macOS), and refuse anything else with a message that says so. Mention it where the README and `.env.example` describe the target. The five crew commands, the plug test and the tests must keep working.

Work through the list in small commits. Finish when `npm run check` and `npm run plug-test` pass.
