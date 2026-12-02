import type { Language, RawComment } from "../comments.ts";
import { blockEnd, cStyleBody } from "./c-style.ts";
import { BIOME_IGNORE, PRETTIER_IGNORE, SOURCE_MAPPING_URL } from "./pragmas.ts";

export const CSS_DIRECTIVES: RegExp[] = [
  /^\s*stylelint-(?:disable|enable)(?:-line|-next-line)?(?:\s+[\w/@-]+(?:\s*,\s*[\w/@-]+)*)?(?:\s+--\s.*)?\s*$/,
  PRETTIER_IGNORE,
  SOURCE_MAPPING_URL,
  BIOME_IGNORE,
  /^!?\s*purgecss\s+(?:start\s+ignore|end\s+ignore|ignore(?:\s+current)?)\s*$/,
  /^\s*autoprefixer\s*:\s*(?:off|on|ignore next)\s*$/,
];

export const css: Language = {
  handles: (path) => /\.css$/i.test(path),
  extract: (_path, text) => cssCommentsBetween(text, 0, text.length),
  directives: CSS_DIRECTIVES,
};

export function cssCommentsBetween(text: string, start: number, limit: number): RawComment[] {
  const comments: RawComment[] = [];
  let i = start;
  while (i < limit) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "*") {
      const end = blockEnd(text, i, limit);
      comments.push({ pos: i, end, kind: "block", body: cStyleBody("block", text.slice(i, end)), spaceMatters: true });
      i = end;
    } else if (ch === '"' || ch === "'") {
      i = stringEnd(text, i, limit);
    } else if (ch === "\\") {
      i += 2;
    } else if (isUnquotedUrl(text, i)) {
      const close = text.indexOf(")", i);
      i = close < 0 || close >= limit ? limit : close + 1;
    } else {
      i++;
    }
  }
  return comments;
}

function stringEnd(text: string, quote: number, limit: number): number {
  let i = quote + 1;
  while (i < limit) {
    const ch = text[i];
    if (ch === "\\") i += 2;
    else if (ch === text[quote]) return i + 1;
    else if (ch === "\n" || ch === "\r") return i;
    else i++;
  }
  return limit;
}

function isUnquotedUrl(text: string, at: number): boolean {
  if (!/^url\(/i.test(text.slice(at, at + 4)) || /[\w-]/.test(text[at - 1] ?? "")) return false;
  const first = /^\s*(.)/.exec(text.slice(at + 4, at + 64))?.[1];
  return first !== '"' && first !== "'";
}
