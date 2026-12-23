# An issue that cannot be fixed here

SonarQube now looks at our target with a stricter profile. Some of its rules ask for newer JavaScript than the target may use: `at()`, `replaceAll()` and `?.` do not run on Node 12, and picomatch still supports Node 12. A good Renovator then changes nothing and says why.

Today the crew takes that for a failure. It answers "No file was changed" and asks Tirion twice more. After three such jobs in a row it rests for half an hour, although nothing is wrong with the world or with the crew.

## What to build

1. **The Renovator may refuse.** Its task says when: only when every way to meet the rule would break one of the rules of the task, because it needs something that the oldest supported Node does not have, or because it changes the behaviour or the public interface. It looks for another way first, because there often is one that an old Node understands. To refuse, it leaves every file as it was and ends its answer with one JSON block, `{ "cannot": "…" }`: in one or two sentences, what stands in the way, and what a human would have to decide.
2. **The crew believes a refusal only when no file was changed.** Next to a change, the block means nothing, and the proof decides as always. No change and no block is a failed try, as today. A refusal counts on every try, also when Tirion has taken its own change back.
3. **A refusal ends the job at once** as `needs-human`, with Tirion's words as the reason. The `job-finished` event says in a field of its own that it was a refusal, so that nobody has to read it out of the words. Words from Tirion can hold anything, so they are cut and cleaned like its reasons for harmless bugs.
4. **A refusal is no failure.** The breaker leaves it out: it neither adds to the failures in a row nor ends them.
5. **The newspaper lists all refusals as one decision**, as it does with the bugs called harmless: how many SonarQube issues Tirion says it cannot fix here, that a human can lift what stands in the way or accept the issues in SonarQube, and a list further down with the place, the rule and the reason of each. One refusal alone reads well, too. The chat message and the bulletin count them as one decision. Without a refusal, every text stays as it is, to the byte.
6. **The next night does not ask again** until the function changes, as with everything else that was left to the human. See whether that is so already, and test it.

## Tests

A refusal on the first try: one Tirion session, no pull request, the reason in the event. A refusal next to a changed file, and an empty try without a block: as today. A refusal on the second try, after the first one was taken back. Four refusals in a row, and no rest; two failures, a refusal, a failure, and a rest. The newspaper with one refusal and with three. The next night. A kill between the refusal and the end of the job: nobody asks twice. An answer with a broken block, or with a `cannot` that is no text.

Update `docs/EVENTS.md`. Keep to the rules in `docs/prompts/20-rules-for-agents.md`, because our own code has to meet them, too: no nested templates or ternaries, `replaceAll` for global patterns, sets for lists that are only searched.

A real shift is running on this computer. Start no crew outside your tests, and end no process that you did not start. Run single test files while you work, and `npm run check` once, at the end. Commit in small steps.
