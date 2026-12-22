# What the third shift showed

The third real shift worked: two kills, one planned and one by hand, nothing done twice, and 32 holes became 0. But its paper counts unfairly. `lib/utils.js` has 55 places for a bug, and the paper says "110 bugs planted, 68 caught, 32 missed". The last look planted the same 55 again. On the real night this would double the headline number, and a reader who does the sum would stop trusting the page.

1. **Every place for a bug counts once a night.** `planted`, `caught`, `timedOut` and `missedBefore` come from the first look at each file, so that planted = caught + missed before the night, always. Everything planted in a later look, at a function after a renovation or at the whole file at the end, belongs to `plantedAgain` and appears only in the shift notes ("Planted again to check: 55"). This holds for the big numbers, the lead, the headline facts for the Night Editor, `morning.md`, `bulletin.txt` and the terminal's last lines. A bug that was planted for the first time in renovated code is a later look too, and a hole found there still shows in "missed now" and in the blotter.
2. **The last line of a job says what really happened.** The log said "Catch 4 bugs the tests missed in isWindows() near line 20: merged. 1 of 1 planted bug caught", because three of the four were caught by then. Use the title that the pull request has.
3. **One bug is one mistake.** With a single row in its table the pull request says "Someone could have made this mistake in …".

Check it with a copy of the ledger of that night, `/Users/kavyajain/inside-job-work/night/runs/2026-12-22-3` (read only, never write there): the paper has to say 55 planted, 23 caught, 32 missed, 0 missed now. The second night, `runs/2026-12-22-2`, has to stay at 1,281 planted, 991 caught and 290 missed.

Finish when `npm run check` and `npm run plug-test` pass. The computer is short of memory, so run them one after the other.
