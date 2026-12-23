# How Tirion built this

Tirion wrote the code in `src/` and `test/`: 30 sessions with `claude-opus-5-6`, $155.55 at list prices, covered by a Claude plan. Each session had a worktree of its own, and got its orders from the files below:

```
tirion -C ../inside-job-work/14 --prompt "Carry out the brief in docs/prompts/14-last-word.md. …" \
  --session-id build-14 --resume-existing --access workspace
```

Claude Code wrote the briefs and read what came back. What it found went back into the same session, as a review.

| What Tirion built | What it was told | Sessions | At list prices |
| --- | --- | ---: | ---: |
| The foundation: settings, ledger, log | [brief](01-foundation.md) | 1 | $1.15 |
| The Burglar, who plants the bugs | [brief](02-burglar.md), [review](02b-burglar-review.md) | 1 | $3.71 |
| The scratch copies, and Tirion as a worker | [brief](03-house-and-coder.md), [review](03b-house-and-coder-review.md) | 1 | $6.56 |
| The Inspector: pull requests, gate, merge | [brief](04-inspector.md), [review](04b-inspector-review.md) | 1 | $4.24 |
| The crew on Omega: workflow, queue, shift, and a memory of earlier nights | [brief](05-crew.md), [the shift](05c-shift.md), [review](05d-shift-review.md), [after the first rehearsal](05e-first-shift.md), [the second night](10-second-night.md) | 2 | $54.77 |
| The thinking agents | [brief](05a-agents.md) | 1 | $1.83 |
| The watchman and the audit | [brief](05b-watchman-and-audit.md) | 1 | $2.40 |
| The morning paper | [brief](06a-report.md), [review](06a-report-review.md) | 1 | $8.52 |
| The plug test | [brief](06b-proof.md) | 1 | $3.58 |
| More tricks for the Burglar | [brief](07-tricks-and-files.md) | 1 | $4.05 |
| What to do when Tirion hangs | [brief](08-stuck-tirion.md) | 1 | $3.14 |
| Steadier tests, and a quicker comeback | [brief](09-steady.md), [review](09b-steady-review.md) | 1 | $4.81 |
| SonarQube's red gate on our own code, and two tests that failed now and then | [the gate](11-own-gate.md), [the tests](13-two-jumpy-tests.md) | 2 | $3.79 |
| A fairer count after the third rehearsal | [brief](12-fair-count.md) | 2 | $3.38 |
| SonarQube confirms every repair | [brief](14-last-word.md) | 1 | $6.54 |
| A whole night as one pull request | [brief](15-one-pull-request.md) | 1 | $19.00 |
| Pull requests that notify nobody by accident | [brief](16-at-and-hash.md) | 1 | $1.40 |
| A spending limit | [brief](17-spending-limit.md) | 1 | $2.97 |
| A new ledger that two programs open at once | [brief](18-new-ledger.md) | 1 | $0.93 |
| An audit that a hiccup cannot spoil | [brief](19-audit.md) | 1 | $1.22 |
| Our own code under Sonar's rules for agents | [brief](20-rules-for-agents.md) | 1 | $2.40 |
| Issues that cannot be fixed here | [brief](21-refusal.md) | 1 | $2.78 |
| An audit that needs no settings | [brief](22-audit-without-settings.md) | 1 | $0.88 |
| Published nights that nobody continues | [brief](23-published-nights.md) | 1 | $1.45 |
| The highest complexity counts | [brief](24-highest-complexity.md) | 1 | $0.69 |
| A paper that also fits a night of repairs | [brief](25-night-of-repairs.md) | 1 | $4.70 |
| What Tirion noticed along the way | [brief](26-noticed.md) | 1 | $4.67 |

The numbers come from `tirion sessions list --json`. The tests that the crew wrote for this repository at night are not in them.
