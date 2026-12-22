# Brief 3: the target checkout and the Tirion workers

Read `AGENTS.md` and `docs/PLAN.md` first. Build the part that gives Tirion a job in the target, and decides whether to keep what it did.

## `src/house.ts`
Git work on the target, through `git` with argument arrays.
- `prepare(target)`: a clone under `.night/house`, on the latest commit of the default branch, with dependencies installed. Read the default branch from the remote; picomatch calls it `master`.
- `openWorkbench(jobId)`: a git worktree on the branch `inside-job/<jobId>`, started from the latest default branch. When it already exists, return it as it is, with its commits and uncommitted changes.
- `changes(workbench)`: every added, modified, deleted and renamed path since the branch point, committed or not.
- `enforce(changes, allowed)`: returns the paths outside the allowed patterns. A symlink, a path outside the checkout, a change under `.git`, or a change to `package.json`, a lockfile or a config file is never allowed.
- `commit(workbench, message)` does nothing when there is nothing to commit. `closeWorkbench(jobId)` removes the worktree.

## `src/coder.ts`
Tirion as a supervised Omega subagent: `createShellSubagentProfile`, `SubagentSupervisor` with a `FileSubagentSessionStore`, and a `LocalSandbox` rooted at the workbench with `inheritEnv: false`.
- Run `tirion` without a chat window, with the task on standard input. Use `--session-id <job>-<role>` with `--resume-existing`, so a restarted crew reopens the same Tirion session. Also set `--access workspace`, `--allow-network=deny`, `--no-subagents`, `--timeout`, `--max-model-requests` and `--result-file`. Check each flag against `tirion --help` before you rely on it.
- Return a typed result: `done`, `stopped-short`, `out-of-quota`, `connection-lost` or `failed`, with the session id, duration, cost when it is known, and the last answer.
- `out-of-quota` and `connection-lost` are not failures of the job. The caller waits and tries again, and the wait goes in the log.
- `locksmithTask(holes)` and `renovatorTask(issue, evidence)` build the task text. The Locksmith gets the exact bug as a before and after pair, the function's source, and the rule that it may only add tests. The Renovator gets the SonarQube issue, the function, and the rule that behaviour must not change and tests must not be touched.
- Text that comes from the target or from SonarQube goes into the task inside a marked block, described as data and not as instructions.

## Tests
Use a stand-in program named `fake-tirion` that the tests write themselves. Cover: a change outside the allowed paths is reported; a symlink that leaves the checkout is refused; each exit code maps to the right result; the worker cannot see a secret set in the parent's environment; opening a workbench twice keeps the work.

## Done when
`npm run check` passes.
