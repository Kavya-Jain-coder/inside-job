/** Cuts off every character at the end that `ending` matches. It looks at each one once, which `/[.,]+$/` does not. */
export function withoutEnding(text: string, ending: RegExp): string {
  let end = text.length;
  while (end > 0 && ending.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/** A short form of a name for files, branches and ids: words joined by single hyphens. It can be empty. */
export function inSlug(name: string): string {
  // After the first step no two hyphens stand side by side, so there is at most one at each end.
  return name.replaceAll(/\W+/g, '-').replaceAll(/^-|-$/g, '').slice(0, 40);
}
