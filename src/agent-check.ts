import { check, type Violation } from "./check.ts";
import { languageFor, mayHaveLanguage } from "./comments.ts";
import type { RepoConfig } from "./config.ts";
import { isExemptPath } from "./exempt.ts";

export interface Finding {
  path: string;
  violation: Violation;
}

export const TOOL_DIRECTIVES_NOTE = "Tool directives such as eslint-disable or @ts-expect-error are fine.";
export const INTENT_NOTE = "Put intent in names, types, tests or the PR description instead.";

export function mayBeCheckable(pathInRepo: string, config: RepoConfig): boolean {
  return mayHaveLanguage(pathInRepo) && !isExemptPath(pathInRepo, config.exempt);
}

export function isCheckable(pathInRepo: string, content: string): boolean {
  return languageFor(pathInRepo, content) !== undefined;
}

export function addedByAgent(pathInRepo: string, after: string, before: string, config: RepoConfig): Finding[] {
  return check({ pathInRepo, after, before, config: { ...config, mode: "diff" } }).map((violation) => ({ path: pathInRepo, violation }));
}
