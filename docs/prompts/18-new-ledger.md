# A new ledger that somebody else opens at the same moment

When two programs open the same new ledger at the same moment, one of them can die with "database is locked". The switch to WAL mode needs the database for itself, and SQLite refuses it at once, without the five seconds of patience that every other lock gets. Three threads that opened 300 new ledgers together saw it 10 times on this computer. On GitHub it killed a stand-in crew, so the test "a crew that outlived its watchman is watched and stopped, not doubled" waited for an event that never came. A `status` in the moment in which a night starts could do the same to a real one.

1. Opening a ledger waits for that lock as long as for any other, and after that fails with SQLite's own error, as today.
2. An error of another kind is still thrown at once, and the database is closed then, as today.
3. Nothing changes for a ledger that is in WAL mode already, or that is opened with `readOnly`.

Test it: several threads or processes open new ledgers together, in so many rounds that the test fails without your change every time you try it, and passes with it. It should take a few seconds at most. And a ledger whose lock is never released: opening it fails after the wait, not before, and does not hang. Do not make the test wait the full five seconds for that if there is a simple way around it.

Only `src/ledger.ts` and its test should need a change. A real shift is running on this computer, and so is a night on this very repository. Start no crew outside your tests, and end no process that you did not start. Run single test files while you work, and `npm run check` once, at the end. Commit with a plain message that says what changed, without trailers.
