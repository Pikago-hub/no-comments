import type { Language, RawComment } from "../comments.ts";
import { hashComment, lineEnd } from "./scanning.ts";

export const envExample: Language = {
  handles: (path) => /(?:^|\/)\.env(?:\.[\w-]+)*\.(?:example|sample|template|dist)$/i.test(path),
  extract: envExampleComments,
  directives: [],
};

function envExampleComments(_path: string, text: string): RawComment[] {
  const comments: RawComment[] = [];
  let assigned = false;
  let atValueStart = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === "\n" || ch === "\r") {
      assigned = false;
      atValueStart = false;
      i++;
    } else if (ch === "#" && (i === 0 || /\s/.test(text[i - 1] ?? ""))) {
      const end = lineEnd(text, i);
      comments.push(hashComment(text, i, end));
      i = end;
    } else if (ch === "=" && !assigned) {
      assigned = true;
      atValueStart = true;
      i++;
    } else if (atValueStart && (ch === '"' || ch === "'" || ch === "`")) {
      i = quotedValueEnd(text, i);
      atValueStart = false;
    } else if (ch === " " || ch === "\t") {
      i++;
    } else {
      atValueStart = false;
      i++;
    }
  }
  return comments;
}

function quotedValueEnd(text: string, quote: number): number {
  let i = quote + 1;
  while (i < text.length) {
    if (text[quote] === '"' && text[i] === "\\") i += 2;
    else if (text[i] === text[quote]) return i + 1;
    else i++;
  }
  return text.length;
}
