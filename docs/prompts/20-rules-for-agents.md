# Our own code under Sonar's rules for agents

SonarQube has a built-in profile for code that agents write, *Sonar agentic AI*: 421 rules for JavaScript instead of the 257 of its default profile. The code that our crew works on has just been switched to it. The crew's own code should live by the same rules.

SonarQube still looks at this project with the default profile and finds nothing. A preview with the ESLint rules that Sonar publishes, as far as they cover the profile, finds 87 places in `src/` at commit `da07488`. Fix them all, so that the gate stays green when this project is switched too.

| Rule | Places | What it says | Where |
| --- | --- | --- | --- |
| S4624 | 32 | Refactor this code to not use nested template literals. | `src/audit.ts:497`, `src/config.ts:267`, `src/crew/job.ts:189,503,916,1193,1201`, `src/crew/night-pull.ts:57`, `src/house.ts:311`, `src/report/edition.ts:65`, `src/report/notices.ts:46,58,60,75,78,112,162`, `src/report/page.ts:110,125,131,166,226,244,267,276,283`, `src/report/words.ts:56,187,300` |
| S7781 | 19 | Prefer `replaceAll()` over `replace()` with a global pattern. | `src/audit.ts:498`, `src/crew/agents.ts:235,246`, `src/house.ts:623`, `src/inspector/github.ts:472`, `src/log.ts:47`, `src/report/desk.ts:69,85,93,124,125`, `src/report/html.ts:25,38,39`, `src/report/notices.ts:118,119`, `src/report/phrases.ts:54` |
| S7760 | 8 | Prefer a default value over a fallback expression. | `src/crew/job.ts:638,817,1162`, `src/report/phrases.ts:104`, `src/report/words.ts:71` |
| S7721 | 6 | Move this function to the outer scope. | `src/crew/shift.ts:960`, `src/crew/watchman.ts:420`, `src/log.ts:39`, `src/report/facts.ts:607,608,902` |
| S7749 | 6 | Invalid group length in numeric value. | `src/burglar/breakin.ts:119,123,504`, `src/house.ts:53`, `src/inspector/github.ts:96`, `src/report/notices.ts:22` |
| S7776 | 5 | This array is only searched. It should be a `Set`. | `src/audit.ts:78`, `src/crew/plan.ts:83`, `src/house.ts:62`, `src/inspector/checks.ts:59`, `src/inspector/github.ts:90` |
| S6582 | 3 | Prefer an optional chain. | `src/crew/past.ts:174`, `src/report/decisions.ts:46,56` |
| S5843 | 2 | Simplify this regular expression to reduce its complexity to the 20 allowed. | `src/crew/job.ts:166`, `src/report/desk.ts:118` |
| S1994 | 1 | The loop's condition tests `signal.aborted`, but the incrementer updates `tries`. | `src/crew/human.ts:40` |
| S3358 | 1 | Extract this nested ternary operation. | `src/report/words.ts:60` |
| S3735 | 1 | Remove this use of the `void` operator. | `src/plug/stand-ins.ts:211` |
| S3776 | 1 | Refactor this function to reduce its cognitive complexity from 17 to the 15 allowed. | `src/crew/job.ts:485` |
| S6551 | 1 | This value may be stringified as `[object Object]`. | `src/plug-test.ts:122` |
| S7747 | 1 | Spreading an object literal in an object literal is unnecessary. | `src/crew/shift.ts:444` |

## What counts as fixed

- The cause is gone from the code. No `NOSONAR`, no lint comments, no exclusions, no change to the rules or the gate.
- Nothing that the crew does or says changes: no step, no event, no log line, no message, no word or space in the newspaper. So no existing test is changed. They all pass as they are.
- The code reads at least as well as before. A rule that is met with worse code is not met. A nested template becomes a constant whose name says what it holds, or a small function, not a chain of `+`.

## Hints

- **S7760:** a default value replaces only `undefined`, while `??` also replaces `null`. Look at the types before you swap one for the other.
- **S7749:** a number below 10,000 is written without a separator.
- **S7781:** `replaceAll` takes a pattern with the `g` flag. Where the pattern is only fixed text, use the text.
- **S5843:** a list of short patterns, tried one after the other, is clearer than one long pattern. The tests with hostile texts have to pass as before.
- **S3776:** this is `#confirmHoles` in `src/crew/job.ts`. Move one part of it into a method with a name. The steps of a job are saved under their names, and a crew has to find them again after a restart, so the names and the order of the steps stay.
- **S6551:** find out why the type is not certain there, and make it certain.

A real shift is running on this computer. Start no crew outside your tests, and end no process that you did not start. Run single test files while you work, and `npm run check` once, at the end. Make one commit for each rule.
