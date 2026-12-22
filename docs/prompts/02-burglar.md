# Brief 2: the Burglar

Read `AGENTS.md` and `docs/PLAN.md` first. Build the part that plants bugs and sees whether the target's tests notice.

## `src/burglar/mutate.ts`
`findWaysIn(file, text)` parses JavaScript or TypeScript with `@babel/parser` (add it as a dependency; TypeScript 7 no longer offers a parser to import) and returns one entry per possible bug: start, end, original, replacement, kind, line, and the name and line range of the enclosing function.

Kinds: comparison (`===` and `!==`, `<` and `<=`, `>` and `>=`), logic (`&&` and `||`), arithmetic (`+` and `-`, but never string concatenation), boolean literals, a negated `if` condition, and a numeric literal plus one. Skip types, imports and enum members. The order is stable, and each entry has a key: the SHA-256 of the path, the file's hash, the position, the replacement and the test suite's hash.

## `src/burglar/breakin.ts`
- `openScratchCopies(target, count)` makes working copies under `.night/scratch`, with `node_modules` linked. The target itself is never modified.
- `breakIn(copy, wayIn, options)` writes the bug, runs the target's test command, restores the file even when something throws, and returns the verdict. The limit is the larger of 5 seconds and four times the baseline. Past it, the whole process group is killed and the verdict is `timed-out`, which counts as caught.
- `survey(waysIn, options)` runs them across the copies and records each verdict in the ledger as soon as it is known. A key already in the ledger is skipped. That is what makes a killed survey continue where it stopped.
- Refuse to start when the baseline run is not green, and say why.

## Tests
Use a tiny target written by the test itself, with one well-tested function and one poorly tested function. Cover: the hole is found; the well-tested function has none; an endless loop times out and leaves no process behind; the source is byte-for-byte unchanged afterwards; a survey stopped half way and started again runs no break-in twice.

## Done when
`npm run check` passes, and `node src/cli.ts survey --target <path> --files lib/utils.js` prints the number planted, caught and missed.
