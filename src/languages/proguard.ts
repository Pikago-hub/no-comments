import type { Language, RawComment } from "../comments.ts";

export const proguard: Language = {
  handles: (path) => /(\.pro|(^|\/)proguard[\w.-]*\.(txt|cfg))$/i.test(path),
  extract: proguardComments,
  directives: [],
};

function proguardComments(_path: string, text: string): RawComment[] {
  const comments: RawComment[] = [];
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") {
      quote = null;
    } else if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      const end = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i);
      comments.push({ pos: i, end, kind: "line", body: text.slice(i + 1, end) });
      i = end - 1;
    }
  }
  return comments;
}
