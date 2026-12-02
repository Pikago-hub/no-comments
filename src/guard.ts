import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { addedByAgent, INTENT_NOTE, TOOL_DIRECTIVES_NOTE, type Finding } from "./agent-check.ts";
import { adoptedRepoAt, pathInRepo } from "./repo.ts";
import { firstLine, plural } from "./text.ts";

export type GuardDecision = { kind: "allow" } | { kind: "deny"; reason: string };

interface Replacement {
  old_string: string;
  new_string: string;
  replace_all?: boolean;
}

const ALLOW: GuardDecision = { kind: "allow" };

export function decideEdit(payload: unknown): GuardDecision {
  const event = payload as { tool_name?: string; tool_input?: Record<string, unknown>; cwd?: string };
  const input = event.tool_input ?? {};
  if (typeof input.file_path !== "string") return ALLOW;
  const path = isAbsolute(input.file_path) ? input.file_path : resolve(event.cwd ?? process.cwd(), input.file_path);
  const repo = adoptedRepoAt(path);
  if (!repo) return ALLOW;
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const after = contentAfter(event.tool_name, input, before);
  if (after === null) return ALLOW;
  const fileInRepo = pathInRepo(repo.root, path);
  const findings = addedByAgent(fileInRepo, after, before, repo.config);
  if (findings.length === 0) return ALLOW;
  return { kind: "deny", reason: refusal(fileInRepo, findings) };
}

function contentAfter(tool: string | undefined, input: Record<string, unknown>, before: string): string | null {
  if (tool === "Write") return typeof input.content === "string" ? input.content : null;
  if (tool === "Edit") return applyAll(before, [input as unknown as Replacement]);
  if (tool === "MultiEdit") return Array.isArray(input.edits) ? applyAll(before, input.edits as Replacement[]) : null;
  return null;
}

function applyAll(content: string, edits: Replacement[]): string | null {
  let result = content;
  for (const edit of edits) {
    if (typeof edit.old_string !== "string" || typeof edit.new_string !== "string") return null;
    if (!result.includes(edit.old_string)) return null;
    result = edit.replace_all ? result.split(edit.old_string).join(edit.new_string) : result.replace(edit.old_string, () => edit.new_string);
  }
  return result;
}

function refusal(file: string, findings: Finding[]): string {
  const count = findings.length === 1 ? "a Comment" : plural(findings.length, "Comment");
  return [
    `no-comments: this edit would add ${count} to ${file}, and this repo allows no comments. Remove them and resend the edit:`,
    ...findings.map((f) => `  line ${f.violation.line}: ${firstLine(f.violation.text)}`),
    `${TOOL_DIRECTIVES_NOTE} ${INTENT_NOTE}`,
  ].join("\n");
}
