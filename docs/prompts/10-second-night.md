# Brief 10: the second night

This crew does a chore that comes back every night. But each night starts as if it were the first. It asks again about bugs that were called harmless, tries again what a human has to decide, and forgets a pull request that stayed open. After a week that would drive any team mad.

Everything a new night has to know is in the ledgers of the earlier ones, in the same `runs` folder and for the same `repo`. Read them at clock-in, newest first, and add no new file for it. A ledger that is missing, damaged or written by an older version of this code must never stop a night: say so in one line and go on without it.

1. **Harmless stays harmless.** A bug whose last opinion was "harmless" gets no job as long as the text of its function is the same. Find it with the rule of `findAgain`. If the function has changed, ask again. The paper counts it among the harmless ones and says since when.
2. **What waits for a human keeps waiting.** Don't try a job again that an earlier night left to a human, as long as its function is the same. "Needs you" lists it after the new ones, with the date since when it has been waiting.
3. **Yesterday's pull requests come first.** Before the first survey, look at each open pull request that an earlier night opened and didn't finish. When its head is still the commit the crew pushed, and SonarQube's gate and GitHub's checks have passed for it, merge it by the same rule as always. Otherwise leave it alone and name it under "Needs you". Never touch one that has a commit or a review from somebody else. There is a real case to look at: pull request 9 of `Kavya-Jain-coder/picomatch`, from the run in `/Users/kavyajain/inside-job-work/night/runs/2026-12-22-1`. Look at it only, because the crew will finish it itself tonight.
4. **`night --fresh`** ignores the earlier nights, for people who changed the model or the settings and want everything tried again.
5. **The story so far.** From the second night on, the paper has one line with the totals of all nights: bugs that no longer get past the tests, SonarQube fixes, merged pull requests.

`npm run audit` has to confirm a merge of a pull request that an earlier night opened.

## Tests
Two nights in a row in the test town: a harmless bug is not asked about twice, and is again after its function changed; a job for a human is not repeated; an open pull request that has passed is merged first, and one that somebody else touched is left alone; `--fresh`; a damaged old ledger.

## Done when
`npm run check` and, once `main` is merged in, `npm run plug-test` pass. Tell me what you did not test.
