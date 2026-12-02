import ts from "typescript";
import type { Language, RawComment } from "../comments.ts";
import { blockKind, cStyleBody } from "./c-style.ts";

export const json: Language = {
  handles: (path) => /\.(?:json|jsonc|json5)$/i.test(path) || /(?:^|\/)\.(?:babelrc|swcrc)$/.test(path),
  extract: (_path, text) => jsonCommentsBetween(text, 0, text.length),
  directives: [],
};

export function jsonCommentsBetween(text: string, start: number, limit: number): RawComment[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text, undefined, start, limit - start);
  const comments: RawComment[] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    const pos = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    const kind = token === ts.SyntaxKind.SingleLineCommentTrivia ? "line" : blockKind(text, pos);
    comments.push({ pos, end, kind, body: cStyleBody(kind, text.slice(pos, end)) });
  }
  return comments;
}
