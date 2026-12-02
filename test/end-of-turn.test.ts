import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockReasonOf, CLI_FROM_SOURCE, committedRepo, fixture, git, removeTempDirs, runCli, systemMessageOf, write } from "./support.ts";

afterEach(removeTempDirs);

let session = 0;

function turn(root: string) {
  const sessionId = `test-session-${process.pid}-${++session}`;
  const start = () => runCli([...CLI_FROM_SOURCE, "turn-start"], { ...fixture("userpromptsubmit", root), session_id: sessionId }, root);
  const end = (overrides: Record<string, unknown> = {}) =>
    runCli([...CLI_FROM_SOURCE, "end-of-turn"], { ...fixture("stop", root), session_id: sessionId, ...overrides }, root);
  return { start, end };
}

describe("the end-of-turn check", () => {
  test("blocks the end of a turn when a shell command added a Comment, naming the file and line", () => {
    const root = committedRepo({ ".no-comments.json": "{}", "src/a.ts": "export const a = 1;\n" });
    const { start, end } = turn(root);
    start();
    write(root, { "src/a.ts": "export const a = 1;\n// written with sed\nexport const b = 2;\n" });
    const result = end();
    expect(result.exitCode).toBe(0);
    expect(blockReasonOf(result.stdout)).toContain("src/a.ts line 2: // written with sed");
  });

  test("also catches a Comment in a new file the shell created", () => {
    const root = committedRepo({ ".no-comments.json": "{}" });
    const { start, end } = turn(root);
    start();
    write(root, { "src/new.ts": "/* from a heredoc */\nexport const n = 1;\n" });
    expect(blockReasonOf(end().stdout)).toContain("src/new.ts line 1: /* from a heredoc */");
  });

  test("also catches a Comment in a script without an extension, recognised by its shebang", () => {
    const root = committedRepo({ ".no-comments.json": "{}" });
    const { start, end } = turn(root);
    start();
    write(root, { "bin/deploy": "#!/usr/bin/env bash\nset -e # stop on errors\n" });
    expect(blockReasonOf(end().stdout)).toContain("bin/deploy line 2: # stop on errors");
  });

  test("ignores Comments that were already committed", () => {
    const root = committedRepo({ ".no-comments.json": "{}", "src/a.ts": "// committed long ago\nexport const a = 1;\n" });
    const { start, end } = turn(root);
    start();
    write(root, { "src/a.ts": "// committed long ago\nexport const a = 2;\n" });
    expect(end()).toEqual({ exitCode: 0, stdout: "" });
  });

  test("leaves alone Comments that were already uncommitted before the turn started", () => {
    const root = committedRepo({ ".no-comments.json": "{}", "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 1;\n" });
    write(root, { "src/a.ts": "// the user's work in progress\nexport const a = 1;\n", "src/b.ts": "// also the user's\nexport const b = 1;\n" });
    const { start, end } = turn(root);
    start();
    write(root, { "src/a.ts": "// the user's work in progress\nexport const a = 2;\n" });
    expect(end()).toEqual({ exitCode: 0, stdout: "" });
  });

  test("treats a shell mv of a commented file as a rename, not an addition", () => {
    const root = committedRepo({ ".no-comments.json": "{}", "src/a.ts": "// already here\nexport const a = 1;\n" });
    const { start, end } = turn(root);
    start();
    mkdirSync(join(root, "lib"));
    renameSync(join(root, "src", "a.ts"), join(root, "lib", "a.ts"));
    expect(end()).toEqual({ exitCode: 0, stdout: "" });
  });

  test("does nothing in a repo without the opt-in config", () => {
    const root = committedRepo({ "src/a.ts": "export const a = 1;\n" });
    const { start, end } = turn(root);
    start();
    write(root, { "src/a.ts": "// free to comment\n" });
    expect(end()).toEqual({ exitCode: 0, stdout: "" });
  });

  test("blocks again on the next stop only if the Comments changed, and otherwise warns and lets the turn end", () => {
    const root = committedRepo({ ".no-comments.json": "{}" });
    const { start, end } = turn(root);
    start();
    write(root, { "src/a.ts": "// first\n" });
    expect(blockReasonOf(end().stdout)).toContain("// first");
    const repeated = end({ stop_hook_active: true });
    expect(blockReasonOf(repeated.stdout)).toBeNull();
    expect(systemMessageOf(repeated.stdout)).toContain("The Gate will reject them");
    write(root, { "src/a.ts": "// first\n// and another\n" });
    expect(blockReasonOf(end({ stop_hook_active: true }).stdout)).toContain("// and another");
  });

  test("an untracked nested repository does not switch the check off", () => {
    const root = committedRepo({ ".no-comments.json": "{}" });
    mkdirSync(join(root, "nested"));
    git(join(root, "nested"), "init", "-q");
    const { start, end } = turn(root);
    start();
    write(root, { "src/a.ts": "// still caught\n" });
    expect(blockReasonOf(end().stdout)).toContain("// still caught");
  });

  test("an uncommitted edit to the config cannot switch the check off", () => {
    const root = committedRepo({ ".no-comments.json": "{}" });
    const { start, end } = turn(root);
    start();
    writeFileSync(join(root, ".no-comments.json"), '{ "exempt": ["**"] }');
    write(root, { "src/a.ts": "// sneaked in\n" });
    expect(blockReasonOf(end().stdout)).toContain("// sneaked in");
  });

  test("lets the turn end when the checker fails, for example on a broken config", () => {
    const root = committedRepo({ ".no-comments.json": "{ not json" });
    const { start, end } = turn(root);
    start();
    write(root, { "src/a.ts": "// a comment\n" });
    expect(end()).toEqual({ exitCode: 0, stdout: "" });
  });
});
