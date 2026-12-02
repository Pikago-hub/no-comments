import type { Language, RawComment } from "../comments.ts";
import { SHELLCHECK_DIRECTIVE } from "./pragmas.ts";
import { hashComment, interpreterOf, lineEnd, nextLineStart } from "./scanning.ts";
import { type Heredoc, heredocEnd, SHELL_INTERPRETERS, shellCommentsBetween, shellScriptComments, unquotedDelimiter } from "./shell.ts";

interface Instruction {
  name: string;
  argsAt: number;
  args: string;
}

const SHELL_FORM_INSTRUCTIONS = new Set(["RUN", "CMD", "ENTRYPOINT"]);
const HEREDOC_INSTRUCTIONS = new Set(["RUN", "COPY", "ADD"]);
const KEYWORD = /^(\w+)(?:\s+|$)/;
const HEREDOC_WORD = /^\d*<<(-?)([^<]+)$/;
const RUN_FLAG = /^--[\w-]+(?:=\S*)?$/;
const PARSER_DIRECTIVE = /^\s*(syntax|escape|check)\s*=\s*(\S.*?)\s*$/i;

const DOCKERFILE_DIRECTIVES: RegExp[] = [
  PARSER_DIRECTIVE,
  /^\s*hadolint\s+(?:global\s+)?(?:ignore|shell|info|warning|error|style)=\S+(?:\s+[\w-]+=\S+)*\s*$/,
  SHELLCHECK_DIRECTIVE,
];

export const dockerfile: Language = {
  handles: (path) => !/\.dockerignore$/i.test(path) && (/(?:^|\/)(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?$/.test(path) || /\.dockerfile$/i.test(path)),
  extract: dockerfileComments,
  directives: DOCKERFILE_DIRECTIVES,
  positionalDirectives: (text) => parserDirectives(text).found.map(({ name, value }) => `${name}=${value}`),
};

function parserDirectives(text: string): { found: { name: string; value: string }[]; end: number } {
  const found: { name: string; value: string }[] = [];
  let i = 0;
  for (; i < text.length; i = nextLineStart(text, i)) {
    const line = text.slice(i, lineEnd(text, i)).trim();
    const directive = line.startsWith("#") ? PARSER_DIRECTIVE.exec(line.slice(1)) : null;
    if (!directive) break;
    found.push({ name: (directive[1] ?? "").toLowerCase(), value: directive[2] ?? "" });
  }
  return { found, end: i };
}

function dockerfileComments(_path: string, text: string): RawComment[] {
  const found = new Map<number, RawComment>();
  const keep = (comments: RawComment[]) => comments.forEach((comment) => found.set(comment.pos, comment));
  const directives = parserDirectives(text);
  const escape = directives.found.find(({ name }) => name === "escape")?.value === "`" ? "`" : "\\";
  let instruction: Instruction | null = null;
  let i = 0;
  while (i < text.length) {
    const end = lineEnd(text, i);
    const lineText = text.slice(i, end);
    const contentAt = i + lineText.length - lineText.trimStart().length;
    const content = lineText.trim();
    let next = nextLineStart(text, i);
    if (content.startsWith("#")) {
      const comment = hashComment(text, contentAt, end);
      keep([contentAt >= directives.end && PARSER_DIRECTIVE.test(comment.body) ? { ...comment, inert: true } : comment]);
    } else if (content.length > 0) {
      const continues = lineText.trimEnd().endsWith(escape);
      const logicalLine = continues ? lineText.trimEnd().slice(0, -1) : lineText;
      if (instruction) instruction.args += ` ${logicalLine}`;
      else instruction = startInstruction(text, contentAt, i + logicalLine.length);
      if (!continues || next >= text.length) {
        next = finishInstruction(text, instruction, end, next, escape === "\\", keep);
        instruction = null;
      }
    }
    i = next;
  }
  return [...found.values()].sort((a, b) => a.pos - b.pos);
}

function startInstruction(text: string, at: number, logicalEnd: number): Instruction {
  let keyword = KEYWORD.exec(text.slice(at, logicalEnd));
  let name = keyword?.[1]?.toUpperCase() ?? "";
  let argsAt = at + (keyword?.[0].length ?? 0);
  if (name === "ONBUILD") {
    keyword = KEYWORD.exec(text.slice(argsAt, logicalEnd));
    name = keyword?.[1]?.toUpperCase() ?? "";
    argsAt += keyword?.[0].length ?? 0;
  }
  return { name, argsAt, args: text.slice(argsAt, logicalEnd) };
}

function finishInstruction(text: string, instruction: Instruction, end: number, bodiesStart: number, shellSyntax: boolean, keep: (comments: RawComment[]) => void): number {
  const execForm = isExecForm(instruction.args);
  if (shellSyntax && !execForm && SHELL_FORM_INSTRUCTIONS.has(instruction.name)) keep(shellCommentsBetween(text, instruction.argsAt, end, "bash"));
  if (execForm || !HEREDOC_INSTRUCTIONS.has(instruction.name)) return bodiesStart;
  const words = shellWords(instruction.args).filter((word) => !RUN_FLAG.test(word));
  const heredocs = words.flatMap(heredocOf);
  const command = words.filter((word) => !HEREDOC_WORD.test(word));
  const readsScript = shellSyntax && instruction.name === "RUN" && heredocs.length === 1;
  let at = bodiesStart;
  for (const heredoc of heredocs) {
    const body = heredocEnd(text, at, heredoc);
    const interpreter = readsScript ? scriptInterpreter(command, text, at, body.bodyEnd) : undefined;
    if (interpreter !== undefined && SHELL_INTERPRETERS.test(interpreter)) keep(shellScriptComments(text, at, body.bodyEnd, interpreter === "zsh" ? "zsh" : "bash"));
    at = body.end;
  }
  return at;
}

function isExecForm(args: string): boolean {
  if (!args.trimStart().startsWith("[")) return false;
  try {
    const parsed: unknown = JSON.parse(args);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string");
  } catch {
    return false;
  }
}

function scriptInterpreter(command: string[], text: string, start: number, end: number): string | undefined {
  if (command.length === 0) return text.startsWith("#!", start) ? interpreterOf(text.slice(start, end)) : "sh";
  const [program, ...options] = command;
  return options.every((option) => option.startsWith("-")) ? interpreterOf(`#!${program}`) : undefined;
}

function heredocOf(word: string): Heredoc[] {
  const match = HEREDOC_WORD.exec(word);
  const delimiter = unquotedDelimiter(match?.[2] ?? "");
  return match && delimiter ? [{ delimiter, stripTabs: match[1] === "-" }] : [];
}

function shellWords(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (ch === "\\" && quote !== "'") {
      word += ch + (line[i + 1] ?? "");
      i++;
    } else if (quote) {
      word += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      word += ch;
    } else if (/\s/.test(ch)) {
      if (word) words.push(word);
      word = "";
    } else {
      word += ch;
    }
  }
  if (word) words.push(word);
  return words;
}
