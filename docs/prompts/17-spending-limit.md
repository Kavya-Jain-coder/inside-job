# A limit for what a night may cost

Nobody leaves a crew alone with an open wallet. In the first real shift, 84 Tirion sessions cost $12.05 at list prices, and the most expensive one $0.50. But a crew that works on another project, with another model, can cost ten times that, and today nothing stops it before the shift ends.

1. `INSIDE_JOB_MAX_COST` and `--max-cost` take an amount in US dollars. Without it there is no limit, as today.
2. The cost of a night is the sum that the newspaper gives "at list prices". Use one function for both, and read it from the ledger, so that a crew that was killed does not get a fresh wallet.
3. Once the limit is reached, no new job begins, and nobody is asked for a second opinion. The job under way is finished first, because half a job is money thrown away, so a night can cost one job more than the limit. After that the night goes on as if no job were left: the last look costs nothing, and then the crew keeps watch.
4. When Tirion gives no price for a session, nobody can keep the limit. Then the crew takes no new job either, and says why. Without a limit, a missing price changes nothing.
5. The log says once that the limit is reached, with the amount and the number of jobs that are left, as an event of its own kind. The newspaper has it in the shift notes, and in the corrections when jobs were left because of it. The chat message has it too.
6. Find out whether the crew's own thinking (`src/crew/agents.ts`) has a price that it could add. If not, `.env.example` says that the limit covers the coding sessions only.

Test it: a night that reaches its limit after the second of several jobs, killed right after that and started again; a session without a price, with and without a limit; an amount that is no amount. Without the setting, every existing test passes unchanged. Update `.env.example` and `docs/EVENTS.md`. I take care of the README.

A real shift is running on this computer. Start no crew outside your tests, and end no process that you did not start. Run single test files while you work, and `npm run check` once, at the end. Commit in small steps.
