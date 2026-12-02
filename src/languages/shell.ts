import type { Language, RawComment } from "../comments.ts";
import { SHELLCHECK_DIRECTIVE } from "./pragmas.ts";
import { hashComment, interpreterOf, lineBreakLength, lineEnd, nextLineStart } from "./scanning.ts";

type Mode =
  | { kind: "code"; closer: ")" | "`" | null; continuesWord?: boolean }
  | { kind: "test" }
  | { kind: "arithmetic"; parens: number; continuesWord?: boolean }
  | { kind: "parameter" }
  | { kind: "double" }
  | { kind: "glob"; parens: number };

export type ShellDialect = "bash" | "zsh";

export interface Heredoc {
  delimiter: string;
  stripTabs: boolean;
}

export const SHELL_INTERPRETERS = /^(?:sh|bash|dash|zsh|ksh|mksh|ash)$/;

const WORD_BOUNDARY = /[\s;&|()<>`]/;
const COMMAND_START = /(?:^|[;&|({!]|\b(?:if|elif|while|until|then|do|else|time))[ \t]*$/;
const HEREDOC_OPERATOR = /^<<(-?)[ \t]*((?:[^\s;&|()<>'"\\]|\\.|'[^']*'|"[^"]*")+)/;

export const shell: Language = {
  handles: (path) => /\.(?:sh|bash|zsh|ksh)$/i.test(path) || /(?:^|\/)\.husky\/[^/.][^/]*$/.test(path),
  interpreters: SHELL_INTERPRETERS,
  extract: (path, text) => shellScriptComments(text, 0, text.length, shellDialectOf(path, text)),
  directives: [SHELLCHECK_DIRECTIVE],
  directiveSeparator: /\s#/,
};

export function shellDialectOf(path: string, text: string): ShellDialect {
  return /\.zsh$/i.test(path) || interpreterOf(text) === "zsh" ? "zsh" : "bash";
}

export function shellScriptComments(text: string, start: number, limit: number, dialect: ShellDialect): RawComment[] {
  if (!text.startsWith("#!", start)) return shellCommentsBetween(text, start, limit, dialect);
  const end = lineEnd(text, start, limit);
  return [{ pos: start, end, kind: "shebang", body: text.slice(start, end) }, ...shellCommentsBetween(text, end, limit, dialect)];
}

export function shellCommentsBetween(text: string, start: number, limit: number, dialect: ShellDialect): RawComment[] {
  const comments: RawComment[] = [];
  const top: Mode = { kind: "code", closer: null };
  const stack: Mode[] = [top];
  const heredocs: Heredoc[] = [];
  let i = start;
  let escapedEnd = -1;
  let wordEnd = -1;
  while (i < limit) {
    const mode = stack[stack.length - 1] ?? top;
    const ch = text[i] ?? "";
    if (ch === "\\") {
      if (lineBreakLength(text, i + 1) === 0) escapedEnd = i + 2;
      i += 2;
    } else if (ch === "$" && text[i + 1] === "(") {
      i = openSubstitution(text, i, stack);
    } else if (ch === "$" && text[i + 1] === "{") {
      stack.push({ kind: "parameter" });
      i += 2;
    } else if (ch === "`") {
      if (mode.kind === "code" && mode.closer === "`") {
        stack.pop();
        wordEnd = i + 1;
      } else {
        stack.push({ kind: "code", closer: "`" });
      }
      i++;
    } else if (ch === '"') {
      if (mode.kind === "double") stack.pop();
      else stack.push({ kind: "double" });
      i++;
    } else if (mode.kind === "double") {
      i++;
    } else if (ch === "$" && text[i + 1] === "'") {
      i = escapedQuoteEnd(text, i + 2, limit, "'");
    } else if (ch === "'") {
      i = mode.kind === "parameter" && withinDoubleQuotes(stack) ? i + 1 : singleQuotedEnd(text, i, limit);
    } else if (mode.kind === "parameter") {
      if (ch === "}") stack.pop();
      i++;
    } else if (mode.kind === "glob") {
      if (ch === "\n") {
        stack.pop();
        continue;
      }
      if (ch === "(") {
        mode.parens++;
      } else if (ch === ")" && mode.parens > 0) {
        mode.parens--;
      } else if (ch === ")") {
        stack.pop();
        wordEnd = i + 1;
      }
      i++;
    } else if (ch === "#" && startsComment(text, i, start, i === escapedEnd || i === wordEnd, dialect)) {
      let end = lineEnd(text, i, limit);
      const tick = mode.kind === "code" && mode.closer === "`" ? text.indexOf("`", i) : -1;
      if (tick >= 0 && tick < end) end = tick;
      comments.push(hashComment(text, i, end));
      i = end;
    } else if (mode.kind === "test") {
      if (text.startsWith("=~", i) && /\s/.test(text[i + 2] ?? "")) {
        i = regexOperandEnd(text, i + 2, limit);
      } else if (text.startsWith("]]", i) && /\s/.test(text[i - 1] ?? "") && endsWord(text, i + 2, limit)) {
        stack.pop();
        i += 2;
      } else {
        i++;
      }
    } else if (mode.kind === "arithmetic") {
      if (ch === "(") {
        mode.parens++;
      } else if (ch === ")" && mode.parens > 0) {
        mode.parens--;
      } else if (ch === ")" && text[i + 1] === ")") {
        stack.pop();
        if (mode.continuesWord) wordEnd = i + 2;
        i++;
      }
      i++;
    } else if (ch === "\n") {
      i++;
      for (const heredoc of heredocs.splice(0)) i = heredocEnd(text, i, heredoc).end;
    } else if (text.startsWith("[[", i) && /\s/.test(text[i + 2] ?? "") && atCommandStart(text, i, start)) {
      stack.push({ kind: "test" });
      i += 2;
    } else if (ch === "(" && text[i + 1] === "(") {
      stack.push({ kind: "arithmetic", parens: 0 });
      i += 2;
    } else if (ch === "(") {
      const continuesWord = /[=<>]/.test(text[i - 1] ?? "");
      stack.push(dialect === "zsh" && !continuesWord && !atCommandStart(text, i, start) ? { kind: "glob", parens: 0 } : { kind: "code", closer: ")", continuesWord });
      i++;
    } else if (ch === ")") {
      if (mode.closer === ")") {
        stack.pop();
        if (mode.continuesWord) wordEnd = i + 1;
      }
      i++;
    } else if (text.startsWith("<<<", i)) {
      i += 3;
    } else if (text.startsWith("<<", i)) {
      const operator = HEREDOC_OPERATOR.exec(text.slice(i, i + 256));
      const delimiter = unquotedDelimiter(operator?.[2] ?? "");
      if (operator && delimiter) {
        heredocs.push({ delimiter, stripTabs: operator[1] === "-" });
        i += operator[0].length;
      } else {
        i += 2;
      }
    } else {
      i++;
    }
  }
  return comments;
}

export function unquotedDelimiter(raw: string): string {
  return raw.replace(/\\(.)/g, "$1").replace(/['"]/g, "");
}

export function heredocEnd(text: string, start: number, heredoc: Heredoc): { bodyEnd: number; end: number } {
  for (let i = start; i < text.length; i = nextLineStart(text, i)) {
    const line = text.slice(i, lineEnd(text, i));
    if ((heredoc.stripTabs ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) return { bodyEnd: i, end: nextLineStart(text, i) };
  }
  return { bodyEnd: text.length, end: text.length };
}

function openSubstitution(text: string, at: number, stack: Mode[]): number {
  if (text.startsWith("$((", at)) {
    stack.push({ kind: "arithmetic", parens: 0, continuesWord: true });
    return at + 3;
  }
  stack.push({ kind: "code", closer: ")", continuesWord: true });
  return at + 2;
}

function startsComment(text: string, at: number, start: number, insideWord: boolean, dialect: ShellDialect): boolean {
  if (at === start) return true;
  const previous = text[at - 1] ?? "";
  return !insideWord && WORD_BOUNDARY.test(previous) && !(dialect === "zsh" && previous === "(");
}

function withinDoubleQuotes(stack: Mode[]): boolean {
  for (let k = stack.length - 1; k >= 0; k--) {
    const kind = stack[k]?.kind;
    if (kind !== "parameter") return kind === "double";
  }
  return false;
}

function singleQuotedEnd(text: string, quote: number, limit: number): number {
  const close = text.indexOf("'", quote + 1);
  return close < 0 || close >= limit ? limit : close + 1;
}

function escapedQuoteEnd(text: string, start: number, limit: number, quote: string): number {
  let i = start;
  while (i < limit && text[i] !== quote) i += text[i] === "\\" ? 2 : 1;
  return Math.min(i + 1, limit);
}

function atCommandStart(text: string, at: number, start: number): boolean {
  const lineBegin = Math.max(start, text.lastIndexOf("\n", at - 1) + 1);
  return COMMAND_START.test(text.slice(lineBegin, at));
}

function endsWord(text: string, at: number, limit: number): boolean {
  return at >= limit || WORD_BOUNDARY.test(text[at] ?? "") || (text[at] === "\\" && lineBreakLength(text, at + 1) > 0);
}

function regexOperandEnd(text: string, start: number, limit: number): number {
  let i = start;
  while (i < limit && (text[i] === " " || text[i] === "\t")) i++;
  let depth = 0;
  while (i < limit) {
    const ch = text[i] ?? "";
    if (ch === "\\") {
      i += 2;
    } else if (ch === "'") {
      i = singleQuotedEnd(text, i, limit);
    } else if (ch === '"') {
      i = escapedQuoteEnd(text, i + 1, limit, '"');
    } else if (ch === "(") {
      depth++;
      i++;
    } else if (ch === ")" && depth > 0) {
      depth--;
      i++;
    } else if (depth === 0 && /\s/.test(ch)) {
      return i;
    } else {
      i++;
    }
  }
  return i;
}
