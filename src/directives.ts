import type { Comment, Language } from "./comments.ts";
import { PINNED_VERSION } from "./languages/pragmas.ts";

const EMACS_VARIABLE = String.raw`[\w-]+[ \t]*:[ \t]*[^;\s]+`;
const VIM_SWITCH = String.raw`(?:no)?(?:et|expandtab|ai|autoindent|si|smartindent|ci|cindent|list|wrap|ro|readonly|bin|binary|eol|fixeol|fixendofline|spell|paste|nu|number|rnu|relativenumber)`;
const VIM_OPTION = String.raw`(?:[a-z]+=(?:\\.|[^\s:\\])*|${VIM_SWITCH})`;

const EDITOR_DIRECTIVES: RegExp[] = [
  /^\s*noinspection\s+[A-Z]\w*(\s*,\s*[A-Z]\w*)*\s*$/,
  /^\s*language\s*=\s*[\w-]+(\s+(prefix|suffix)\s*=.*)?\s*$/,
  /^\s*@formatter:(on|off)\s*$/,
  new RegExp(String.raw`^\s*-\*-[ \t]*(?:[\w+-]+|${EMACS_VARIABLE}(?:[ \t]*;[ \t]*${EMACS_VARIABLE})*[ \t]*;?)[ \t]*-\*-\s*$`),
  new RegExp(String.raw`^\s*vim?:[ \t]*set?[ \t]+${VIM_OPTION}(?:[ \t]+${VIM_OPTION})*[ \t]*:\s*$`),
  new RegExp(String.raw`^\s*vim?:[ \t]*${VIM_OPTION}(?:[ \t:]+${VIM_OPTION})*[ \t]*:?\s*$`),
];

type DirectiveCandidate = Pick<Comment, "kind" | "body" | "inert">;

export interface DirectivePart {
  start: number;
  end: number;
  directive: boolean;
  readByTool: boolean;
}

export function directiveName(comment: DirectiveCandidate, part: DirectivePart | undefined): string {
  if (comment.kind === "shebang") return "shebang";
  const text = part ? comment.body.slice(part.start, part.end) : comment.body;
  if (/^\s*-\*-/.test(text)) return "-*-";
  if (/^\s*type:\s*ignore\b/.test(text)) return "type: ignore";
  if (PINNED_VERSION.test(text)) return "pinned version";
  return text.replace(/^[\s/*#!<>-]+/, "").match(/^[^\s=:(]+/)?.[0] ?? (text.trim() || comment.kind);
}

export function directiveMatcher(language: Language, repoDirectives: string[]): (comment: DirectiveCandidate) => boolean {
  const partsOf = directiveParts(language, repoDirectives);
  return (comment) => partsOf(comment).every((part) => part.directive);
}

export function directiveParts(language: Language, repoDirectives: string[]): (comment: DirectiveCandidate) => DirectivePart[] {
  const patterns = [...EDITOR_DIRECTIVES, ...language.directives, ...repoDirectives.map((p) => new RegExp(p))];
  const loose = language.looseDirectives ?? [];
  const classify = (text: string) => {
    const directive = patterns.some((p) => p.test(text));
    return { directive, readByTool: directive || loose.some((p) => p.test(text)) };
  };
  const separator = language.directiveSeparator;
  const separators = separator && new RegExp(separator.source, `${separator.flags.replace("g", "")}g`);
  return (comment) => {
    const whole = { start: 0, end: comment.body.length };
    if (comment.kind === "shebang") return [{ ...whole, directive: true, readByTool: true }];
    if (comment.inert) return [{ ...whole, directive: false, readByTool: false }];
    const wholeBody = classify(comment.body);
    if (wholeBody.directive || !separator || !separators || comment.kind !== "line") return [{ ...whole, ...wholeBody }];
    const starts = [0, ...[...comment.body.matchAll(separators)].map((match) => match.index)];
    return starts.map((start, index) => {
      const end = starts[index + 1] ?? comment.body.length;
      const text = comment.body.slice(start, end);
      const separatorMatch = index > 0 ? text.match(separator) : null;
      const content = separatorMatch ? text.slice((separatorMatch.index ?? 0) + separatorMatch[0].length) : text;
      return { start, end, ...classify(content) };
    });
  };
}
