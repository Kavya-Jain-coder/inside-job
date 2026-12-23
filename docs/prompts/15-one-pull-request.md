# One pull request in the morning

Most teams let nothing into their default branch that no human has looked at. There the crew fails today: GitHub refuses the merge, the job counts as failed, the crew closes its own finished pull request (`#close` in `src/crew/job.ts`), and after three jobs it rests. Leaving every job's pull request open is no way out. The alarms of one function share a test file, so the pull requests would conflict, and nobody merges 60 of them before the first coffee.

So a night gets a second way to end. The crew merges its proven jobs into a branch of its own, by the same rule as today, and the night ends in **one pull request into the default branch, which only a human merges**.

Checked today: SonarQube Cloud analyses a pull request into any branch and fails its gate on a mistake. Without admin rights, GitHub tells whether a branch wants an approval: `refUpdateRule { requiredApprovingReviewCount }` of the branch's `ref` in GraphQL covers classic protection, and `repos/OWNER/NAME/rules/branches/BRANCH` covers rulesets (type `pull_request`, `required_approving_review_count`).

## The setting
1. `INSIDE_JOB_MERGE` and `--merge` take `crew` or `human`. Without it the crew merges, as today, unless the default branch wants an approval: then it is `human`, and the log says why. An explicit `crew` on such a branch is refused at clock-in, before anything costs money. The choice is made once, at clock-in, and is in that event, so that a crew that was killed keeps it.

## The branch of the night
2. With `human`, the crew creates a branch at clock-in, named after the night, from the newest commit of the default branch. From then on it is the base of everything: workbenches, pull requests, merges, looks. `mergeWhenPassed` stays the only way to merge, and in this mode it refuses a pull request into the default branch.
3. The night's pull request is opened right after the first merge, so that it is there even if the computer never comes back. Its title counts what is in it, such as "Inside Job, 23 December 2026: 14 alarms and 2 repairs". Its text has one line for each job with a link to its pull request, the repairs first, because they change the code and the alarms only add tests. Both are up to date after every merge. Use the REST API for that, because `gh pr edit` can fail on repositories with classic projects. The crew never merges or closes this one.
4. At the end the crew waits for SonarQube's gate and GitHub's checks on the last commit of the night's branch, as patiently as for a job, but not past the overtime. The answer is an event of its own kind.

## The nights after it
5. While such a pull request is open, no new night begins, in either mode. The crew says in one line which one it waits for and ends without an error, and leaves nothing behind that a later night or the report could take for a night. A crew that was killed does not wait for its own.
6. Once a human has merged it, everything goes on as today. When a human closed it, that night's work is thrown away: its merged jobs do not count in the story so far, and their holes may be found and closed again. What it learnt about harmless bugs stays.

## What the human reads
7. "Needs you" begins with it: "Merge pull request 45", with the number of jobs and what SonarQube and GitHub said about its last commit. When one of them said no, or nothing, it is "Look at pull request 45" with the reason. Once, near the big numbers, the paper says that all this is on the branch of the night until then. The bulletin says it too.
8. SonarQube reports issues of the default branch only. In this mode nobody asks for its last word: the paper says that repairs are confirmed only after your merge, and does not count them as fixes. Its line numbers also belong to the code before the night's repairs, so find the place by the function and by the text of the line, not by the number alone.
9. `npm run audit` checks the merges into the branch as before. For the night's pull request it checks that it goes into the default branch, and that head and gate are as logged.

## Proof
10. Test a whole night in this mode with the stand-ins, killed once between the first merge and the night's pull request, and once while the crew waits for the last gate. In the end there is one pull request, nothing was done twice, and the default branch is at the commit where it was at clock-in. Test a default branch that wants an approval, and a next night after open, merged and closed.
11. Without the setting, on a branch that wants no approval, every existing test passes unchanged. Update `.env.example` and `docs/EVENTS.md`. I take care of the README.

## How to work
A real shift is running on this computer, in `/Users/kavyajain/inside-job-work/night`, on the clone `/Users/kavyajain/inside-job-work/picomatch`. Never write in either, never start a crew outside your tests, and end no process that you did not start.

Run single test files while you work. Run `npm run check` and then `npm run plug-test` once, at the end, one after the other. Commit each part on its own.
