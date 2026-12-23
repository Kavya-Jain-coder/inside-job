# Inside Job

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Kavya-Jain-coder_inside-job&metric=alert_status)](https://sonarcloud.io/project/overview?id=Kavya-Jain-coder_inside-job)
[![Check](https://github.com/Kavya-Jain-coder/inside-job/actions/workflows/check.yml/badge.svg)](https://github.com/Kavya-Jain-coder/inside-job/actions/workflows/check.yml)

**A night crew that breaks into your code, wires the alarms, and only then lets anyone refactor.**

[picomatch](https://github.com/micromatch/picomatch) had 776 million npm downloads in one week (15 to 21 December 2026), and it has 1,998 tests. Delete the line `args.sort();` from `lib/parse.js`, and the pattern `{c..a}` no longer matches `b`. All 1,998 tests still pass.

So when an AI agent refactors your code overnight and reports "all tests passed", that proves little. This crew tests the tests first:

```mermaid
flowchart LR
  B["<b>Burglar</b><br>plants small bugs"] -- "bugs no test noticed" --> L["<b>Locksmith</b> (Tirion)<br>writes a test for each"]
  L --> P["<b>Burglar</b><br>plants them again"]
  P -- "all caught" --> R["<b>Renovator</b> (Tirion)<br>fixes a SonarQube issue there"]
  R --> P2["<b>Burglar</b><br>once more, in the new code"]
  P2 -- "all caught" --> I["<b>Inspector</b><br>opens a pull request"]
  I --> G{"SonarQube's gate<br>and GitHub's tests"}
  G -- "passed" --> M["merged"]
  G -- "findings" --> L
```

- **The Burglar** plants one bug at a time in a scratch copy: a swapped operator, a skipped line, a lost `!`. If the tests stay green, that is a hole.
- **The Locksmith** hands each hole to Tirion, which writes a test that is green on the real code and red on the bug.
- **The Renovator** lets Tirion fix a SonarQube issue, but only in a function without open holes.
- **The Inspector** opens the pull request. Nothing merges until SonarQube's gate has passed for that exact commit with no new issue, and GitHub's own tests are green.
- **The Night Editor** prints a newspaper for the morning, with a short list of what needs you.

## See it for yourself
You need macOS or Linux, and Node 22.18 or later. None of this needs an account.
```
npm ci
npm run plug-test                                                        # pulls the plug on a crew in the middle of a job
npm run survey -- --target examples/tiny-house --files lib/house.js      # plants 31 bugs; the tests miss 12
npm run survey -- --target ../your-project --files lib/some-file.js      # how many do yours miss? It only looks.
```
The target must be inside your home directory, the current directory or the temporary directory. The crew refuses any other folder, also behind a link.

## The first real shift
*It runs on 23 December 2026 from 9:32 to 16:32 IST. By day, because the Mac had no power during the night. Its log, its numbers and its newspaper will be here afterwards. Until then there is [a newspaper made from sample data](docs/sample/morning.html).*

## Let it work on your repository
You need `gh` and `tirion` signed in, and a SonarQube Cloud project with automatic analysis. Copy `.env.example` to `.env`, which explains every setting, and start the first night by hand:
```
npm run night -- --hours 8
```
After that, let cron or launchd start it every evening. On a Mac, put `caffeinate -is` in front so that the computer stays awake.

Every night after the first reads the ledgers of the ones before it. It merges a pull request that was only waiting for its checks, unless somebody else pushed to it or reviewed it. It does not ask again about a bug that was called harmless, or try again what it left to you, until the function changes. After you change the model or the settings, `npm run night -- --fresh` makes it forget all that for one night.

What it will never do: push to your default branch, change or delete a test that exists, touch a file outside its job, renovate a function whose holes are still open, or merge anything that SonarQube has not passed. When three jobs in a row fail, it rests instead of burning money.

## How the parts work together
- **[Tirion](https://github.com/tirioncode/tirion)** makes every code change at night, in a sandbox, in a worktree of its own, and with one file that it may write. The crew believes no claim: it plants the bugs again and counts.
- **[SonarQube Cloud](https://sonarcloud.io/project/overview?id=Kavya-Jain-coder_picomatch)** decides what gets renovated and what gets merged. When its gate fails, the findings go back into the same Tirion session.
- **[Omega](https://github.com/future-agi/omega)** keeps the crew going. Each job is a workflow with a checkpoint after every step, each running job holds a lease in the work queue, the workers hand over through mailboxes, and Tirion runs as a supervised subagent. A watchman starts the crew again when it dies, and it goes on at the step where it stopped.

## How it was built
From scratch, on 22 and 23 December 2026, for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift). Tirion wrote the code in `src/` and `test/`. Claude Code planned the work, wrote the briefs and the docs, reviewed what came back and merged it. All [briefs and reviews](docs/prompts) are here, and so is [the plan](docs/PLAN.md).

## Limits
- JavaScript and TypeScript only, and one job at a time.
- A bug that no test can notice looks like a hole until Tirion explains why it is harmless. A second session has to agree before the crew believes it.
- Functions with a complexity above 60 are left to a human.

## Licence
MIT
