import type { Comment } from "./comments.ts";

const HEADER_LINES = 10;
const GENERATED_DECLARATION =
  /^(@generated\b|(this (file|code) (is|was|has been) )?(auto-?|automatically )?generated\b|code generated\b|(please )?do not (edit|modify)\b)/i;

const DEFAULT_EXEMPT = [
  "**/node_modules/**",
  "**/.next/**",
  "**/__generated__/**",
  "**/*.gen.*",
  "**/*.generated.*",
  "**/next-env.d.ts",
  "**/expo-env.d.ts",
  "**/.idea/**",
  "**/gradlew",
  "**/gradlew.bat",
  "**/gradle/wrapper/**",
  "**/mvnw",
  "**/.mvn/wrapper/**",
  "dist/**",
  "coverage/**",
  "vendor/**",
  "third_party/**",
  "**/*.md",
  "**/*.mdx",
  "**/*.markdown",
];

export function isExemptPath(pathInRepo: string, patterns: string[]): boolean {
  return exemptionFor(pathInRepo, patterns) !== null;
}

export function exemptionFor(pathInRepo: string, patterns: string[]): string | null {
  const path = pathInRepo.replaceAll("\\", "/").replace(/^\.\//, "");
  const matches = (globs: string[]) => globs.some((glob) => new Bun.Glob(glob).match(path));
  return patterns.find((pattern) => matches(expandPattern(pattern))) ?? DEFAULT_EXEMPT.find((pattern) => matches([pattern])) ?? null;
}

export function declaresItselfGenerated(comments: Comment[]): boolean {
  return comments.some(
    (comment) =>
      comment.line <= HEADER_LINES &&
      comment.body.split("\n").some((line) => GENERATED_DECLARATION.test(line.trim().replace(/^[-*•]\s*/, ""))),
  );
}

function expandPattern(raw: string): string[] {
  let pattern = raw.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  if (pattern.endsWith("/")) pattern += "**";
  if (!pattern.includes("/")) pattern = `**/${pattern}`;
  return /[*?[{]/.test(pattern.replace(/^\*\*\//, "")) ? [pattern] : [pattern, `${pattern}/**`];
}
