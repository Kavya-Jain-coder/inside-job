# Review of brief 3

Very careful work. We checked your open points with the real Tirion 0.6.0: `usage.session.estimated_usd_micros` is right, and a busy session says `runs in another Tirion process (pid N); try again once it ends there`, which your pattern matches. First merge `main` into this branch, then make these changes, with a test for each.

1. **The default branch is not always `main`.** Picomatch uses `master`. Read it from the remote and use it everywhere, with no name assumed. The brief on `main` now says so.
2. **A used-up plan is not recognised.** On a Claude plan the message reads `You've hit your session limit`, `You've hit your limit`, `You've hit your usage limit` or `You've reached your … limit for this week`. Your pattern misses all but the third, so the crew would count failed jobs and stop the night. Recognise them.
3. **Who does the work is a setting.** Add `INSIDE_JOB_CODER_PROFILE`, `INSIDE_JOB_CODER_MODEL` and `INSIDE_JOB_CODER_EFFORT` to the config, and pass them as `--build-provider-profile`, `--build-base-model` and `--reasoning-effort`. Anything unset is left to Tirion's own settings.
4. **The Locksmith only adds.** Give `enforce` an option that allows new files only. A job gets one new file, named by the crew and given in the task, such as `test/alarm.parse-1208.js`. Add `alarmFile(workbench, name)`, which picks the folder and extension that the target's own tests use. The task says that this one file is the only file the Locksmith may write.
5. **Read the Locksmith's verdict on each bug.** `--output-schema` is refused for a Claude plan, so ask for a JSON block at the end of the answer: for each bug its number, the test that catches it or null, and the reason it is harmless or null. Parse it into `WorkerResult`. An answer without a readable block is not a failure, because the crew's own proof decides. It only means that no bug was called harmless.
6. **The oldest Node version counts.** Both tasks name the versions that the target supports, from `engines` in its `package.json`, and say that new code must run on the oldest one.
7. **What the plan covered.** The result file also has `subscription_covered_usd_micros`. Return it, so the report can say that a cost is an estimate at list prices and that the plan covered it.
8. `INSIDE_JOB_CHECK_COMMAND`, by default the test command, is the target's full check, linter included. The survey uses the fast test command, and the crew runs the full check once for each job. Only add the setting here.

Stay within `src/house.ts`, `src/coder.ts`, `src/config.ts`, `.env.example` and their tests. Finish only when `npm run check` passes.
