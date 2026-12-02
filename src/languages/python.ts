import type { Language, RawComment } from "../comments.ts";
import { lineBreakLength, lineEnd } from "./scanning.ts";

interface Quoting {
  closer: string;
  triple: boolean;
  raw: boolean;
  formatted: boolean;
}

interface CodeMode {
  kind: "code";
  nesting: number;
  field: Quoting | null;
}

interface StringMode {
  kind: "string";
  quoting: Quoting;
  pos: number;
  contentStart: number;
}

interface FormatSpecMode {
  kind: "formatSpec";
  quoting: Quoting;
}

type Mode = CodeMode | StringMode | FormatSpecMode;

type Token =
  | { kind: "string"; pos: number; end: number; body: string; formatted: boolean }
  | { kind: "word"; value: string }
  | { kind: "op"; value: string }
  | { kind: "newline" };

const STRING_PREFIX = /^(?:r|u|f|b|t|br|rb|fr|rf|tr|rt)$/i;
const WORD_CHAR = /\w|[^\x00-\x7f]/;
const SPACE = /[^\S\r\n]/;
const OPENING_BRACKETS = new Set(["(", "[", "{"]);
const CLOSING_BRACKETS = new Set([")", "]", "}"]);
const COMPOUND_KEYWORDS = new Set(["if", "elif", "else", "for", "while", "try", "except", "finally", "with", "def", "class", "async"]);
const ENDS_A_NAME = new Set([":", ":=", "=", ".", ",", ")", "]", "}"]);

const TYPE_ATOM = String.raw`(?:[A-Za-z_][\w.]*|"[^"]*"|'[^']*'|\.\.\.)(?:\[.*\])?`;
const TYPE_EXPRESSION = String.raw`${TYPE_ATOM}(?:\s*\|\s*${TYPE_ATOM})*`;
const ERROR_CODES = String.raw`[A-Z]+\d+(?:[,\s]+[A-Z]+\d+)*`;
const RULE_LIST = String.raw`\[[\w\s,-]*\]`;
const MYPY_FLAG = String.raw`(?:no-)?(?:allow|disallow|check|ignore|implicit|strict|warn|follow|local|disable|enable|extra|always)[\w-]*(?:\s*=\s*\S+)?`;
const CODEC = String.raw`(?:utf|latin|iso|cp|windows|euc|gb|big5|koi8|mac|shift_jis|ascii|us-ascii)[-\w.]*`;
const PYRIGHT_SETTING = String.raw`(?:report|strict|enable|disable|deprecate|analyze)\w*\s*=\s*(?:true|false|none|information|warning|error)`;

const ENCODING_DIRECTIVE = new RegExp(
  String.raw`^\s*(?:(?:-\*-\s*)?(?:vim:\s*set\s+)?(?:file)?(?:en)?coding[:=]\s*${CODEC}(?:\s*-\*-|\s*:)?|this python file uses the following encoding:\s*${CODEC})\s*$`,
  "i",
);
const PEP_263_LINE = /^[ \t\f]*#.*?coding[:=][ \t]*([-\w.]+)/;
const BLANK_OR_COMMENT_LINE = /^[ \t\f]*(?:#|\r?$)/;
const VIM_MODELINE = /^\s*vim:/i;
const TYPE_IGNORE = /^\s*type:\s*ignore\b/;

const PYTHON_DIRECTIVES: RegExp[] = [
  new RegExp(String.raw`^\s*noqa(?:\s*:\s*${ERROR_CODES})?\s*$`, "i"),
  new RegExp(String.raw`^\s*(?:ruff|flake8)\s*:\s*noqa(?:\s*:\s*${ERROR_CODES})?\s*$`, "i"),
  new RegExp(String.raw`^\s*type:\s*ignore(?:\s*${RULE_LIST})?\s*$`),
  new RegExp(String.raw`^\s*type:\s*(?:${TYPE_EXPRESSION}|\(.*\)\s*->\s*${TYPE_EXPRESSION})\s*$`),
  new RegExp(String.raw`^\s*(?:ty|pyrefly):\s*ignore(?:\s*${RULE_LIST})?\s*$`),
  new RegExp(String.raw`^\s*pyright:\s*(?:ignore(?:\s*${RULE_LIST})?|basic|standard|strict|${PYRIGHT_SETTING}(?:\s*,\s*${PYRIGHT_SETTING})*)\s*$`),
  new RegExp(String.raw`^\s*mypy:\s*${MYPY_FLAG}(?:\s*,\s*${MYPY_FLAG})*\s*$`),
  /^\s*pyre-(?:strict|unsafe|ignore-all-errors(?:\[[\d,\s]+\])?)\s*$/,
  /^\s*pyre-(?:fixme|ignore)(?:\[[\d,\s]+\])?(?::.*)?$/,
  /^\s*pylint:\s*(?:disable|enable|disable-next|skip-file)(?:\s*=\s*[\w-]+(?:\s*,\s*[\w-]+)*)?\s*$/,
  /^\s*pytype:\s*(?:disable|enable)\s*=\s*[\w-]+(?:\s*,\s*[\w-]+)*\s*$/,
  /^\s*pragma:?\s*no\s*(?:cover|branch)\s*$/i,
  /^\s*fmt:\s*(?:off|on|skip)\s*$/,
  /^\s*isort:\s*(?:skip|skip_file|off|on|split|dont-add-imports)\s*$/,
  /^\s*nosec(?:\s+B\d+(?:[,\s]+B\d+)*)?\s*$/,
  ENCODING_DIRECTIVE,
];

const PYTHON_LOOSE_DIRECTIVES: RegExp[] = [
  /^\s*(?:(?:ruff|flake8)\s*:\s*)?noqa\b/i,
  /^\s*type:\s*ignore\b/,
  /^\s*pyright:\s*ignore\b/,
  /^\s*pragma[:\s]\s*no\s*(?:cover|branch)\b/i,
  /^\s*nosec\b/,
  /^\s*isort:\s*(?:skip|skip_file|off|on|split|dont-add-imports)\b/,
];

export const python: Language = {
  handles: (path) => /\.pyi?$/i.test(path),
  interpreters: /^(?:python|pypy)[\d.]*$/,
  extract: pythonComments,
  directives: PYTHON_DIRECTIVES,
  looseDirectives: PYTHON_LOOSE_DIRECTIVES,
  directiveSeparator: /\s#/,
  positionalDirectives: pythonPositionalDirectives,
};

function pythonComments(_path: string, text: string): RawComment[] {
  const { comments, tokens } = scan(text);
  const placed = comments.map((comment) => (isUnreadEncodingDeclaration(text, comment) ? { ...comment, inert: true } : comment));
  return [...placed, ...stringStatements(tokens)].sort((a, b) => a.pos - b.pos);
}

function pythonPositionalDirectives(text: string): string[] {
  const codec = codingLines(text)
    .map((line) => PEP_263_LINE.exec(line)?.[1])
    .find((found) => found !== undefined);
  const { comments, firstCodeAt } = scan(text);
  const ignoresFile = comments.some((comment) => TYPE_IGNORE.test(comment.body) && isOwnLine(text, comment.pos) && (firstCodeAt < 0 || comment.pos < firstCodeAt));
  return [...(codec ? [`coding ${codec.toLowerCase()}`] : []), ...(ignoresFile ? ["type: ignore for the whole file"] : [])];
}

function isUnreadEncodingDeclaration(text: string, comment: RawComment): boolean {
  if (comment.kind !== "line" || !ENCODING_DIRECTIVE.test(comment.body) || VIM_MODELINE.test(comment.body)) return false;
  return text.slice(0, comment.pos).split("\n").length > codingLines(text).length;
}

function codingLines(text: string): string[] {
  const [first = "", second = ""] = text.split("\n", 2);
  return BLANK_OR_COMMENT_LINE.test(first) && !PEP_263_LINE.test(first) ? [first, second] : [first];
}

function isOwnLine(text: string, pos: number): boolean {
  return /^[ \t\f]*$/.test(text.slice(text.lastIndexOf("\n", pos - 1) + 1, pos));
}

function scan(text: string): { comments: RawComment[]; tokens: Token[]; firstCodeAt: number } {
  const comments: RawComment[] = [];
  const tokens: Token[] = [];
  const topLevel: CodeMode = { kind: "code", nesting: 0, field: null };
  const stack: Mode[] = [topLevel];
  let i = 0;
  let firstCodeAt = -1;

  const escapeLength = (quoting: Quoting) => {
    const lineBreak = lineBreakLength(text, i + 1);
    if (lineBreak > 0) return 1 + lineBreak;
    const next = text[i + 1];
    if (quoting.raw) return next === "\\" || next === "'" || next === '"' ? 2 : 1;
    if (next === "N" && text[i + 2] === "{") {
      const close = text.indexOf("}", i + 3);
      return close < 0 ? 2 : close + 1 - i;
    }
    return next === "{" ? 1 : 2;
  };

  const openString = (prefix: string, pos: number) => {
    const quote = text[i] ?? "";
    const triple = text.startsWith(quote.repeat(3), i);
    const quoting: Quoting = { closer: triple ? quote.repeat(3) : quote, triple, raw: /r/i.test(prefix), formatted: /[ft]/i.test(prefix) };
    i += quoting.closer.length;
    stack.push({ kind: "string", quoting, pos, contentStart: i });
  };

  const closeString = (mode: StringMode, contentEnd: number) => {
    stack.pop();
    if (stack.length === 1) tokens.push({ kind: "string", pos: mode.pos, end: i, body: text.slice(mode.contentStart, contentEnd), formatted: mode.quoting.formatted });
  };

  const codeStep = (mode: CodeMode) => {
    const ch = text[i] ?? "";
    const atTopLevel = mode === topLevel;
    if (atTopLevel && firstCodeAt < 0 && !/[\s#\\]/.test(ch)) firstCodeAt = i;
    if (ch === "\n" || ch === "\r") {
      if (atTopLevel && mode.nesting === 0) tokens.push({ kind: "newline" });
      i++;
    } else if (SPACE.test(ch)) {
      i++;
    } else if (ch === "#") {
      const end = lineEnd(text, i);
      const shebang = i === 0 && text[1] === "!";
      comments.push({ pos: i, end, kind: shebang ? "shebang" : "line", body: text.slice(shebang ? i : i + 1, end), ...(atTopLevel ? {} : { insideFString: true }) });
      i = end;
    } else if (ch === "\\") {
      i += 1 + lineBreakLength(text, i + 1);
    } else if (ch === "'" || ch === '"') {
      openString("", i);
    } else if (WORD_CHAR.test(ch)) {
      const start = i;
      while (i < text.length && WORD_CHAR.test(text[i] ?? "")) i++;
      const word = text.slice(start, i);
      if (STRING_PREFIX.test(word) && (text[i] === "'" || text[i] === '"')) openString(word, start);
      else if (atTopLevel) tokens.push({ kind: "word", value: word });
    } else if (mode.field && mode.nesting === 0 && (ch === "}" || ch === ":")) {
      stack.pop();
      if (ch === ":") stack.push({ kind: "formatSpec", quoting: mode.field });
      i++;
    } else if (atTopLevel && text.startsWith(":=", i)) {
      tokens.push({ kind: "op", value: ":=" });
      i += 2;
    } else {
      if (OPENING_BRACKETS.has(ch)) mode.nesting++;
      else if (CLOSING_BRACKETS.has(ch)) mode.nesting = Math.max(0, mode.nesting - 1);
      if (atTopLevel) tokens.push({ kind: "op", value: ch });
      i++;
    }
  };

  const stringStep = (mode: StringMode) => {
    const { quoting } = mode;
    const ch = text[i];
    if (ch === "\\") {
      i += escapeLength(quoting);
    } else if (text.startsWith(quoting.closer, i)) {
      i += quoting.closer.length;
      closeString(mode, i - quoting.closer.length);
    } else if (!quoting.triple && lineBreakLength(text, i) > 0) {
      closeString(mode, i);
    } else if (quoting.formatted && ch === "{" && text[i + 1] === "{") {
      i += 2;
    } else if (quoting.formatted && ch === "{") {
      i++;
      stack.push({ kind: "code", nesting: 0, field: quoting });
    } else {
      i++;
    }
  };

  const formatSpecStep = (mode: FormatSpecMode) => {
    const ch = text[i];
    if (ch === "{") {
      i++;
      stack.push({ kind: "code", nesting: 0, field: mode.quoting });
    } else if (ch === "}") {
      i++;
      stack.pop();
    } else if (text.startsWith(mode.quoting.closer, i) || (!mode.quoting.triple && lineBreakLength(text, i) > 0)) {
      stack.pop();
    } else {
      i++;
    }
  };

  while (i < text.length) {
    const mode = stack[stack.length - 1] ?? topLevel;
    if (mode.kind === "code") codeStep(mode);
    else if (mode.kind === "string") stringStep(mode);
    else formatSpecStep(mode);
  }
  return { comments, tokens, firstCodeAt };
}

function stringStatements(tokens: Token[]): RawComment[] {
  const found: RawComment[] = [];
  let statement: Token[] = [];
  let depth = 0;
  let header = false;
  let lambdas = 0;
  const endStatement = () => {
    if (isOnlyStrings(statement)) {
      for (const t of statement) if (t.kind === "string") found.push({ pos: t.pos, end: t.end, kind: "doc", body: t.body });
    }
    statement = [];
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) continue;
    if (token.kind === "newline") {
      endStatement();
      header = false;
      lambdas = 0;
      continue;
    }
    if (token.kind === "op") {
      if (OPENING_BRACKETS.has(token.value)) depth++;
      else if (CLOSING_BRACKETS.has(token.value)) depth = Math.max(0, depth - 1);
      else if (depth === 0 && token.value === ";") {
        endStatement();
        continue;
      } else if (depth === 0 && token.value === ":" && header) {
        if (lambdas === 0) {
          statement = [];
          header = false;
          continue;
        }
        lambdas--;
      }
    }
    if (token.kind === "word" && depth === 0) {
      if (statement.length === 0 && opensCompoundStatement(token.value, tokens[index + 1])) header = true;
      if (token.value === "lambda") lambdas++;
    }
    statement.push(token);
  }
  endStatement();
  return found;
}

function opensCompoundStatement(word: string, next: Token | undefined): boolean {
  if (COMPOUND_KEYWORDS.has(word)) return true;
  return word === "case" && !(next?.kind === "op" && ENDS_A_NAME.has(next.value));
}

function isOnlyStrings(tokens: Token[]): boolean {
  const isOp = (t: Token | undefined, value: string) => t?.kind === "op" && t.value === value;
  let open = 0;
  while (isOp(tokens[open], "(")) open++;
  let close = 0;
  while (close < tokens.length - open && isOp(tokens[tokens.length - 1 - close], ")")) close++;
  const middle = tokens.slice(open, tokens.length - close);
  return open === close && middle.length > 0 && middle.every((t) => t.kind === "string" && !t.formatted);
}
