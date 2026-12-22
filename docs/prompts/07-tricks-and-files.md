# Brief 7: more tricks, fewer files

The crew's first real job took two minutes from plan to merge: Tirion 31 seconds, SonarQube's gate 24, GitHub's tests 23. At that speed 80 jobs are done in three hours, and each of them leaves a test file of its own. Nobody wants 80 new test files in the morning, and the Burglar knows too few tricks for a whole night. Another session changes `src/crew/shift.ts`, `src/crew/plan.ts` and `src/report/` right now, so change those only where a point below needs it, and keep such changes small.

## 1. One alarm file for each function
- The file is named after the source file and the function, such as `alarm.parse.splitTopLevel`, or `alarm.constants` for code outside any function, with the folder and the ending that the target's tests use.
- The first job for a function starts the file: the crew writes one comment as its first line, `Alarms by Inside Job. Each test here fails when one planted bug comes back.` Later jobs, also on later nights, add to the file that begins with that comment. A file with the same name and without the comment belongs to somebody else: take the next free name.
- The Locksmith may only **add** lines to it. A change that removes or rewrites a line from the base commit is thrown away like any other change outside the rules. Earlier alarms must never get weaker.
- The task tells the Locksmith that the file may already hold alarms from earlier jobs: add new tests after them in the same style, use the imports and helpers that are there, and leave the rest alone.

## 2. More tricks for the Burglar
All four are mistakes that people and agents make when they refactor:

| Kind | What it does | Leave out |
| --- | --- | --- |
| `skipped-line` | leaves out one statement: a call, an assignment, `x++`, `return`, `continue`, `break` | directives such as `'use strict'`, `super()`, `module.exports` and `exports.…`, a `return` that ends its function without a value |
| `swapped-branches` | `a ? b : c` becomes `a ? c : b` | |
| `lost-not` | `!x` becomes `x` | the whole condition of an `if`, because `negated-if` plants the same bug |
| `wrong-step` | `++` becomes `--` and the other way round; `+=` becomes `=` | |

- Never plant the same bug twice: when two kinds give the same code, keep one.
- `findAgain` has to work for all of them, also after code above has moved.
- Many skipped lines cause endless loops. The survey's time limit handles that, but check that a survey of `lib/parse.js` does not get much slower per bug.
- Wherever a bug is put into words (the Locksmith's task, the pull request's table, the blotter), a skipped line was "left out", and nothing "became `;`".

Tell me how many bugs the Burglar can now plant in each file of `/Users/kavyajain/inside-job-work/picomatch/lib`. Only read there. Do not run a survey on it, because the crew is at work on this computer.

## 3. Two small things from the first real shift
- The Scout is never told that functions with a SonarQube issue come first, so every night logs that the crew overruled it. Tell it the rule.
- Omega prints `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` for every job, because we use checkpoints and steps that are safe to repeat instead of a tool journal. Start the crew with `--disable-warning=OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`, and say in a comment why that is right here.

## Tests
A second job for the same function adds to the first one's file. A change to an earlier alarm is thrown away. Somebody else's file with the same name is left alone. Each new kind, its exceptions, and `findAgain` for it.

## Done when
`npm run check` passes. Commit in steps. Tell me what you did not test.
