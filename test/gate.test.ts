import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, removeTempDirs, ROOT, tempDir, write } from "./support.ts";

const GATE_FROM_SOURCE = ["bun", join(ROOT, "src", "cli.ts"), "gate"];

afterEach(removeTempDirs);

function repoWithBase(base: Record<string, string>): string {
  const root = tempDir("no-comments-gate-");
  git(root, "init", "-q", "-b", "main");
  write(root, base);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "checkout", "-q", "-b", "feature");
  return root;
}

function pullRequest(base: Record<string, string>, change: (root: string) => void): string {
  const root = repoWithBase(base);
  change(root);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "change");
  return root;
}

function gateOutput(root: string, args = ["--base", "main"], env: Record<string, string> = {}) {
  const result = Bun.spawnSync([...GATE_FROM_SOURCE, ...args], { cwd: root, env: { ...process.env, ...env } });
  return { exitCode: result.exitCode, stdout: result.stdout.toString() };
}

describe("the Gate", () => {
  test("fails a change that adds a Comment and annotates the offending line", () => {
    const root = pullRequest({ ".no-comments.json": "{}", "src/a.ts": "export const a = 1;\n" }, (r) =>
      write(r, { "src/a.ts": "export const a = 1;\n// explains b\nexport const b = 2;\n" }),
    );
    const result = gateOutput(root);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("::error file=src/a.ts,line=2,endLine=2,title=no-comments::Comment added: // explains b");
  });

  test("passes a rename or move that adds no Comments", () => {
    const root = pullRequest({ ".no-comments.json": "{}", "src/a.ts": "// already here\nexport const a = 1;\n" }, (r) => {
      mkdirSync(join(r, "lib"));
      git(r, "mv", "src/a.ts", "lib/a.ts");
    });
    expect(gateOutput(root).exitCode).toBe(0);
  });

  test("in Absolute mode fails on any Comment in a file the change touches, and ignores untouched files", () => {
    const base = {
      ".no-comments.json": '{ "mode": "absolute" }',
      "src/a.ts": "// already here\nexport const a = 1;\n",
      "src/b.ts": "// untouched\nexport const b = 1;\n",
    };
    const result = gateOutput(pullRequest(base, (r) => write(r, { "src/a.ts": "// already here\nexport const a = 2;\n" })));
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("::error file=src/a.ts,line=1,");
    expect(result.stdout).not.toContain("src/b.ts");
  });

  test("skips Exempt files", () => {
    const root = pullRequest({ ".no-comments.json": '{ "exempt": ["generated"] }' }, (r) =>
      write(r, { "generated/client.ts": "// written by a tool\n", "dist/bundle.js": "// built\n" }),
    );
    expect(gateOutput(root).exitCode).toBe(0);
  });

  test("a change cannot weaken its own Gate, because the config is read from the merge base", () => {
    const root = pullRequest({ ".no-comments.json": "{}", "src/a.ts": "export const a = 1;\n" }, (r) =>
      write(r, { ".no-comments.json": '{ "exempt": ["**"] }', "src/a.ts": "// sneaked in\nexport const a = 1;\n" }),
    );
    expect(gateOutput(root).exitCode).toBe(1);
  });

  test("checks nothing until the base of the change has the opt-in config", () => {
    const root = pullRequest({ "src/a.ts": "export const a = 1;\n" }, (r) => write(r, { "src/a.ts": "// fine here\n" }));
    const result = gateOutput(root);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(".no-comments.json");
  });

  test("skips a submodule bump instead of failing on it", () => {
    const root = repoWithBase({ ".no-comments.json": "{}" });
    git(root, "update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD")},vendor/sub`);
    git(root, "commit", "-q", "-m", "bump a submodule");
    expect(gateOutput(root).exitCode).toBe(0);
  });

  test("passes a push that starts a new branch, which has nothing to compare against", () => {
    const root = pullRequest({ ".no-comments.json": "{}" }, (r) => write(r, { "src/a.ts": "// new branch\n" }));
    expect(gateOutput(root, ["--base", "0".repeat(40), "--head", "HEAD"]).exitCode).toBe(0);
  });

  test("lists every finding in the job summary, beyond the ten annotations GitHub shows", () => {
    const comments = Array.from({ length: 12 }, (_, i) => `// note ${i}\nexport const v${i} = ${i};`).join("\n");
    const root = pullRequest({ ".no-comments.json": "{}" }, (r) => write(r, { "src/a.ts": `${comments}\n` }));
    const summary = join(tempDir("no-comments-summary-"), "summary.md");
    writeFileSync(summary, "");
    expect(gateOutput(root, ["--base", "main"], { GITHUB_STEP_SUMMARY: summary }).exitCode).toBe(1);
    expect(readFileSync(summary, "utf8").split("\n").filter((line) => line.startsWith("- `src/a.ts:"))).toHaveLength(12);
  });

  test("fails closed when it cannot work out what changed", () => {
    const root = pullRequest({ ".no-comments.json": "{}" }, (r) => write(r, { "src/a.ts": "export const a = 1;\n" }));
    const result = gateOutput(root, ["--base", "no-such-branch"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("::error::");
  });

  test("fails closed on a shallow checkout, with a hint to fetch full history", () => {
    const source = pullRequest({ ".no-comments.json": "{}" }, (r) => write(r, { "src/a.ts": "// added\n" }));
    const clone = tempDir("no-comments-shallow-");
    git(clone, "clone", "-q", "--depth", "1", "--no-single-branch", `file://${source}`, ".");
    const result = gateOutput(clone, ["--base", "origin/main", "--head", "origin/feature"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain("fetch-depth: 0");
  });
});
