# The Morning After, No. 3 | Wednesday 23 December 2026 | the crew worked alone for 25 min
**Burglar plants 1942 bugs in picomatch; 0 of the missed ones now set off an alarm.** A night crew spent 25 min alone in Kavya-Jain-coder/picomatch on Wednesday 23 December 2026. The burglar planted 1942 bugs, and the tests, 2254 of them passing when the night began, caught 1895. The bad news is the locksmith's: 0 missed bugs now set off an alarm. The tests missed 47 bugs before the night and still miss 43 now.
- **Needs you:** 2 decisions, 1 of them only in the paper
  - **Fix scan(): Refactor this function to reduce its Cognitive Complexity from 208 to the 15 allowed** The complexity of scan() is 208. Above 60 the crew only adds tests, so its SonarQube issues are yours. No pull request was opened.
- **Police blotter:** 16:35 lib/scan.js, line 105, continue; was left out (no alarm yet); 16:36 lib/parse.js, line 111, continue; was left out (no alarm yet); and 6 more in the paper.
- **Renovations:** Fix analyzeRepeatedExtglob(): Refactor this function to reduce its Cognitive Complexity from 16 to…; Fix analyzeRepeatedExtglob(): Use \`.includes()\` instead of \`.some()\` when checking value existence; and 4 more in the paper.
- **Corrections:** The crew gave up on 1 job and left it to you. 1 job was not finished when the shift ended. 2 proofs failed: a test was red on the real code, or missed a planted bug.
- **Weather:** Clear. Of 6 pull requests, SonarQube's gate passed on 6. 6 SonarQube fixes merged. SonarQube's total went from 41 to 34 open issues, 7 fewer.
- **Shift notes:** Restarts: 0; Finished steps that ran twice: 0; Waits: 0; Tirion sessions: 8; At list prices: $0.83.
- **Big numbers:** 1,942 planted, 47 missed before the night, 43 missed now. “Missed now” counts the newest look at each file. The crew looked again at 6 places between 16:42 and 16:58.
Check it: `npm run audit -- runs/2026-12-23-3`
