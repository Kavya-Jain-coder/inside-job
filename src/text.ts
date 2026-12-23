/** Cuts off every character at the end that `ending` matches. It looks at each one once, which `/[.,]+$/` does not. */
export function withoutEnding(text: string, ending: RegExp): string {
  let end = text.length;
  while (end > 0 && ending.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/** Code in Markdown. The fence must be longer than any run of backticks inside. */
export function codeSpan(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const space = longest === 0 ? '' : ' ';
  return `${fence}${space}${code}${space}${fence}`;
}

/** A short form of a name for files, branches and ids: words joined by single hyphens. It can be empty. */
export function inSlug(name: string): string {
  // After the first step no two hyphens stand side by side, so there is at most one at each end.
  return name.replaceAll(/\W+/g, '-').replaceAll(/^-|-$/g, '').slice(0, 40);
}
