import type { Language, RawComment } from "../comments.ts";
import { cStyleBody, nestedBlockEnd } from "./c-style.ts";
import { lineEnd } from "./scanning.ts";

const IDENTIFIER_START = /[A-Za-z_]|[^\x00-\x7f]/;
const IDENTIFIER_CHAR = /[\w$]|[^\x00-\x7f]/;
const DOLLAR_QUOTE = /\$(?:(?:[A-Za-z_]|[^\x00-\x7f])(?:\w|[^\x00-\x7f])*)?\$/y;
const KEYWORDS_BEFORE_A_BODY = new Set(["as", "do"]);
const SQL_BODY_LANGUAGES = new Set(["sql", "plpgsql"]);
const LANGUAGE_CLAUSE = /\blanguage\s+(?:'([^']*)'|"([^"]*)"|([A-Za-z_]\w*))/i;

const LIQUIBASE_HEADER = /^\s*--\s*liquibase formatted/i;
const LIQUIBASE_DIRECTIVES: RegExp[] = [
  /^\s*liquibase formatted sql\s*$/i,
  /^\s*changeset\s+[^\s:]+:\S+(?:\s+[\w-]+:\S+)*\s*$/,
  /^\s*rollback\s+\S/,
  /^\s*(?:preconditions\b|precondition-[\w-]+\s+\S)/,
  /^\s*(?:validCheckSum|ignoreLines):\s*\S+\s*$/,
];

const SQL_DIRECTIVES: RegExp[] = [
  /^>\s*statement-breakpoint\s*$/,
  /^\s*\+goose\s+(?:up|down|statementbegin|statementend|no transaction|envsub (?:on|off))\s*$/i,
  /^\s*\+migrate\s+(?:up|down|statementbegin|statementend)(?:\s+notransaction)?\s*$/i,
  /^\s*migrate:(?:up|down)(?:\s+transaction:(?:true|false))?\s*$/,
  ...LIQUIBASE_DIRECTIVES,
  /^\s*atlas:(?:txmode\s+(?:none|file|all)|nolint(?:\s+[\w-]+)*|import\s+\S+|sum\s+ignore|delimiter\s+\S+|txtar)\s*$/,
  /^\s*name:\s*\w+\s+:(?:one|many|exec|execrows|execresult|execlastid|copyfrom|batchexec|batchmany|batchone)\s*$/,
];

interface DollarQuoted {
  bodyStart: number;
  bodyEnd: number;
  end: number;
}

export const sql: Language = {
  handles: (path) => /\.sql$/i.test(path),
  extract: sqlComments,
  directives: SQL_DIRECTIVES,
};

function sqlComments(_path: string, text: string): RawComment[] {
  const comments = commentsBetween(text, 0, text.length);
  const firstLine = /^\s*([^\n]*)/.exec(text)?.[1] ?? "";
  if (LIQUIBASE_HEADER.test(firstLine)) return comments;
  return comments.map((comment) => (LIQUIBASE_DIRECTIVES.some((pattern) => pattern.test(comment.body)) ? { ...comment, inert: true } : comment));
}

function commentsBetween(text: string, start: number, limit: number): RawComment[] {
  const comments: RawComment[] = [];
  let lastWord = "";
  let firstWord = "";
  let language: string | null = null;
  const declareLanguage = (name: string) => {
    if (lastWord === "language") language = name.toLowerCase();
  };
  let i = start;
  while (i < limit) {
    const ch = text[i] ?? "";
    if (ch === "-" && text[i + 1] === "-") {
      const end = lineEnd(text, i, limit);
      comments.push({ pos: i, end, kind: "line", body: text.slice(i + 2, end) });
      i = end;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = nestedBlockEnd(text, i, limit);
      comments.push({ pos: i, end, kind: "block", body: cStyleBody("block", text.slice(i, end)) });
      i = end;
    } else if (IDENTIFIER_START.test(ch)) {
      const wordStart = i;
      while (i < limit && IDENTIFIER_CHAR.test(text[i] ?? "")) i++;
      const word = text.slice(wordStart, i).toLowerCase();
      declareLanguage(word);
      firstWord ||= word;
      lastWord = word;
    } else if (ch === "$") {
      const quoted = dollarQuoted(text, i, limit);
      if (quoted && KEYWORDS_BEFORE_A_BODY.has(lastWord) && SQL_BODY_LANGUAGES.has(bodyLanguage(text, quoted, limit, language, firstWord))) {
        comments.push(...commentsBetween(text, quoted.bodyStart, quoted.bodyEnd));
      }
      i = quoted ? quoted.end : i + 1;
      lastWord = "";
    } else if (ch === "'") {
      const end = stringEnd(text, i, limit, isEscapeString(text, i));
      declareLanguage(text.slice(i + 1, end - 1));
      i = end;
      lastWord = "";
    } else if (ch === '"' || ch === "`") {
      const close = text.indexOf(ch, i + 1);
      const end = close < 0 || close >= limit ? limit : close + 1;
      declareLanguage(text.slice(i + 1, end - 1));
      i = end;
      lastWord = "";
    } else {
      if (ch === ";") {
        firstWord = "";
        language = null;
      }
      if (!/\s/.test(ch)) lastWord = "";
      i++;
    }
  }
  return comments;
}

function bodyLanguage(text: string, quoted: DollarQuoted, limit: number, declared: string | null, firstWord: string): string {
  if (declared !== null) return declared;
  const rest = text.slice(quoted.end, limit);
  const statementEnd = rest.indexOf(";");
  const clause = LANGUAGE_CLAUSE.exec(statementEnd < 0 ? rest : rest.slice(0, statementEnd));
  const named = clause?.[1] ?? clause?.[2] ?? clause?.[3];
  if (named !== undefined) return named.toLowerCase();
  return firstWord === "do" ? "plpgsql" : "";
}

function dollarQuoted(text: string, start: number, limit: number): DollarQuoted | null {
  DOLLAR_QUOTE.lastIndex = start;
  const delimiter = DOLLAR_QUOTE.exec(text)?.[0];
  if (!delimiter) return null;
  const bodyStart = start + delimiter.length;
  const bodyEnd = text.indexOf(delimiter, bodyStart);
  if (bodyEnd < 0 || bodyEnd + delimiter.length > limit) return null;
  return { bodyStart, bodyEnd, end: bodyEnd + delimiter.length };
}

function isEscapeString(text: string, quote: number): boolean {
  return /[eE]/.test(text[quote - 1] ?? "") && !IDENTIFIER_CHAR.test(text[quote - 2] ?? "");
}

function stringEnd(text: string, quote: number, limit: number, backslashEscapes: boolean): number {
  let i = quote + 1;
  while (i < limit) {
    if (backslashEscapes && text[i] === "\\") {
      i += 2;
    } else if (text[i] === "'" && text[i + 1] === "'") {
      i += 2;
    } else if (text[i] === "'") {
      return i + 1;
    } else {
      i++;
    }
  }
  return limit;
}
