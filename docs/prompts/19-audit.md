# An audit that a hiccup cannot spoil

A judge runs `npm run audit -- <folder>` to see whether our log is true. On the log of the first real shift it took more than a minute, because it asks GitHub about 123 pull requests one after the other. And when the connection was gone for a moment, 2 of 368 entries came back as "cannot check: TLS handshake timeout", although nothing was wrong with them.

1. A question to GitHub or SonarQube that fails because of the connection, a timeout, a rate limit or a server error is asked again, three times in all, with a pause that grows. Only then the entry cannot be checked, with the last reason. An answer that says no, such as a missing pull request, a missing right or a login that is needed, is not asked again.
2. The audit asks GitHub about several pull requests at the same time, but never about more than 8. Each pull request is still asked for once. The entries keep the order of the log, and the output stays the same.
3. Before the line about the longest gap, one line sums it up: how many entries are confirmed, how many differ and how many cannot be checked. `368 entries confirmed, none differs, none could not be checked` is the idea. Find better words, and keep them right for 0, 1 and many.
4. The exit code stays as it is.

Look first at how the crew decides that an error is only a hiccup (`src/inspector/`), and use that if it fits, instead of writing it twice. Test it with a `gh` that fails twice and then answers, one that always fails, one that says no, and one that counts how many of itself run at once.

Only `src/audit.ts` and its test should need a change. A real shift is running on this computer, and so is a night on this very repository. Start no crew outside your tests, and end no process that you did not start. Run single test files while you work, and `npm run check` once, at the end. Commit with plain messages that say what changed, without trailers.
