# Nights that are only published

This repository publishes the files of its nights in `runs/`, but not their ledgers, which git ignores. Whoever clones it and starts a first night on a project of their own reads in the newspaper that the crew could not use the ledgers of several earlier nights. Nothing is wrong there: those nights were never theirs.

1. A folder without a ledger is not an earlier night of this crew. `readPast` leaves it out without a word: it is neither in `nights` nor in `unreadable`, and the log has no line about it.
2. A ledger that is there but cannot be used is told as today.
3. The names of new nights stay as they are: a published folder still counts there, so that no night writes into it.

Test all three. Look for other places that expect a ledger in every folder of `runs/`, such as the watchman, and tell me what you find there instead of changing it.

Keep to the rules in `docs/prompts/20-rules-for-agents.md`. A real shift is running on this computer. Start no crew outside your tests, and end no process that you did not start. Run the type check and the test files that you touch, but not `npm run check`: GitHub runs it for the pull request. One commit is enough.
