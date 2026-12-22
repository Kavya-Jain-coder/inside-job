# Review of brief 4

Your two clients are good, and your guess about SonarQube's answers was right: two real pull requests on SonarQube Cloud have exactly those fields (`pullRequests[].key`, `commit.sha`, `projectStatus.conditions[].metricKey`, `errorThreshold`, `actualValue`). Please change the following, with a test for each.

1. **The default branch is not always `main`.** Picomatch uses `master`. Read it once from GitHub (`defaultBranchRef`), use it as the base of every pull request, and refuse to push to it.
2. **Replace the rule about forks.** Refusing a repository that has forks would stop the crew as soon as anyone forks it. Refuse instead when the signed-in account cannot write to the repository (`viewerPermission` is not `WRITE`, `MAINTAIN` or `ADMIN`), and keep the exact comparison with the configured name. Never let `gh` fall back to a fork's parent.
3. **An unreachable SonarQube during `waitForGate`** is an outage like a 5xx: keep trying until the limit, then return `none`.
4. **GitHub's own checks.** The fork runs the target's tests on Node 12 and 24 for every pull request, and GitHub will be set to require them. Add `waitForChecks(pullRequest, headCommit, { limitMinutes, pollMs })`, which returns `passed`, `failed` or `none` for exactly that commit, with the name, result and link of each check. It has passed only when no check is pending or failed and GitHub reports that the pull request can be merged. Add `failedLog(check)`, which returns the last 60 lines of a failed GitHub Actions job, or null when there are none.
5. **A gate can pass while the pull request adds issues**, because it looks at ratings. Add `issues` to the result of `waitForGate`: the open issues of that pull request, read while the analysed commit is still the head. The crew will refuse to merge a pull request that adds any.

Stay within `src/inspector` and `test/inspector`. Finish only when `npm run check` passes.
