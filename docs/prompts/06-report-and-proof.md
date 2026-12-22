# Brief 6: the morning paper, the plug test and the audit

Read `AGENTS.md`, `docs/PLAN.md` and `docs/EVENTS.md` first. The events are the contract with the crew, which is being built at the same time.

## `src/report/facts.ts`
Computes every fact of the night from the ledger: hours unattended, bugs planted, caught and missed, holes wired, renovations merged, jobs sent to the human and why, restarts, steps repeated after a restart, waits and their reasons, and links to each pull request. Pure functions, no model.

## `src/report/edition.ts`
One self-contained HTML page, laid out as the front page of a small-town newspaper called *The Morning After*. It has to be useful in 30 seconds and still make a tired engineer smile.
- Lead story: how many times the burglar got in, and how many of those doors now have alarms.
- **Needs you**, near the top: each decision for the human, with its link and one line on why the crew stopped.
- **Police blotter**: the best break-ins, each with its time, place, the planted bug, and the test that now catches it.
- **Corrections**: what went wrong during the night, in plain words. Never leave this out. When nothing went wrong, say that.
- **Weather**: the state of SonarQube's gate and the change in open issues.
- The Night Editor writes the sentences around the facts. Reject any sentence containing a number that is not in the facts, and use the template instead.
- Numbers that cannot be known are left out with the reason, never shown as zero.
- Escape all text from the target, SonarQube and the model. No scripts or outside requests. Readable on a phone, in print, and in dark mode.

The layout, from top to bottom:
- A masthead with the paper's name, the date, the edition number (the night's number), the hours the crew worked alone, and `Price: one coffee`.
- The lead: one headline, one plain sentence with the facts, and three big numbers side by side: bugs planted, missed before the night, missed now.
- `Needs you` beside the lead on a wide screen and right under it on a phone, in the page's only accent colour. When it is empty it says `Nothing. Drink your coffee.`
- `The night at a glance`: one inline SVG strip with the hours along the bottom. Each job is a bar coloured by its outcome, a crash or a drill is a mark with its time, and a wait is a pale band. It has a text alternative with the same facts.
- `Police blotter`: up to eight entries in the dry voice of a small-town police report, such as `01:12. lib/parse.js, line 1208. Suspect swapped === for !== and walked past 1,998 tests. Alarm fitted at 01:19.` Each links to its pull request.
- `Renovations`: each merged SonarQube fix, with the rule and what changed.
- `Corrections`, then `Weather`, then a small `Shift notes` table: restarts, steps that ran twice, waits, Tirion sessions, and what they would have cost at list prices.
- A last line with the command that checks the page against GitHub and SonarQube.

It should look printed, not like a dashboard: serif type from the system, thin rules between columns, off-white paper, near-black ink and one deep red. In dark mode, dark paper and light ink. No cards, no gradients, no icons, no emoji. Every joke sits on top of a true fact, and nobody is mocked for a missed bug.

Also write `morning.md` with the same content in under 15 lines for Slack or Discord, and `bulletin.txt`, a spoken version of about 30 seconds.

## `src/plug-test.ts`
`npm run plug-test` needs no account or key. It copies the sample target from `examples/tiny-house`, starts a real shift as a child process, kills it with SIGKILL in the middle of a job, and starts it again. It then prints what had finished before the kill, where the crew picked up, and how many finished steps and break-ins ran twice. It exits with an error unless that number is zero. The coder and SonarQube are stand-ins here, and the output says so in its first line. With `--live` it uses the real Tirion.

## `src/audit.ts`
`npm run audit -- runs/<night>` compares the log with the outside world: each pull request's creation and merge times and commits from GitHub, and each gate from SonarQube. It also reports the longest gap between log lines. It prints one line per claim, `confirmed`, `differs` or `cannot check`, and exits with an error if any differs.

## Tests
Cover: facts from a known ledger; a sentence with an invented number is replaced; markup in an issue title is escaped; the page has no script; the plug test fails when a step is made to repeat on purpose; the audit catches a merge time that was edited in the log.

## Done when
`npm run check` and `npm run plug-test` pass from a clean clone.
