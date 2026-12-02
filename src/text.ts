export function firstLine(text: string, max = 120): string {
  const [first = ""] = text.split("\n");
  const trimmed = first.trim();
  const clipped = trimmed.length > max ? `${trimmed.slice(0, max - 3)}...` : trimmed;
  return text.includes("\n") ? `${clipped} ...` : clipped;
}

export interface LineIndex {
  starts: number[];
  lineOf(pos: number): number;
  lineEndOf(line: number): number;
}

export function lineIndex(text: string): LineIndex {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return {
    starts,
    lineOf(pos) {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((starts[mid] ?? 0) <= pos) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
    lineEndOf: (line) => (line + 1 < starts.length ? (starts[line + 1] ?? 1) - 1 : text.length),
  };
}

export function listOf(items: string[]): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "");
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function isBlank(text: string): boolean {
  return !/[^ \t\n\f\v]/.test(text);
}
