# Inside Job: the plan

## The problem
Letting an AI agent refactor code overnight is easy. Trusting it in the morning is not, because "all tests passed" only means something if the tests would have failed. Often they would not.

Measured on 22 December 2026 with a throwaway probe that plants one small bug at a time and runs the library's own test suite (a random sample, not a full survey):

| Library | Bugs planted | Caught | Missed |
| --- | --- | --- | --- |
| picomatch 4.0.7 (1,998 passing tests) | 186 | 147 | 39 (21%) |
| qs 6.17.1 | 90 | 80 | 10 (11%) |
| cron-parser 5.11.0 | 21 | 20 | 1 (5%) |

Some missed bugs are harmless, because the change does not alter behaviour. The crew has to say so rather than hide it.

## The idea
Test the alarm before you let the builders in.

1. The **Burglar** plants small bugs in a function. Each one the tests miss is a hole.
2. The **Locksmith** (Tirion) writes a test for each hole. A test counts only if it passes on the real code and fails on the planted bug.
3. The **Renovator** (Tirion) may then fix the SonarQube issue in that function, because a mistake would now set off an alarm.
4. The **Inspector** opens a pull request and waits for SonarQube's quality gate. If it fails, the Inspector reads the issues and hands them back to Tirion.
5. The **Night Editor** writes the morning paper, including what went wrong.

The **Scout** plans the night: it reads SonarQube's open issues and the Burglar's findings, and queues the jobs.

## Who does what
| Role | Runs on | May change |
| --- | --- | --- |
| Scout, Inspector, Night Editor | Omega agents with typed output | nothing in the target |
| Burglar | Omega tool, no model | a scratch copy only |
| Locksmith | Tirion, supervised by Omega | `test/` only |
| Renovator | Tirion, supervised by Omega | the one source file in the job, never `test/` |

## Rules enforced in code, not in a prompt
1. A diff outside the role's allowed paths is thrown away.
2. A new test must be green on the real code and red on the planted bug.
3. A renovation must keep the whole suite green, and every bug that was caught before must still be caught.
4. Nothing reaches the target's default branch except a pull request whose SonarQube gate passed, that adds no SonarQube issue, and whose tests passed on GitHub's machines too. GitHub is set to refuse the merge otherwise, so the crew could not get around this even with a bug.
5. Three tries per job, then it goes to the human with the reason. After three failed jobs in a row the crew rests before it tries the next one, longer each time until a job goes well.
6. The model writes prose, never numbers. Every number in the report comes from the ledger.

## Pull the plug
- Jobs sit in Omega's leased work queue. Each job is an Omega workflow whose checkpoints are saved to SQLite after every step.
- Every break-in is recorded on its own, so a survey that dies at bug 412 continues at 413.
- A step that was running when the process died runs again, so every step must be safe to repeat. Tirion's session is reopened by its id.
- A watchman starts the crew and restarts it when it dies, so a crash at 3 AM needs nobody. `--drill-at` tells it to kill the crew once at a set time, and the log calls that a drill.
- `npm run plug-test` kills the process with SIGKILL mid-job, restarts it, and fails if any finished step or break-in ran twice.

## A log that can be checked
Every pull request, merge and gate result in the log names its commit. `npm run audit` compares those entries with the timestamps GitHub and SonarQube recorded, so nobody has to take the log's word for it.

## Target
A fork of `micromatch/picomatch` (MIT). Pull requests stay inside the fork; nothing is sent upstream.
