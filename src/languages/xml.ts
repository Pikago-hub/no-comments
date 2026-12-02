import type { Language, RawComment } from "../comments.ts";

const OPEN = "<!--";
const CLOSE = "-->";
const SKIPPED: [string, string][] = [
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
];

export const XML_DIRECTIVES: RegExp[] = [/^\s*suppress\s+[A-Z]\w*(\s*,\s*[A-Z]\w*)*\s*$/];

export const xml: Language = {
  handles: (path) => /\.xml$/i.test(path),
  extract: xmlComments,
  directives: XML_DIRECTIVES,
};

function xmlComments(_path: string, text: string): RawComment[] {
  const comments: RawComment[] = [];
  let i = 0;
  while (i < text.length) {
    const comment = text.indexOf(OPEN, i);
    if (comment < 0) break;
    const skipped = SKIPPED.map(([open, close]) => ({ start: text.indexOf(open, i), close })).filter((s) => s.start >= 0 && s.start < comment);
    const first = skipped.sort((a, b) => a.start - b.start)[0];
    if (first) {
      const end = text.indexOf(first.close, first.start);
      i = end < 0 ? text.length : end + first.close.length;
      continue;
    }
    const close = text.indexOf(CLOSE, comment + OPEN.length);
    const end = close < 0 ? text.length : close + CLOSE.length;
    comments.push({ pos: comment, end, kind: "markup", body: text.slice(comment + OPEN.length, close < 0 ? end : close) });
    i = end;
  }
  return comments;
}
