import type { Language, RawComment } from "../comments.ts";
import { PINNED_VERSION, PRETTIER_IGNORE } from "./pragmas.ts";
import { hashComment, lineBreakLength, lineEnd, nextLineStart } from "./scanning.ts";

interface BlockScalar {
  parentIndent: number;
  explicitIndent: number | null;
}

const BLOCK_HEADER = /^[|>](?:[+-]([1-9])?|([1-9])[+-]?)?(?:[ \t]+#.*|[ \t]*)$/;
const COLLECTION_ENTRY = /^[-?][ \t]+/;
const PINNED_ACTION = /^[ \t]*(?:-[ \t]+)?uses:[ \t]*(["']?)[^\s"'#@]+@[^\s"'#]+\1[ \t]+$/;

const YAML_DIRECTIVES: RegExp[] = [
  /^\s*yaml-language-server:\s*\$schema=\S+\s*$/,
  /^\s*yamllint\s+(?:disable|enable)(?:-line)?(?:\s+rule:[\w-]+)*\s*$/,
  PRETTIER_IGNORE,
  PINNED_VERSION,
];

export const yaml: Language = {
  handles: (path) => /\.ya?ml$/i.test(path) || /(?:^|\/)\.prettierrc$/.test(path),
  extract: (_path, text) => yamlComments(text).map((comment) => (isStrayVersion(text, comment) ? { ...comment, inert: true } : comment)),
  directives: YAML_DIRECTIVES,
};

function isStrayVersion(text: string, comment: RawComment): boolean {
  const lineStart = Math.max(text.lastIndexOf("\n", comment.pos - 1), text.lastIndexOf("\r", comment.pos - 1)) + 1;
  return PINNED_VERSION.test(comment.body) && !PINNED_ACTION.test(text.slice(lineStart, comment.pos));
}

function yamlComments(text: string): RawComment[] {
  const comments: RawComment[] = [];
  let i = 0;
  let lineStart = 0;
  let flowDepth = 0;
  let scalarCanStart = true;
  let afterJsonLikeNode = false;
  let pendingBlockScalar: BlockScalar | null = null;
  const isBlank = (ch: string | undefined) => ch === undefined || ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
  while (i < text.length) {
    const ch = text[i] ?? "";
    const header = scalarCanStart && flowDepth === 0 && (ch === "|" || ch === ">") ? BLOCK_HEADER.exec(text.slice(i, lineEnd(text, i))) : null;
    if (ch === "\n" || ch === "\r") {
      i += lineBreakLength(text, i);
      if (pendingBlockScalar) i = blockScalarEnd(text, i, pendingBlockScalar);
      pendingBlockScalar = null;
      lineStart = i;
      scalarCanStart = true;
      afterJsonLikeNode = false;
    } else if (ch === " " || ch === "\t") {
      i++;
    } else if (ch === "#" && (i === lineStart || isBlank(text[i - 1]))) {
      const end = lineEnd(text, i);
      comments.push(hashComment(text, i, end));
      i = end;
    } else if (scalarCanStart && (ch === "'" || ch === '"')) {
      i = quotedEnd(text, i);
      scalarCanStart = false;
      afterJsonLikeNode = true;
    } else if (header) {
      const explicitIndent = header[1] ?? header[2];
      const prefix = text.slice(lineStart, i);
      const parentIndent = blockParentIndent(prefix.trim().length > 0 ? prefix : previousContentLine(text, lineStart));
      pendingBlockScalar = { parentIndent, explicitIndent: explicitIndent === undefined ? null : Number(explicitIndent) };
      i++;
      scalarCanStart = false;
    } else if (scalarCanStart && (ch === "-" || ch === "?") && isBlank(text[i + 1])) {
      i++;
    } else if (scalarCanStart && (ch === "&" || ch === "!")) {
      while (i < text.length && !isBlank(text[i])) i++;
    } else if (i === lineStart && text.startsWith("---", i) && isBlank(text[i + 3])) {
      i += 3;
    } else if (ch === ":" && (isBlank(text[i + 1]) || afterJsonLikeNode || (flowDepth > 0 && ",]}".includes(text[i + 1] ?? "")))) {
      i++;
      scalarCanStart = true;
      afterJsonLikeNode = false;
    } else if (scalarCanStart && (ch === "[" || ch === "{")) {
      flowDepth++;
      i++;
    } else if (flowDepth > 0 && (ch === "]" || ch === "}")) {
      flowDepth--;
      i++;
      scalarCanStart = false;
      afterJsonLikeNode = true;
    } else if (flowDepth > 0 && ch === ",") {
      i++;
      scalarCanStart = true;
      afterJsonLikeNode = false;
    } else {
      i++;
      scalarCanStart = false;
      afterJsonLikeNode = false;
    }
  }
  return comments;
}

function quotedEnd(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (quote === '"' && text[i] === "\\") {
      i += 2;
    } else if (text[i] === quote && quote === "'" && text[i + 1] === "'") {
      i += 2;
    } else if (text[i] === quote) {
      return i + 1;
    } else {
      i++;
    }
  }
  return text.length;
}

function blockParentIndent(linePrefix: string): number {
  if (/^---(?:\s|$)/.test(linePrefix)) return -1;
  let column = linePrefix.length - linePrefix.trimStart().length;
  let rest = linePrefix.slice(column);
  let lastEntry = -1;
  for (let entry = COLLECTION_ENTRY.exec(rest); entry; entry = COLLECTION_ENTRY.exec(rest)) {
    lastEntry = column;
    column += entry[0].length;
    rest = rest.slice(entry[0].length);
  }
  if (rest.trim().length > 0) return column;
  return lastEntry >= 0 ? lastEntry : column - 1;
}

function previousContentLine(text: string, lineStart: number): string {
  const lines = text.slice(0, lineStart).split(/\r\n|\r|\n/);
  for (let k = lines.length - 1; k >= 0; k--) {
    const line = lines[k] ?? "";
    if (line.trim().length > 0 && !line.trimStart().startsWith("#")) return line;
  }
  return "";
}

function blockScalarEnd(text: string, start: number, scalar: BlockScalar): number {
  let contentIndent = scalar.explicitIndent === null ? null : Math.max(scalar.parentIndent, 0) + scalar.explicitIndent;
  for (let i = start; i < text.length; i = nextLineStart(text, i)) {
    const line = text.slice(i, lineEnd(text, i));
    if (line.trim().length === 0) continue;
    const indent = line.length - line.replace(/^ +/, "").length;
    contentIndent ??= indent;
    if (indent <= scalar.parentIndent || indent < contentIndent) return i;
  }
  return text.length;
}
