import type { CommentKind } from "../comments.ts";

export function blockKind(text: string, start: number): CommentKind {
  return text[start + 2] === "*" && text[start + 3] !== "/" ? "doc" : "block";
}

export function cStyleBody(kind: CommentKind, raw: string): string {
  if (kind === "shebang") return raw;
  if (kind === "line") return raw.slice(2);
  return raw
    .replace(/^\/\*\*?/, "")
    .replace(/\*\/$/, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*+(?!\/) ?/, ""))
    .join("\n");
}

export function blockEnd(text: string, start: number, limit: number): number {
  const close = text.indexOf("*/", start + 2);
  return close < 0 || close + 2 > limit ? limit : close + 2;
}

export function nestedBlockEnd(text: string, start: number, limit: number): number {
  let nesting = 0;
  let i = start;
  while (i < limit) {
    if (text.startsWith("/*", i)) {
      nesting++;
      i += 2;
    } else if (text.startsWith("*/", i)) {
      nesting--;
      i += 2;
      if (nesting === 0) return i;
    } else {
      i++;
    }
  }
  return limit;
}
