# The night's events

The contract between the crew, which writes events, and the report and the audit, which read them. Each event goes through `log(role, message, { kind, job, ...data })`. Times are UTC in the ledger and in `events.jsonl`. Durations are in milliseconds.

| Kind | Role | Data |
| --- | --- | --- |
| `clock-in` | crew | `night`, `hours`, `until`, `repo`, `baseCommit`, `openIssues`: SonarQube's total on the default branch, or null |
| `restart` | crew | `boot`, `cause` (`crash` or `drill`), `step`, `number`, `of` when a job was running |
| `drill` | crew | `boot`: the planned kill, logged by the watchman just before it happens |
| `survey-started` | burglar | `files`, `waysIn`, `alreadyKnown`, `tests`: how many tests the target's runner reports, or null |
| `break-in` | burglar | `key`, `original`, `replacement`: a planted bug that the tests missed. A `replacement` of `;` means that the statement was left out |
| `survey-finished` | burglar | `planted`, `caught`, `gotAway`, `timedOut`, `ms` |
| `plan` | scout | `jobs`, `source` (`model` or `fallback`) |
| `job-started` | crew | `jobKind` (`wire` or `renovate`), `title`, `file`, `function`, `holes` (a list of break-in keys), `issue` when there is one |
| `step-started` | the step's role | `step`, `number`, `of` |
| `step-finished` | the step's role | `step`, `number`, `of`, `ms` |
| `handoff` | the sender | `from`, `to`, `note`, `delivery` (the Omega mailbox delivery) |
| `tirion` | locksmith or renovator | `session`, `result`, `ms`, `costUsd` or null (the running total of the session), `attempt` |
| `rejected` | crew | `why`, `paths`: a change outside the allowed paths, thrown away |
| `proof` | burglar | `green`, `caught` (keys), `stillOpen` (keys), `caughtBy` (for each caught key, the name of the test, when Tirion gave it), `attempt`. The keys are always those of the survey, also when the bug was found again in a changed file |
| `harmless` | locksmith | `key`, `reason`: Tirion says this bug changes nothing, and a human should confirm |
| `pull-request` | inspector | `number`, `url`, `branch`, `head` |
| `gate` | inspector | `number`, `head`, `status` (`passed`, `failed`, `none`), `conditions`, `issues` |
| `checks` | inspector | `number`, `head`, `status` (`passed`, `failed`, `none`), `checks`: GitHub's own test runs |
| `merged` | inspector | `number`, `head`, `commit` |
| `job-finished` | crew | `outcome` (`merged`, `needs-human`, `harmless`), `reason` |
| `wait` | crew | `why` (`quota` or `connection`), `ms`: logged when the wait begins |
| `breaker` | crew | `failures`: three jobs in a row failed, so new work stops |
| `watching` | crew | `why`: nothing to do right now; at least one line every ten minutes |
| `clock-out` | crew | `reason` (`time`, `breaker` or `stopped`), `openIssues` as in `clock-in` |

A break-in's place, bug and verdict are in the `breakins` table under its key. A job's state, pull request and merge commit are in the `jobs` table.
