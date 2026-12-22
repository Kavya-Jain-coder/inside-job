# Brief 4: the Inspector's tools

Read `AGENTS.md` and `docs/PLAN.md` first. Build the two clients the Inspector uses. No model calls here.

## `src/inspector/sonar.ts`
A small client for SonarQube Cloud's web API, using `fetch`. The base URL and token come from config, and the token is optional because public projects can be read without one.
- `openIssues(project, { pullRequest? })`: every unresolved issue, following pages, as key, rule, severity, message, file, line and effort.
- `gate(project, { pullRequest })`: `passed`, `failed` or `none`, with each condition's metric, threshold and actual value.
- `waitForGate(project, pullRequest, headCommit, options)`: polls until SonarQube reports an analysis of exactly that commit, then returns the gate. A result for an older commit is never accepted. It gives up after a limit from config and returns `none`, which the crew treats as not passed.
- Retry on 429 and 5xx with a growing delay. Any other error is reported with its status and path, and never with the token.

## `src/inspector/github.ts`
A wrapper over the `gh` command, run with argument arrays. Every function is safe to run twice.
- `pushBranch(copy, branch)`: never forces, and never accepts the default branch.
- `ensurePullRequest({ branch, title, body })`: returns the open pull request for that branch, or creates it.
- `mergeWhenPassed({ pullRequest, headCommit, gate })`: refuses unless the gate passed for that same commit. When the pull request is already merged, it returns the existing merge commit.
- `closeWithReason(pullRequest, reason)`.
- Refuse any repository other than the one in config, and refuse one that is a parent of a fork, so nothing can reach the upstream project.

## Tests
Use a local HTTP server and a stand-in `gh` script written by the test. Cover: paging; an analysis of an older commit is not accepted; a gate of `none` never merges; creating twice gives one pull request; merging twice gives one merge; the token appears in no error or log; the upstream repository is refused.

## Done when
`npm run check` passes.
