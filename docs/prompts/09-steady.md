# Brief 9: steady tests, and a quicker comeback

Two small things. Nothing else should change.

1. **A test that fails on slow machines.** On GitHub's Linux machine, "a slow machine does not count as an alarm, in a survey or in a confirmation" failed once with Node 22.18: 3 runs and `timed-out` where it expected 4 and `got-away` (run 51115779691). The baseline was so slow there that 3 seconds were not twice as long any more. Make it hold on a machine that is five times slower, without making the whole suite much longer. Then look for other tests that compare real durations, and tell me which you found.
2. **A new crew waits up to 20 seconds for a dead one.** `crew.lock` already proves that the old crew is gone, because only one crew can hold it. So the new one doesn't need to wait until the old lease on the job runs out. Take the job over at once when this crew holds the lock and the lease belongs to an earlier boot of the same night. Keep the lease as it is for everything else. The plug test should then pick the job up within a few seconds, and its line no longer needs "once the dead crew's hold on the job runs out".

## Done when
`npm run check` and `npm run plug-test` pass. Tell me what you did not test.
