# The highest complexity counts

The crew leaves the SonarQube issues of a function with a complexity above 60 to a human. Tonight it planned to refactor `parse()` in picomatch, which has 380. We read that in its plan and stopped it.

SonarQube had reported two complexities whose innermost named function is `parse()`: 380 for the function itself, and 20 for a callback without a name inside it. `sortIssues` in `src/crew/plan.ts` keeps one number for each function, and the last one it reads wins, so 20 did.

1. When several complexities are reported for the same function, the highest counts, whatever their order.
2. A function inside one that is too complex is still left to the human as well. That works already, once the number is right. Test it with a function that has a name inside a function with two such issues.
3. Look for other places that keep one issue or one number for each function and could lose another one the same way. Fix them if the fix is as small as this one, and tell me about the others.

Write the test first, with the issues in both orders, and see it fail. Keep to the rules in `docs/prompts/20-rules-for-agents.md`. A real shift is running on this computer. Start no crew outside your tests, and end no process that you did not start. Run the type check and the test files that you touch, but not `npm run check`: GitHub runs it for the pull request. One commit is enough.
