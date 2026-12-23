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
- **The Night Editor** prints a newspaper for the morning, with a short list of what needs you. The same news comes as a message for your team chat, and as a radio bulletin that a Mac can read to you: `say -v Daniel -f runs/<night>/bulletin.txt`.

## What it did on 23 December 2026
<a href="https://kavya-jain-coder.github.io/inside-job/runs/2026-12-23-1/morning.html"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/front-page-dark.png">
  <img alt="The front page of The Morning After" src="docs/front-page.png">
</picture></a>

It ran by day, because the Mac had no power during the night. Nobody answered a question or touched the crew while it worked.

| | On picomatch | On our own code |
| --- | --- | --- |
| Worked alone | 6 hours and 59 minutes, 9:32 AM to 4:32 PM IST | 1 hour and 30 minutes, 1:06 PM to 2:36 PM IST |
| Ran out of work, then kept watch | at 2:08 PM | at 2:21 PM |
| Small bugs planted / missed by the tests | 1,942 / **428** | 66 / **13** |
| Missed bugs that set off an alarm now | **381** | 10 |
| Pull requests merged, each through SonarQube's gate | **123** | 5 |
| SonarQube issues repaired, and confirmed as gone after the merge | 0 | 0 |
| Killed and restarted | once, as planned | once, as planned |
| Finished steps that ran twice | 0 | 0 |
| Left for a human | 1 | 1 |
| Tirion at list prices | $23.01 | $0.43 |

While that shift was running, a second crew worked on this very repository, on the file that writes the newspaper's sentences. Tirion had tested that file well, and 13 of 66 small bugs still went unnoticed. Its pull requests ended in [one for a human](https://github.com/Kavya-Jain-coder/inside-job/pull/11), and a human merged it. Here is [the log](runs/2026-12-23-2/night-shift.log).

| Do not take our word for it | |
| --- | --- |
| It ran unattended for more than six hours | [The log of the shift](runs/2026-12-23-1/night-shift.log). Its longest silence was 9 minutes and 1 second |
| The log is true | `npm run audit -- runs/2026-12-23-1` asks GitHub and SonarQube about every pull request, merge and gate in it: all 368 confirmed |
| It survives a pulled plug | `npm run plug-test`, without an account. GitHub runs it on Linux for every change. In the real log: killed at 11:30:00 in the middle of merging pull request 81, back at that step two seconds later, merged once |
| Tirion writes every change | [The pull requests](https://github.com/Kavya-Jain-coder/picomatch/pulls?q=is%3Apr+is%3Amerged). The log names the Tirion session of each |
| Nothing merges without SonarQube | One function decides: `mergeWhenPassed` in [`src/inspector/github.ts`](src/inspector/github.ts) |
| Omega keeps it going | Workflow and checkpoints in [`src/crew/job.ts`](src/crew/job.ts), queue and shift in [`src/crew/shift.ts`](src/crew/shift.ts), leases in [`src/crew/lease.ts`](src/crew/lease.ts) |

## See it for yourself
You need macOS or Linux, and Node 22.18 or later. Only two of these need an account: `--live` a signed-in Tirion, and the audit a signed-in `gh`.
```
npm ci
npm run plug-test                                                        # pulls the plug on a crew in the middle of a job, in half a minute
npm run plug-test -- --live                                              # the same with the real Tirion, in about two minutes
npm run survey -- --target examples/tiny-house --files lib/house.js      # plants 31 bugs; the tests miss 12
npm run survey -- --target ../your-project --files lib/some-file.js      # how many do yours miss? It only looks.
npm run audit -- runs/2026-12-23-1                                       # asks GitHub and SonarQube whether our log is true
```
The target must be inside your home directory, the current directory or the temporary directory. The crew refuses any other folder, also behind a link.

## Let it work on your repository
You need `gh` and `tirion` signed in, and a SonarQube Cloud project with automatic analysis. Copy `.env.example` to `.env`, which explains every setting, and start the first night by hand:
```
npm run night -- --hours 8
```
After that, let launchd or cron start it every evening. Give them the `PATH` of your shell, because neither knows it. On a Mac, put `caffeinate -is` in front so that the computer stays awake. With `--max-cost 20`, no new job begins once Tirion has cost $20 at list prices. Our longest shift cost $23.01.

**Does your team review everything?** Then the night ends in one pull request. With `--merge human`, or when your default branch requires a review, the crew merges its proven jobs into a branch of its own, each through the same gate. In the morning one pull request waits for you, [like this one](https://github.com/Kavya-Jain-coder/inside-job/pull/11), and no new night begins before you have merged or closed it. Node.js, Vite, React, ESLint and TypeScript all ask for a review before anything reaches their default branch. Your checks have to run on pull requests into any branch for this, not only into the default one. SonarQube can confirm the repairs only after your merge, so the paper does not call them fixed.

Every night after the first reads the ledgers of the ones before it. It merges a pull request that was only waiting for its checks, unless somebody else pushed to it or reviewed it. It does not ask again about a bug that was called harmless, or try again what it left to you, until the function changes. After you change the model or the settings, `npm run night -- --fresh` makes it forget all that for one night.

What it will never do: push to your default branch, change or delete a test that was there before it, touch a file outside its job, renovate a function whose holes are still open, or merge anything that SonarQube has not passed. When three jobs in a row fail, it rests instead of burning money.

## How the parts work together
- **[Tirion](https://github.com/tirioncode/tirion)** makes every code change at night, in a sandbox, in a worktree of its own, and with one file that it may write. The crew believes no claim: it plants the bugs again and counts.
- **[SonarQube Cloud](https://sonarcloud.io/project/overview?id=Kavya-Jain-coder_picomatch)** decides three times: what gets renovated, what gets merged, and what counts as fixed. When its gate fails, the findings go back into the same Tirion session. After the merge the crew asks whether the issue is really gone. If it is not, Tirion gets one more try, and then it is your turn.
- **[Omega](https://github.com/future-agi/omega)** keeps the crew going. Each job is a workflow with a checkpoint after every step, each running job holds a lease in the work queue, the workers hand over through mailboxes, and Tirion runs as a supervised subagent. A watchman starts the crew again when it dies, and it goes on at the step where it stopped.

## How it was built
From scratch, on 22 and 23 December 2026, for the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift). Tirion wrote the code in `src/` and `test/`. [This table](docs/prompts/README.md) has every part, what Tirion was told, and what it cost. When SonarQube turned our own gate red, Tirion fixed [all eleven findings](https://github.com/Kavya-Jain-coder/inside-job/pull/1) in the code and switched none of them off. Then we held our own code to [Sonar's rules for code that agents write](https://docs.sonarsource.com/sonarqube-cloud/standards/ai-code-assurance/quality-profiles-for-agentic-ai) as well, and Tirion fixed [the 87 places](https://github.com/Kavya-Jain-coder/inside-job/pull/20) that broke them. Claude Code planned the work, wrote the briefs and the docs, reviewed what came back and merged it. [The plan](docs/PLAN.md) is here, too. In the video, two open models helped: [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) reads the radio bulletin, and [Whisper](https://github.com/openai/whisper) sets the captions to the spoken words.

## Limits
- JavaScript and TypeScript only, and one job at a time.
- A bug that no test can notice looks like a hole until Tirion explains why it is harmless. A second session has to agree before the crew believes it.
- Functions with a complexity above 60 are left to a human.
- Some rules want newer JavaScript than a project supports. Tirion may then refuse: it changes nothing and says why, and the newspaper puts it on your list.
- The Burglar knows small mistakes only. Tests that catch all of them can still miss a wrong idea.
- Tirion 0.6.0 sometimes waits forever for a command that has ended, 6 times in these shifts. The crew ends it after five silent minutes and goes on in the same session.

## Licence
MIT
