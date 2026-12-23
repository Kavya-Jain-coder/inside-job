# An audit that needs no settings

The README asks strangers to check our log with one command, `npm run audit -- runs/<night>`. On a fresh copy without a `.env` it confirms every pull request and every merge, and then says "cannot check: SONAR_PROJECT is not set" for every gate. The gates are what a stranger wants to check most.

1. **The audit finds SonarQube's project in the log**, as it finds the repository there. From now on the `clock-in` event names it as `project`, next to `repo`. The logs that we have do not, but every `checks` event holds GitHub's check of SonarQube with a link such as `https://sonarcloud.io/dashboard?id=Kavya-Jain-coder_picomatch&pullRequest=9`. When `clock-in` does not name the project, take it from those links, and only from links to the SonarQube that the settings name (`SONAR_HOST_URL`, by default `https://sonarcloud.io`).
2. **The log comes before the settings**, as with the repository. Somebody with a project of their own in `.env` still checks our night against ours. Only when the log names no project does `SONAR_PROJECT` count.
3. **Nothing is guessed.** When the links name more than one project, or something that cannot be a project's key (letters, digits, `-`, `_`, `.` and `:`, with at least one that is no digit), the audit falls back to `SONAR_PROJECT`, and without it says "cannot check" with the reason.
4. **The audit says whom it asks**, in its first line: `Asks GitHub about <repository> and SonarQube about <project>.` So nobody has to trust that a log leads to the right place.

Test each of these with a small log, among them a log whose links lead to another host. Run it on `runs/2026-12-23-2` without any settings as well: all 18 entries are confirmed there, if GitHub and SonarQube can be reached.

Update `docs/EVENTS.md`. Keep to the rules in `docs/prompts/20-rules-for-agents.md`, because our own code has to meet them, too.

A real shift is running on this computer. Start no crew outside your tests, and end no process that you did not start. Run single test files while you work, and `npm run check` once, at the end. Commit in small steps.
