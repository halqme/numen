export interface RankedMatch<T> {
  item: T;
  score: number;
}

const SCORE = {
  emptyQuery: 0,
  exact: 0,
  prefix: 1,
  wordPrefix: 2,
  subsequenceBase: 10,
  description: 50,
} as const;

/** Strong prefix/word hits that may auto-dispatch a local slash command. */
export const STRONG_SLASH_MATCH_MAX = SCORE.wordPrefix;

function normalize(text: string): string {
  return text.trim().toLowerCase();
}

function subsequenceScore(haystack: string, needle: string): number | null {
  if (needle.length === 0) return 0;
  let hi = 0;
  let gaps = 0;
  let last = -1;
  for (let ni = 0; ni < needle.length; ni++) {
    const ch = needle[ni] ?? "";
    let found = -1;
    for (let i = hi; i < haystack.length; i++) {
      if (haystack[i] === ch) {
        found = i;
        break;
      }
    }
    if (found === -1) return null;
    if (last >= 0) gaps += found - last - 1;
    last = found;
    hi = found + 1;
  }
  return gaps;
}

export function rankSlashMatches<T>(
  items: readonly T[],
  query: string,
  getText: (item: T) => string,
  getExtra?: (item: T) => string,
): RankedMatch<T>[] {
  const q = normalize(query);
  const ranked: RankedMatch<T>[] = [];

  for (const item of items) {
    const name = normalize(getText(item));
    const extra = getExtra ? normalize(getExtra(item)) : "";
    if (q.length === 0) {
      ranked.push({ item, score: SCORE.emptyQuery });
      continue;
    }
    if (name === q) {
      ranked.push({ item, score: SCORE.exact });
      continue;
    }
    if (name.startsWith(q)) {
      ranked.push({ item, score: SCORE.prefix });
      continue;
    }
    const words = name.split(/[^a-z0-9]+/).filter(Boolean);
    if (words.some((w) => w.startsWith(q))) {
      ranked.push({ item, score: SCORE.wordPrefix });
      continue;
    }
    const sub = subsequenceScore(name, q);
    if (sub !== null) {
      ranked.push({ item, score: SCORE.subsequenceBase + sub });
      continue;
    }
    if (extra.includes(q)) {
      ranked.push({ item, score: SCORE.description });
    }
  }

  ranked.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return getText(a.item).localeCompare(getText(b.item));
  });
  return ranked;
}
