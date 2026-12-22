# Brief 1: foundation

Read `AGENTS.md` and `docs/PLAN.md` first. Build the project's base. No agents yet.

## Build
- `package.json`: name `inside-job`, private, ESM, `engines.node` `>=22.18.0`, MIT. Scripts: `check` (type check, then tests), `test`, `test:coverage` (lcov to `coverage/lcov.info`). Install the three `@future-agi` Omega packages, and `typescript` and `@types/node` for development.
- `tsconfig.json`: strict, `noEmit`, `erasableSyntaxOnly`, `allowImportingTsExtensions`, `noUncheckedIndexedAccess`.
- `LICENSE` (MIT), `.gitignore` (`node_modules`, `.env`, `.night`, `coverage`), `.env.example` with every variable and a one-line comment for each.
- `src/config.ts`: reads flags and environment into one validated, frozen object. An invalid value fails at once with a message that names the variable and what it accepts.
- `src/ledger.ts`: the only file that touches SQLite. WAL mode with `synchronous = FULL`. Tables:
  - `boots`: one row per process start, with pid, start time and whether it was a clock-in or a restart
  - `breakins`: one row per finished break-in, with a unique key, file, line, function, original, replacement, verdict (`caught`, `got-away`, `timed-out`), duration and boot
  - `jobs`: kind, title, payload, state, outcome, reason, pull request, merge commit
  - `checkpoints`: job, sequence, body
  - `handoffs`: job, from role, to role, note
  - `events`: time, role, job, kind, message, data
- `src/log.ts`: `log(role, message, data)` writes one event to the ledger, one JSON line to `events.jsonl`, and one readable line to `night-shift.log` as `2026-12-23 02:14:07  burglar    got in at lib/parse.js:1208`. Append only.

## Tests
Cover: config errors name the variable; a second `breakins` insert with the same key is refused; the ledger survives being reopened; the three log outputs agree.

## Done when
`npm run check` passes from a clean clone.
