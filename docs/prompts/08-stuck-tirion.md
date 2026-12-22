# Brief 8: a Tirion that hangs

The first real shift merged its first pull request after two minutes. Then the Locksmith's step stood still for nine. This is what happened (Tirion 0.6.0, macOS 27):

- For its sandbox, Tirion starts the helper `/usr/bin/log stream` at the same moment as the first shell command. This time the helper inherited the write end of the command's output pipe: `lsof` showed descriptor 278 of the helper leading to 277 of Tirion.
- The command ended after a moment and stayed as a zombie. The pipe never closed, so Tirion kept waiting for a command that was long over. It would have waited until its 30 minutes were up. In its events, `tool_progress` ticks once a second all that time.
- The drill then killed the crew. The new crew asked for the same session every five seconds, for almost four minutes and without a line in the log, because the old Tirion still held it.
- When I ended the helper, the pipe closed. Tirion went on at once and finished its work in seconds.

Only `src/coder.ts` should need to change, with its callers for the log lines. Another session changes the text of `locksmithTask` right now, so leave that function alone.

## 1. Notice it
- Start Tirion with `--format jsonl` and read its events as they come (`onStdoutChunk`). The answer comes from the result file only: standard output now holds events, so never take it for the answer.
- When nothing but `tool_progress` has come for five minutes, Tirion hangs. Some targets have a check that takes longer than that, so use three times the check's last duration if that is more.
- End that run with everything it started. Check that Omega's cancel really ends Tirion and its helpers, and end what is left of the run's own processes. Then open the same session again, with a prompt that says the last command hung and that asks to go on with the task.
- Do this once for each try. If the same try hangs again, it counts as stopped short.
- Write one line in the blotter each time, in plain words.

## 2. Don't wait for a dead crew's Tirion for long
- When Tirion says that another process holds the session, the message names its process id. Say in the blotter that the crew waits for the Tirion a former crew left behind.
- Mostly it finishes its work by itself. After two minutes, end it and reopen the session.
- Before you end a process by its id, make sure that its command line holds this very session id. An id can belong to a different program by then, and that must never be touched.

## Tests
Use a stand-in for Tirion and a mocked clock or very short limits: one that ticks for ever after a finished command; one that hangs twice; a slow command that is still within its time; a leftover that ends by itself; one that never ends; an id that belongs to a different program.

## Done when
`npm run check` passes. Also run the real thing once: in a scratch repository, give the real Tirion a small task through `Coder` and make sure that the events, the answer and the cost still arrive. Commit in steps. Tell me what you did not test.
