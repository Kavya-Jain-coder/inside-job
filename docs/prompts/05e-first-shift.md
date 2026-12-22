# What the first real shift showed

The crew's first real shift ran for 24 minutes: eight pull requests, seven of them merged, one planned kill. `npm run audit` confirmed every line. Its ledger is in `/Users/kavyajain/inside-job-work/night/runs/2026-12-22-1` (only read it). Merge `main` first: it now holds the new kinds of bugs and one alarm file for each function. Then:

1. **A finished pull request was left open.** The gate and the checks of pull request 9 passed at 22:20:04, and the crew clocked out at 22:20:05. At clock-out, start no new job, but let a job that already has a pull request finish, for up to ten minutes. In the morning nobody wants to press a button the crew was about to press.
2. **"Missed now" said 10 and should have said 6.** A bug that a job finds "caught by now", because an earlier alarm catches it too, no longer gets past the tests. Count it that way, and let the blotter say which alarm file or job took care of it if the ledger knows.
3. **Reversed conditions read badly.** "`a && (b || c…` became `!(a && (b || c…`" makes the reader compare two long lines. Say that the condition `a && (b || c…` was turned round. This goes for the pull request, the blotter and the log.
4. **Titles should speak to people.** "Fix javascript:S930 in matcher() near line 90" means nothing to most. Put SonarQube's own sentence into the title of the pull request and the job, shortened at a word: "Fix matcher(): This function expects no arguments, but 1 was provided". The rule stays in the text below.
5. **`BUGS_PER_BATCH` is too small.** picomatch now has 1,933 ways in. With 1,500 the biggest file, and its SonarQube issues with it, would wait until all other files are done. Make it 3,000.

## Done when
`npm run check` passes with `main` merged in. Render the newspaper of the real shift with the new code into a temporary folder and tell me what its headline and "Needs you" say. Tell me what you did not test.
