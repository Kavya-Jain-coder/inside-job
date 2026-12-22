# Inside Job

A night crew that breaks into a codebase, wires the alarms, and only then lets anyone renovate.

AI agents can refactor your code overnight, and "all tests passed" sounds like proof. It isn't, if the tests would have missed the mistake. So this crew tests the tests first:

1. **The Burglar** plants small bugs, one at a time, in a scratch copy. Each one the tests miss is a hole.
2. **The Locksmith** (Tirion) writes a test that is green on the real code and red on that bug.
3. **The Renovator** (Tirion) may fix a SonarQube issue only in code whose holes are closed.
4. **The Inspector** opens the pull request. Nothing merges until SonarQube passes it.
5. **The Night Editor** writes the morning paper.

[Omega](https://github.com/future-agi/omega) runs the crew through the night and picks it up again after a crash. [Tirion](https://github.com/tirioncode/tirion) writes every code change.

> **Status, 22 December 2026:** being built during the [Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift). The survey, the workers, and the SonarQube and GitHub parts exist and are tested. The crew that joins them is next. The results of the first real night will replace this note.

## Try the part that works
Node 22.18 or later.
```
npm ci
npm run check
node src/cli.ts survey --target ../your-project --files lib/some-file.js
```

The plan is in [docs/PLAN.md](docs/PLAN.md). The briefs and reviews that Tirion worked from are in [docs/prompts](docs/prompts).

## Licence
MIT
