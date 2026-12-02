import ts from "typescript";
import type { CommentKind, Language, RawComment } from "../comments.ts";
import { blockEnd, blockKind, cStyleBody } from "./c-style.ts";
import { BIOME_IGNORE, PRETTIER_IGNORE, SOURCE_MAPPING_URL } from "./pragmas.ts";

export type ScriptDialect = "js" | "ts" | "tsx";

const DIALECT_KINDS: Record<ScriptDialect, ts.ScriptKind> = { js: ts.ScriptKind.JS, ts: ts.ScriptKind.TS, tsx: ts.ScriptKind.TSX };

const SCRIPT_KINDS: [RegExp, ts.ScriptKind][] = [
  [/\.tsx$/i, ts.ScriptKind.TSX],
  [/\.jsx$/i, ts.ScriptKind.JSX],
  [/\.(js|mjs|cjs)$/i, ts.ScriptKind.JS],
  [/\.(ts|mts|cts)$/i, ts.ScriptKind.TS],
];

export const JAVASCRIPT_DIRECTIVES: RegExp[] = [
  /^\s*eslint-(disable|enable)(-next-line|-line)?(\s|$)/,
  /^\s*eslint-env\s+\S/,
  /^\s*eslint\s+[@\w/-]+\s*:/,
  /^\s*globals?\s+[\w$]+(\s*:\s*\w+)?(\s*,\s*[\w$]+(\s*:\s*\w+)?)*\s*$/,
  /^\s*@ts-(expect-error|ignore|nocheck|check)\b/,
  /^\/\s*<(reference|amd-module|amd-dependency)\b/,
  PRETTIER_IGNORE,
  BIOME_IGNORE,
  /^\s*(istanbul|c8|v8)\s+ignore\s+(next|if|else|file|start|stop)\b/,
  /^\s*@(jsx|jsxImportSource|jsxRuntime|jsxFrag)\s+\S/,
  /^\s*[#@]__(PURE|NO_SIDE_EFFECTS)__\s*$/,
  /^\s*webpack[A-Z]\w*\s*:/,
  /^\s*@vite-ignore\s*$/,
  /^\s*@(vitest|jest)-environment\s+\S+\s*$/,
  SOURCE_MAPPING_URL,
];

export const typescript: Language = {
  handles: (path) => scriptKindOf(path) !== undefined,
  interpreters: /^(?:node|nodejs|bun|deno|tsx|ts-node)$/,
  extract: (path, text) => commentsIn(path, text, scriptKindOf(path) ?? ts.ScriptKind.TS),
  directives: JAVASCRIPT_DIRECTIVES,
};

export function scriptKindOf(path: string): ts.ScriptKind | undefined {
  return SCRIPT_KINDS.find(([pattern]) => pattern.test(path))?.[1];
}

export function parseScript(path: string, text: string, kind: ts.ScriptKind): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
}

export function scriptCommentsBetween(text: string, start: number, limit: number, dialect: ScriptDialect): RawComment[] {
  return commentsIn("inline", text.slice(start, limit), DIALECT_KINDS[dialect]).map((c) => ({ ...c, pos: c.pos + start, end: c.end + start }));
}

function commentsIn(fileName: string, text: string, kind: ts.ScriptKind): RawComment[] {
  const sourceFile = parseScript(fileName, text, kind);
  const found = new Map<number, RawComment>();
  const push = (pos: number, end: number, commentKind: CommentKind) => {
    if (!found.has(pos)) found.set(pos, { pos, end, kind: commentKind, body: cStyleBody(commentKind, text.slice(pos, end)) });
  };
  const scanTrivia = (from: number, to: number) => {
    let i = from;
    while (i < to) {
      const ch = text[i] ?? "";
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === "/" && text[i + 1] === "/") {
        const start = i;
        i = scriptLineEnd(text, i, to);
        push(start, i, "line");
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        const start = i;
        i = blockEnd(text, i, to);
        push(start, i, blockKind(text, start));
        continue;
      }
      if (i === 0 && ch === "#" && text[1] === "!") {
        i = scriptLineEnd(text, i, to);
        push(0, i, "shebang");
        continue;
      }
      i++;
    }
  };
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(sourceFile);
    if (children.length === 0) {
      if (node.kind === ts.SyntaxKind.JsxText) return;
      const start = node.getStart(sourceFile);
      if (start > node.pos) scanTrivia(node.pos, start);
      return;
    }
    for (const child of children) visit(child);
  };
  visit(sourceFile);
  return [...found.values()].sort((a, b) => a.pos - b.pos);
}

function scriptLineEnd(text: string, start: number, limit: number): number {
  let i = start;
  while (i < limit && !ts.isLineBreak(text.charCodeAt(i))) i++;
  return i;
}
