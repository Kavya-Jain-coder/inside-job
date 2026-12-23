# 13: Two tests that failed now and then

Two short tasks, each in a Tirion session of its own. The first test had found a real gap in the crew, the second one was wrong itself.

## Wait until killed processes are gone

A test fails now and then on GitHub's Linux machines: "a Tirion that hangs twice on one try is stopped short" in test/coder.test.ts finds a helper that is still running.

The reason is in src/coder.ts. endWhatIsLeft() sends SIGKILL and returns at once, so the crew goes on while those processes may still be there, for a moment, until the system has cleared them away. Let it wait until every process it has killed is gone, all at the same time and with the same limit as untilGone(). Say in its comment that it waits.

Change nothing else. The tests already ask for this, so none has to change. Run npm run typecheck and node --test test/coder.test.ts, then commit it as one commit with a short message.

## Replace the stand-ins' files in one step

The test "a job with an open pull request is finished after clock-out time, and no other one starts" hung on GitHub until its limit of four minutes.

The reason is in the tests, not in the crew. setScript() in test/crew/town.ts overwrites script.json in place, and this test calls it again every 100 ms. The stand-in for SonarQube (src/plug/stand-ins.ts) reads that file on every request. When it reads in the moment when the file is empty, JSON.parse throws, the stand-in dies, and the crew waits for it to come back.

Let setScript() and setGitHub() replace their file in one step: write the text to a new file in the same directory, then rename it over the old one. One small helper for both, with a comment that says why. In the test itself, release the gate only once.

Change nothing else. Run npm run typecheck, npm run lint if there is one, and node --test test/crew/overtime.test.ts. Leave the full check to GitHub, which runs it on the pull request. Then commit it as one commit with a short message.
