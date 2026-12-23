# The night's events

The contract between the crew, which writes events, and the report and the audit, which read them. Each event goes through `log(role, message, { kind, job, ...data })`. Times are UTC in the ledger and in `events.jsonl`. Durations are in milliseconds.

| Kind | Role | Data |
| --- | --- | --- |
| `clock-in` | crew | `night`, `hours`, `until`, `repo`, `project` (the key of SonarQube's project, which the audit asks about; older logs do not have it), `baseCommit`, `openIssues`: SonarQube's total on the default branch, or null. `confirmsFixes: true` says that this crew asks SonarQube again after each merged renovation, so that one without a `last-word` is unconfirmed. Older ledgers do not have it. `merge` (`crew` or `human`) is who merges into the default branch, chosen once for the whole night. With `human` there are also `branch`, the branch of the night, which starts at `baseCommit` and which everything goes into, `into`, the default branch, and `why`. Then nobody asks for a `last-word`, and every merged renovation is confirmed only after the human's merge |
| `night-pull-request` | inspector | `number`, `url`, `branch`, `into`, `title`, `jobs` (the ids of the merged jobs in it), `opened`: the one pull request from the branch of the night into the default branch. Logged with `opened: true` after the first merge, and with `false` each time its title and text were brought up to date. The crew never merges or closes it |
| `night-verdict` | inspector | `number`, `url`, `head` (the last commit of the night's branch), `status`, `conditions` and `issues` as in `gate`, `checksStatus` and `checks` as `status` and `checks` in `checks`, `mergeState`: GitHub's own word, where `BLOCKED` can mean that only the approval is missing. Logged at the end of the night. The last one counts |
| `night-decided` | crew | `number`, `url`, `state` (`merged` or `closed`): somebody settled the night's pull request while the crew was still at work, so the night ends early |
| `earlier-nights` | crew | `nights` (names, newest first), `unreadable` (nights whose ledger could not be used), `fresh`, `totals` of those nights: `closed` (bugs that no longer get past the tests), `fixes` (SonarQube fixes) and `merged` (pull requests). `thrownAway` names the nights whose pull request a human closed, or which never got one: what they merged does not count, and may be done again. Logged once, after the pull requests of earlier nights and before the first survey. A crew that is killed later reads the same nights again |
| `waiting` | crew | `waitsFor` (the job's id in the earlier night), `night`, `jobKind`, `title`, `file`, `function`, `reason`, `since`, and `number` and `url` when it had a pull request: a job of an earlier night that is left to the human and not tried again. `open: true` when its pull request is open and the crew leaves it alone. After the survey of its file it is logged again with `holes`, the keys its bugs have tonight. `settled: true` when nobody has to do anything any more. The last entry of a job counts |
| `harmless-before` | scout | `file`, `bugs`: a list of `key`, `reason`, `since`, `opinion`. The tests missed them tonight, and an earlier night called them harmless in a function that is still the same |
| `restart` | crew | `boot`, `cause` (`crash` or `drill`), `step`, `number`, `of` when a job was running |
| `drill` | crew | `boot`: the planned kill, logged by the watchman just before it happens |
| `survey-started` | burglar | `files`, `waysIn`, `alreadyKnown`, `tests`: how many tests the target's runner reports, or null |
| `break-in` | burglar | `key`, `original`, `replacement`: a planted bug that the tests missed. A `replacement` of `;` means that the statement was left out, and `!(…)` around the `original` that the condition was turned round |
| `survey-finished` | burglar | `planted`, `caught`, `gotAway`, `timedOut`, `missed` (the keys of all bugs that got away, those known before included), `ms` |
| `look-started` | burglar | `file`, `function`, `renovation` (the job), `waysIn`, `alreadyKnown`, `tests`, `breakInsBefore` (how many break-ins the ledger held): a look at one function after its renovation was merged |
| `look-finished` | burglar | `file`, `function`, `renovation`, `replaces` (keys of the function's holes from before the renovation), and the counts, `missed` and `ms` of `survey-finished`. It replaces what was known about that function, and nothing else |
| `last-word` | inspector | `renovation` (the job), `number`, `url`, `issue` (its key), `rule`, `file`, `function`, `gone`: whether SonarQube no longer reports the issue of a merged renovation, or null when it had not analysed the merge in time. `analysed` is the commit of the analysis that says so. `current` is the issue as it is now when it is still there, perhaps with another key, and with `repaired`, the pull request of the first repair, when this was the second. Logged once for each merged renovation |
| `last-look` | scout | `jobs` for the holes it found, or `skipped`: why there was none. Its survey logs `survey-started` and `survey-finished` like the first one, with `last: true` and `breakInsBefore`, unless nothing has changed since the first |
| `plan` | scout | `jobs`, `source` (`model` or `fallback`) |
| `job-started` | crew | `jobKind` (`wire` or `renovate`), `title`, `file`, `function`, `holes` (a list of break-in keys), `issue` when there is one, `opinion: 2` for a second opinion on bugs that were called harmless. For a pull request that an earlier night opened and this one merged, `night` names that night, `closes` is how many holes its proof closed, and there are no steps |
| `caught-by-now` | burglar | `key`, and `by` when the failed tests name one of the crew's alarm files: a bug of the job that the tests catch before the job has done anything, so it is neither open nor harmless. The first real shift logged it as a `note` with the `key` |
| `step-started` | the step's role | `step`, `number`, `of` |
| `step-finished` | the step's role | `step`, `number`, `of`, `ms` |
| `handoff` | the sender | `from`, `to`, `note`, `delivery` (the Omega mailbox delivery) |
| `tirion` | locksmith or renovator | `session`, `result`, `ms`, `costUsd` or null (the running total of the session), `attempt` |
| `hung` | locksmith or renovator | `attempt`: the crew ended a Tirion that had done nothing but wait for minutes. In an older ledger this is a `note` that begins with "Tirion hung" |
| `rejected` | crew | `why`, `paths`: a change outside the allowed paths, thrown away |
| `proof` | burglar | `green`, `caught` (keys), `stillOpen` (keys), `caughtBy` (for each caught key, the name of the test, when Tirion gave it), `attempt`. The keys are always those of the survey, also when the bug was found again in a changed file |
| `harmless` | locksmith | `key`, `reason`: Tirion says this bug changes nothing, and a human should confirm. `opinion: 2` when it says so again after the task to prove the first reason wrong |
| `pull-request` | inspector | `number`, `url`, `branch`, `head` |
| `gate` | inspector | `number`, `head`, `status` (`passed`, `failed`, `none`), `conditions`, `issues` |
| `checks` | inspector | `number`, `head`, `status` (`passed`, `failed`, `none`), `checks`: GitHub's own test runs |
| `merged` | inspector | `number`, `head`, `commit` |
| `job-finished` | crew | `outcome` (`merged`, `needs-human`, `harmless`), `reason`. A `harmless` job without a `harmless` event of its own had nothing left to do. The report calls it "already caught" when it has a `caught-by-now`, and "no longer needed" otherwise |
| `wait` | crew | `why` (`quota` or `connection`), `ms`: logged when the wait begins |
| `breaker` | crew | `failures`, `ms`: that many jobs in a row failed, so the crew rests that long before the next one. Logged when the rest begins. Every further failure brings a rest twice as long, and a job that ends as `merged` or `harmless` starts the count again |
| `spending-limit` | crew | `maxCostUsd`, `costUsd` (what the coding sessions have cost at list prices, or null when a session had no price, so that nobody can keep the limit), `why`, `jobsLeft`: how many planned jobs had not begun. From here on no new job begins. Logged once for each limit, after the job under way has ended |
| `watching` | crew | `why`: nothing to do right now; at least one line every ten minutes |
| `clock-out` | crew | `reason` (`time`, `stopped`, or `breaker` when the time was up during a rest), `openIssues` as in `clock-in`. It can come up to ten minutes after the time, and then only one job was still at work: one whose pull request was open |

A break-in's place, bug and verdict are in the `breakins` table under its key. A job's state, pull request and merge commit are in the `jobs` table. A job in the state `replaced` never began: after the last look, a new job holds its holes as they are in today's code.
