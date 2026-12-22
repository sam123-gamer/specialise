/** Fuzzy matching for the command palette. Kept free of the DOM so it can be tested. */

/** How well one word matches: its letters in order, better when together or at the start of words. Null when it doesn't. */
function word(needle: string, hay: string): number | null {
  const whole = hay.indexOf(needle);
  if (whole !== -1) return 100 + (whole === 0 ? 40 : /[^a-z0-9]/.test(hay[whole - 1] ?? "") ? 20 : 0) - Math.min(whole, 30);
  let score = 0, from = 0, last = -2;
  for (const letter of needle) {
    const at = hay.indexOf(letter, from);
    if (at === -1) return null;
    const starts = at === 0 || /[^a-z0-9]/.test(hay[at - 1] ?? "");
    // A letter lost in the middle of a word, with nothing beside it, is chance rather than a match.
    if (!starts && at !== last + 1) score -= 4;
    score += starts ? 8 : at === last + 1 ? 5 : 1;
    last = at;
    from = at + 1;
  }
  return score > 0 ? score : null;
}

export function score(query: string, text: string): number | null {
  const hay = text.toLowerCase();
  let total = 0;
  for (const needle of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const found = word(needle, hay);
    if (found === null) return null;
    total += found;
  }
  return total;
}

/** The items that match, best first. Ties keep their order. */
export function rank<T>(query: string, items: readonly T[], textOf: (item: T) => string): T[] {
  return items.flatMap((item) => {
    const found = score(query, textOf(item));
    return found === null ? [] : [{ item, found }];
  }).sort((a, b) => b.found - a.found).map(({ item }) => item);
}
