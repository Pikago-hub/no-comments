import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { INTENT_NOTE, TOOL_DIRECTIVES_NOTE } from "./agent-check.ts";
import { CONFIG_FILE } from "./config.ts";
import { detectExemptions } from "./detect-exemptions.ts";
import { filesInRepo, git } from "./git.ts";

export const RULE = `In a repo with a \`${CONFIG_FILE}\`, write no comments in code or config, including doc comments and docstrings. ${INTENT_NOTE} ${TOOL_DIRECTIVES_NOTE}`;

const GATE_ACTION = "Pikago-hub/no-comments";
const CHECKOUT_ACTION = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const WORKFLOWS = ".github/workflows";
const GATE_WORKFLOW = `${WORKFLOWS}/no-comments.yml`;
const GATE_STEP = new RegExp(`^[ \\t-]*uses:[ \\t]*["']?${GATE_ACTION}@`, "im");
const COMMIT_SHA = /^[0-9a-f]{40}$/i;
const SHARED_INSTRUCTIONS = "AGENTS.md";
const INSTRUCTION_FILES = ["CLAUDE.md", ".claude/CLAUDE.md", SHARED_INSTRUCTIONS, "GEMINI.md", ".github/copilot-instructions.md"];

interface PlannedWrite {
  path: string;
  content: string;
  report: string[];
}

export function adopt(cwd: string, pin: string): string[] {
  if (!COMMIT_SHA.test(pin)) throw new Error(`--pin must be a full 40-character commit SHA of ${GATE_ACTION}, not "${pin}".`);
  const root = git(cwd, "rev-parse", "--show-toplevel").trim();
  const files = filesInRepo(root);
  const writes = [...configWrites(root, files), ...workflowWrites(root, pin.toLowerCase()), ...ruleWrites(root, files)];
  for (const { path, content } of writes) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return writes.length > 0 ? writes.flatMap((write) => write.report) : ["no-comments: this repo is already adopted, so nothing changed."];
}

function configWrites(root: string, files: string[]): PlannedWrite[] {
  if (existsSync(join(root, CONFIG_FILE))) return [];
  const exemptions = detectExemptions(root, files);
  const config = { mode: "diff", directives: [], exempt: exemptions.map((exemption) => exemption.pattern) };
  const report =
    exemptions.length > 0
      ? [`no-comments: created ${CONFIG_FILE} in Diff mode, with these Exempt files:`, ...exemptions.map(({ pattern, reason }) => `  ${pattern} (${reason})`)]
      : [`no-comments: created ${CONFIG_FILE} in Diff mode; it detected no Exempt files.`];
  return [{ path: CONFIG_FILE, content: `${JSON.stringify(config, null, 2)}\n`, report }];
}

function workflowWrites(root: string, pin: string): PlannedWrite[] {
  if (workflowTexts(root).some((text) => GATE_STEP.test(text))) return [];
  if (existsSync(join(root, GATE_WORKFLOW))) {
    throw new Error(`${GATE_WORKFLOW} exists and does not run the Gate. Move it aside, or add a step that uses ${GATE_ACTION}@${pin} to it.`);
  }
  return [{ path: GATE_WORKFLOW, content: gateWorkflow(pin), report: [`no-comments: created ${GATE_WORKFLOW}, which runs the Gate pinned to ${pin}.`] }];
}

function workflowTexts(root: string): string[] {
  const dir = join(root, WORKFLOWS);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => readFileSync(join(dir, name), "utf8"));
}

function gateWorkflow(pin: string): string {
  return [
    "name: no-comments",
    "on:",
    "  pull_request:",
    "  merge_group:",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  no-comments:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    `      - uses: ${CHECKOUT_ACTION}`,
    "        with:",
    "          fetch-depth: 0",
    `      - uses: ${GATE_ACTION}@${pin}`,
    "",
  ].join("\n");
}

function ruleWrites(root: string, files: string[]): PlannedWrite[] {
  const targets = INSTRUCTION_FILES.filter((path) => path === SHARED_INSTRUCTIONS || (files.includes(path) && existsSync(join(root, path))));
  return targets.flatMap((path) => {
    if (!existsSync(join(root, path))) return [{ path, content: `${RULE}\n`, report: [`no-comments: created ${path} with the Rule.`] }];
    const text = readFileSync(join(root, path), "utf8");
    if (text.split(/\r?\n/).some((line) => line.trim() === RULE)) return [];
    return [{ path, content: withRule(text), report: [`no-comments: added the Rule to ${path}.`] }];
  });
}

function withRule(text: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const body = text.replace(/(?:\r?\n)+$/, "");
  if (body.trim() === "") return `${RULE}${eol}`;
  const heading = /^#{1,6}[ \t]/m.test(body) ? `## Code comments${eol}${eol}` : "";
  return `${body}${eol}${eol}${heading}${RULE}${eol}`;
}
