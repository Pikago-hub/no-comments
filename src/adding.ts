import type { Comment } from "./comments.ts";

export function addedComments(before: Comment[], after: Comment[]): Comment[] {
  const beforeKeys = before.map((c) => normalize(c.text));
  const afterKeys = after.map((c) => normalize(c.text));
  const excess = countDifference(afterKeys, beforeKeys);
  if (excess.size === 0) return [];
  const matched = matchedAfterIndices(beforeKeys, afterKeys);
  const chosen = new Set<number>();
  for (const [key, count] of excess) {
    const positions = afterKeys.flatMap((k, i) => (k === key ? [i] : []));
    const unmatched = positions.filter((i) => !matched.has(i));
    const fallback = positions.filter((i) => matched.has(i)).reverse();
    for (const i of [...unmatched, ...fallback].slice(0, count)) chosen.add(i);
  }
  return after.filter((_, i) => chosen.has(i));
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function countDifference(more: string[], less: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const k of more) counts.set(k, (counts.get(k) ?? 0) + 1);
  for (const k of less) counts.set(k, (counts.get(k) ?? 0) - 1);
  return new Map([...counts].filter(([, n]) => n > 0));
}

function matchedAfterIndices(before: string[], after: string[]): Set<number> {
  const rows = before.length + 1;
  const cols = after.length + 1;
  const table = new Int32Array(rows * cols);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      table[i * cols + j] =
        before[i] === after[j]
          ? (table[(i + 1) * cols + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * cols + j] ?? 0, table[i * cols + j + 1] ?? 0);
    }
  }
  const matched = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      matched.add(j);
      i++;
      j++;
    } else if ((table[(i + 1) * cols + j] ?? 0) >= (table[i * cols + j + 1] ?? 0)) i++;
    else j++;
  }
  return matched;
}
