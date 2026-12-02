import { addedComments } from "./adding.ts";
import { extractComments, languageFor, type Comment, type CommentKind } from "./comments.ts";
import type { RepoConfig } from "./config.ts";
import { directiveMatcher } from "./directives.ts";
import { declaresItselfGenerated, isExemptPath } from "./exempt.ts";

export interface CheckInput {
  pathInRepo: string;
  after: string;
  before?: string;
  config: RepoConfig;
}

export interface Violation {
  line: number;
  endLine: number;
  kind: CommentKind;
  text: string;
}

export function check(input: CheckInput): Violation[] {
  if (isExemptPath(input.pathInRepo, input.config.exempt)) return [];
  const beforeContent = input.before ?? "";
  const language = languageFor(input.pathInRepo, input.after) ?? languageFor(input.pathInRepo, beforeContent);
  if (!language) return [];
  const after = extractComments(language, input.pathInRepo, input.after);
  const before = extractComments(language, input.pathInRepo, beforeContent);
  if (declaresItselfGenerated(beforeContent.length > 0 ? before : after)) return [];
  const isDirective = directiveMatcher(language, input.config.directives);
  const withoutDirectives = (list: Comment[]) => list.filter((c) => !isDirective(c));
  const baseline = input.config.mode === "absolute" ? [] : withoutDirectives(before);
  return addedComments(baseline, withoutDirectives(after)).map(({ line, endLine, kind, text }) => ({
    line,
    endLine,
    kind,
    text,
  }));
}
