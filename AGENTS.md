# Inside Job: notes for the agent

A night crew of Omega agents that breaks into a codebase (plants small bugs) to find out where its tests are blind, has Tirion wire an alarm there (a test that catches the bug), and only then lets Tirion fix the SonarQube issues in that code. Nothing merges until SonarQube passes it. Read `docs/PLAN.md` before you design anything.

## Runtime
- Node 22.18 or later, ESM, TypeScript run directly by Node. There is no build step.
- Only erasable TypeScript syntax: no enums, namespaces or parameter properties. Import local files with their `.ts` extension.
- SQLite is `node:sqlite`. Tests are `node:test` with `node:assert/strict`.

## Dependencies
- Allowed: `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, `@babel/parser`, `typescript`, `@types/node`.
- Never install anything from the `@omega` scope. Omega's docs write `@omega/core`; here it is always `@future-agi/omega-core`.
- When you are unsure of an Omega API, read the `.d.ts` files in `node_modules/@future-agi/omega-core`. Do not guess.

## Quality
- `npm run check` (type check, then tests) must pass before you say a task is done.
- SonarQube's gate must pass with no new issues: cognitive complexity of 15 or less per function, no nested ternaries, no empty catch blocks, no dead code.
- Start child processes with an argument array, never a shell string built from data.
- Every step that changes the outside world (branch, commit, pull request, merge) must be safe to run twice.

## Honesty
- Everything under `runs/` comes from a real shift. Never write a sample, simulated or edited log there.
- A stand-in used in a test or in the keyless plug test says so in its name and in its output.

## Secrets and commits
- Secrets come from the environment. Never print, log or commit one. `.env` is ignored by git.
- One logical change per commit, one line in the imperative, under 72 characters.
