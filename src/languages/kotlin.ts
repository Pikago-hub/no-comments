import type { CommentKind, Language, RawComment } from "../comments.ts";
import { blockKind, cStyleBody, nestedBlockEnd } from "./c-style.ts";
import { lineEnd } from "./scanning.ts";

export interface KotlinString {
  open: number;
  close: number;
  raw: boolean;
  parts: { start: number; end: number }[];
}

export interface KotlinScan {
  comments: RawComment[];
  strings: KotlinString[];
}

type Mode = { kind: "code"; braces: number } | { kind: "string" | "raw"; template: string; literal: KotlinString; partStart: number };

const MAX_CHAR_LITERAL = 12;

export const kotlin: Language = {
  handles: (path) => /\.kts?$/i.test(path),
  extract: (_path, text) => scanKotlin(text).comments,
  directives: [/^\s*ktlint-(disable|enable)(\s+([a-z-]+:)?[a-z][a-z-]*)*\s*$/],
};

export function scanKotlin(text: string): KotlinScan {
  const comments: RawComment[] = [];
  const strings: KotlinString[] = [];
  const push = (pos: number, end: number, kind: CommentKind) => comments.push({ pos, end, kind, body: cStyleBody(kind, text.slice(pos, end)) });
  const stack: Mode[] = [{ kind: "code", braces: 0 }];
  const endString = (mode: Mode & { kind: "string" | "raw" }, contentEnd: number, close: number) => {
    mode.literal.parts.push({ start: mode.partStart, end: contentEnd });
    mode.literal.close = close;
    stack.pop();
  };
  let i = 0;
  if (text.startsWith("#!")) {
    i = lineEnd(text, 0);
    push(0, i, "shebang");
  }
  while (i < text.length) {
    const mode = stack[stack.length - 1] ?? { kind: "code", braces: 0 };
    const ch = text[i];
    if (mode.kind !== "code") {
      if (text.startsWith(mode.template, i)) {
        mode.literal.parts.push({ start: mode.partStart, end: i });
        stack.push({ kind: "code", braces: 0 });
        i += mode.template.length;
      } else if (mode.kind === "string" && ch === "\\") {
        i += 2;
      } else if (mode.kind === "string" && (ch === '"' || ch === "\n")) {
        endString(mode, i, ch === '"' ? i + 1 : i);
        i++;
      } else if (mode.kind === "raw" && text.startsWith('"""', i)) {
        while (text[i] === '"') i++;
        endString(mode, i - 3, i);
      } else {
        i++;
      }
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const start = i;
      i = lineEnd(text, i);
      push(start, i, "line");
    } else if (ch === "/" && text[i + 1] === "*") {
      const start = i;
      i = nestedBlockEnd(text, i, text.length);
      push(start, i, blockKind(text, start));
    } else if (ch === '"') {
      const template = `${"$".repeat(Math.max(1, dollarPrefix(text, i)))}{`;
      const raw = text.startsWith('"""', i);
      const literal: KotlinString = { open: i, close: text.length, raw, parts: [] };
      strings.push(literal);
      i += raw ? 3 : 1;
      stack.push({ kind: raw ? "raw" : "string", template, literal, partStart: i });
    } else if (ch === "'") {
      i++;
      for (let steps = 0; i < text.length && text[i] !== "'" && steps < MAX_CHAR_LITERAL; steps++) i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (ch === "`") {
      i++;
      while (i < text.length && text[i] !== "`" && text[i] !== "\n") i++;
      i++;
    } else if (ch === "{") {
      mode.braces++;
      i++;
    } else if (ch === "}") {
      i++;
      if (mode.braces > 0 || stack.length === 1) {
        mode.braces--;
        continue;
      }
      stack.pop();
      const resumed = stack[stack.length - 1];
      if (resumed && resumed.kind !== "code") resumed.partStart = i;
    } else {
      i++;
    }
  }
  const unterminated = stack[stack.length - 1];
  if (unterminated && unterminated.kind !== "code") unterminated.literal.parts.push({ start: unterminated.partStart, end: text.length });
  return { comments, strings };
}

function dollarPrefix(text: string, quote: number): number {
  let count = 0;
  while (text[quote - 1 - count] === "$") count++;
  return count;
}
