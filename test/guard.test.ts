import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adoptedRepo, GUARD_FROM_SOURCE, recordedPayload, refusalOf, removeTempDirs, runGuard } from "./support.ts";

afterEach(removeTempDirs);

describe("the Guard", () => {
  test("refuses a Write that adds a Comment in an Adopted repo and names each Comment", () => {
    const root = adoptedRepo();
    const payload = recordedPayload("Write", root, {
      file_path: join(root, "src", "a.ts"),
      content: "export const a = 1;\n// explains b\nexport const b = 2;\n",
    });
    const result = runGuard(GUARD_FROM_SOURCE, payload);
    expect(result.exitCode).toBe(0);
    expect(refusalOf(result.stdout)).toContain("line 2: // explains b");
  });

  test("stays silent on an Edit that adds no Comment, so the edit goes ahead", () => {
    const root = adoptedRepo();
    const file = join(root, "src", "a.ts");
    writeFileSync(file, "// kept\nexport const a = 1;\n");
    const payload = recordedPayload("Edit", root, { file_path: file, old_string: "a = 1", new_string: "a = 2" });
    expect(runGuard(GUARD_FROM_SOURCE, payload)).toEqual({ exitCode: 0, stdout: "" });
  });

  test("refuses a MultiEdit, the tool older Claude Code versions have, when any edit adds a Comment", () => {
    const root = adoptedRepo();
    const file = join(root, "src", "a.ts");
    writeFileSync(file, "export const a = 1;\nexport const b = 2;\n");
    const edit = recordedPayload("Edit", root, { file_path: file }) as Record<string, unknown>;
    const payload = {
      ...edit,
      tool_name: "MultiEdit",
      tool_input: {
        file_path: file,
        edits: [
          { old_string: "a = 1", new_string: "a = 10" },
          { old_string: "export const b = 2;", new_string: "/* why */\nexport const b = 2;" },
        ],
      },
    };
    expect(refusalOf(runGuard(GUARD_FROM_SOURCE, payload).stdout)).toContain("line 2: /* why */");
  });

  test("never refuses an edit for Comments it does not add, even in Absolute mode", () => {
    const root = adoptedRepo('{ "mode": "absolute" }');
    const file = join(root, "src", "a.ts");
    writeFileSync(file, "// already here\nexport const a = 1;\n");
    const payload = recordedPayload("Edit", root, { file_path: file, old_string: "a = 1", new_string: "a = 2" });
    expect(runGuard(GUARD_FROM_SOURCE, payload)).toEqual({ exitCode: 0, stdout: "" });
  });

  test("an uncommitted edit to the config cannot switch the Guard off", () => {
    const root = adoptedRepo();
    writeFileSync(join(root, ".no-comments.json"), '{ "exempt": ["**"] }');
    const payload = recordedPayload("Write", root, { file_path: join(root, "src", "a.ts"), content: "// sneaked in\n" });
    expect(refusalOf(runGuard(GUARD_FROM_SOURCE, payload).stdout)).toContain("// sneaked in");
  });

  test("checks nothing in a repo without the opt-in config at its root, even if a subfolder has one", () => {
    const root = adoptedRepo(null);
    mkdirSync(join(root, "src", "nested"));
    writeFileSync(join(root, "src", "nested", ".no-comments.json"), "{}");
    const payload = recordedPayload("Write", root, { file_path: join(root, "src", "nested", "a.ts"), content: "// free to comment\n" });
    expect(runGuard(GUARD_FROM_SOURCE, payload)).toEqual({ exitCode: 0, stdout: "" });
  });

  test("allows a Comment in a file the repo config exempts", () => {
    const root = adoptedRepo('{ "exempt": ["src/legacy/**"] }');
    mkdirSync(join(root, "src", "legacy"));
    const payload = recordedPayload("Write", root, { file_path: join(root, "src", "legacy", "old.ts"), content: "// kept as-is\n" });
    expect(runGuard(GUARD_FROM_SOURCE, payload)).toEqual({ exitCode: 0, stdout: "" });
  });

  test("lets the edit through when the checker fails, for example on a broken config", () => {
    const root = adoptedRepo("{ not json");
    const payload = recordedPayload("Write", root, { file_path: join(root, "src", "a.ts"), content: "// a comment\n" });
    expect(runGuard(GUARD_FROM_SOURCE, payload)).toEqual({ exitCode: 0, stdout: "" });
  });
});
