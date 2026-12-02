import { check, type Violation } from "./check.ts";
import { CONFIG_FILE, parseRepoConfig, type Mode } from "./config.ts";
import { changedFiles, git, mergeBase, tryGit } from "./git.ts";
import { firstLine, plural } from "./text.ts";

export interface GateRun {
  exitCode: number;
  lines: string[];
  summary: string;
}

interface Finding {
  path: string;
  violation: Violation;
}

const NO_BASE = /^0+$/;

export function runGate(cwd: string, base: string, head: string): GateRun {
  if (NO_BASE.test(base)) return pass(`no-comments: ${head} has no base to compare against, so there is nothing to check.`);
  const root = git(cwd, "rev-parse", "--show-toplevel").trim();
  const from = mergeBase(root, base, head);
  const configText = tryGit(root, "show", `${from}:${CONFIG_FILE}`);
  if (configText === null) return pass(`no-comments: the base of this change has no ${CONFIG_FILE}, so there is nothing to check yet.`);
  const config = parseRepoConfig(configText);
  const findings: Finding[] = [];
  for (const file of changedFiles(root, from, head)) {
    const after = git(root, "show", `${head}:${file.path}`);
    const before = file.previousPath ? git(root, "show", `${from}:${file.previousPath}`) : "";
    for (const violation of check({ pathInRepo: file.path, after, before, config })) findings.push({ path: file.path, violation });
  }
  const files = new Set(findings.map((f) => f.path)).size;
  const verdict =
    findings.length === 0
      ? `no-comments: no Comments ${verb(config.mode)} (${modeName(config.mode)}).`
      : `no-comments: ${plural(findings.length, "Comment")} ${verb(config.mode)} in ${plural(files, "file")} (${modeName(config.mode)}). Remove them; Tool directives are fine.`;
  return {
    exitCode: findings.length === 0 ? 0 : 1,
    lines: [...findings.map((f) => errorCommand(f, config.mode)), verdict],
    summary: [`### ${verdict}`, "", ...findings.map((f) => `- \`${f.path}:${f.violation.line}\` ${firstLine(f.violation.text)}`)].join("\n"),
  };
}

export function internalErrorCommand(message: string): string {
  return `::error::${escapeData(`no-comments could not check this change: ${message}`)}`;
}

function pass(message: string): GateRun {
  return { exitCode: 0, lines: [message], summary: message };
}

function verb(mode: Mode): string {
  return mode === "absolute" ? "found" : "added";
}

function modeName(mode: Mode): string {
  return mode === "absolute" ? "Absolute mode" : "Diff mode";
}

function errorCommand({ path, violation }: Finding, mode: Mode): string {
  const message = `${mode === "absolute" ? "Comment in an Absolute mode repo" : "Comment added"}: ${firstLine(violation.text)}`;
  return `::error file=${escapeProperty(path)},line=${violation.line},endLine=${violation.endLine},title=no-comments::${escapeData(message)}`;
}

function escapeData(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function escapeProperty(value: string): string {
  return escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}
