import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { RULE } from "../src/adopt.ts";
import { check } from "../src/check.ts";
import { parseRepoConfig } from "../src/config.ts";
import { CLI_FROM_SOURCE, committedRepo, git, removeTempDirs, ROOT } from "./support.ts";

const PIN = "0123456789abcdef0123456789abcdef01234567";
const NEWER_PIN = "fedcba9876543210fedcba9876543210fedcba98";
const ABSOLUTE = { mode: "absolute" as const, directives: [], exempt: [] };

afterEach(removeTempDirs);

function adoptOutput(root: string, args = ["--pin", PIN]) {
  const result = Bun.spawnSync([...CLI_FROM_SOURCE, "adopt", ...args], { cwd: root });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function uncommitted(root: string): string {
  return git(root, "status", "--porcelain", "--untracked-files=all");
}

describe("adopting a repo", () => {
  test("writes the config in Diff mode, the Gate pinned to the given commit, and the Rule", () => {
    const instructions = "# Project\n\nUse bun.\n";
    const root = committedRepo({ "CLAUDE.md": instructions, "src/app.ts": "export const app = 1;\n" });
    const result = adoptOutput(root);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(read(root, ".no-comments.json"))).toEqual({ mode: "diff", directives: [], exempt: [] });
    const workflow = Bun.YAML.parse(read(root, ".github/workflows/no-comments.yml")) as {
      on: Record<string, unknown>;
      jobs: Record<string, { steps: { uses: string }[] }>;
    };
    expect(Object.keys(workflow.on)).toContain("pull_request");
    expect(workflow.jobs["no-comments"]?.steps.map((step) => step.uses)).toEqual([
      expect.stringMatching(/^actions\/checkout@[0-9a-f]{40}$/),
      `Pikago-hub/no-comments@${PIN}`,
    ]);
    const added = read(root, "CLAUDE.md").slice(instructions.length);
    expect(added).toMatch(/^\n## Code comments\n\n[^\n]+\n$/);
    const rule = added.trim().split("\n").at(-1);
    expect(rule).toContain("`.no-comments.json`");
    expect(rule).toContain("names, types, tests or the PR description");
    expect(read(root, "AGENTS.md")).toBe(`${rule}\n`);
    for (const path of [".no-comments.json", ".github/workflows/no-comments.yml"]) {
      expect(check({ pathInRepo: path, after: read(root, path), config: ABSOLUTE })).toEqual([]);
    }
    expect(result.stdout).toContain("created .no-comments.json in Diff mode");
    expect(result.stdout).toContain(`created .github/workflows/no-comments.yml, which runs the Gate pinned to ${PIN}.`);
    expect(result.stdout).toContain("added the Rule to CLAUDE.md.");
    expect(result.stdout).toContain("created AGENTS.md with the Rule.");
  });

  test("lists the migration files, generated output and vendored code it detects as exempt", () => {
    const root = committedRepo({
      "db/drizzle/0000_init.sql": "create table a (id int);\n",
      "db/drizzle/meta/_journal.json": "{}\n",
      "db/drizzle/_archive/0000_old.sql": "create table z (id int);\n",
      "db/drizzle/__tests__/journal.test.ts": "export const journal = 1;\n",
      "prisma/migrations/20240101000000_init/migration.sql": "-- CreateTable\ncreate table b (id int);\n",
      "prisma/migrations/migration_lock.toml": 'provider = "postgresql"\n',
      "api/shop/migrations/__init__.py": "",
      "api/shop/migrations/0001_initial.py": "from django.db import migrations\n",
      "alembic/env.py": "import alembic\n",
      "alembic/script.py.mako": "${upgrades}\n",
      "alembic/versions/ae1027a6acf_add_column.py": "revision = 'ae1027a6acf'\n",
      "services/billing/sql/V1__init.sql": "create table c (id int);\n",
      "sql/seed-users.sql": "insert into a values (1);\n",
      "app/src/main/java/com/shop/data/migration/Migrations.kt": "val MIGRATION_1_2 = 1\n",
      "src/generated/client.ts": "export const client = 1;\n",
      "web/src/vendor/chart.js": "export const chart = 1;\n",
      "vendor/lib/lib.go": "package lib\n",
      ".gitattributes": "*.pb.ts linguist-generated=true\nassets/lib/** linguist-vendored\ndocs/** -linguist-generated\n",
      "src/app.ts": "export const app = 1;\n",
    });
    const result = adoptOutput(root);
    expect(result.exitCode).toBe(0);
    const config = parseRepoConfig(read(root, ".no-comments.json"));
    expect(config.exempt).toEqual([
      "*.pb.ts",
      "alembic/versions/*.py",
      "api/shop/migrations/*.py",
      "assets/lib/**",
      "db/drizzle/*.sql",
      "db/drizzle/_archive/*.sql",
      "prisma/migrations/*/*.sql",
      "services/billing/sql/*.sql",
      "src/generated/",
      "web/src/vendor/",
    ]);
    expect(check({ pathInRepo: "db/drizzle/0001_next.sql", after: "-- Custom SQL migration file\n", config })).toEqual([]);
    expect(check({ pathInRepo: "db/drizzle/__tests__/journal.test.ts", after: "// explains the journal\n", config })).toHaveLength(1);
    expect(result.stdout).toContain("  db/drizzle/*.sql (migrations)");
    expect(result.stdout).toContain("  src/generated/ (generated output)");
    expect(result.stdout).toContain("  web/src/vendor/ (vendored code)");
  });

  test("re-running adopt in an Adopted repo changes nothing", () => {
    const root = committedRepo({ "CLAUDE.md": "# Project\n", "db/migrations/0001_init.sql": "create table a (id int);\n" });
    adoptOutput(root);
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "adopt");
    const again = adoptOutput(root, ["--pin", NEWER_PIN]);
    expect(again.exitCode).toBe(0);
    expect(again.stdout.trim()).toBe("no-comments: this repo is already adopted, so nothing changed.");
    expect(uncommitted(root)).toBe("");
  });

  test("leaves a hand-made adoption alone: its own config, the Gate in another workflow, and the Rule already in place", () => {
    const root = committedRepo({
      ".no-comments.json": '{ "mode": "absolute" }\n',
      ".github/workflows/ci.yml": `jobs:\n  test:\n    steps:\n      - uses: Pikago-hub/no-comments@${NEWER_PIN}\n`,
      "AGENTS.md": `Use bun.\n\n${RULE}\n\nRun the tests.\n`,
    });
    const result = adoptOutput(root);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("no-comments: this repo is already adopted, so nothing changed.");
    expect(uncommitted(root)).toBe("");
  });

  test("creates AGENTS.md with the Rule when the repo has no agent instruction file", () => {
    const root = committedRepo({ "src/app.ts": "export const app = 1;\n" });
    adoptOutput(root);
    expect(read(root, "AGENTS.md")).toBe(`${RULE}\n`);
    expect(existsSync(join(root, "CLAUDE.md"))).toBe(false);
  });

  test("adds the Rule once to each instruction file, even when CLAUDE.md links to AGENTS.md", () => {
    const both = committedRepo({ "CLAUDE.md": "Use bun.\n", ".github/copilot-instructions.md": "Use bun.\n\n" });
    const linked = committedRepo({ "AGENTS.md": "Use bun.\n" });
    symlinkSync("AGENTS.md", join(linked, "CLAUDE.md"));
    git(linked, "add", "-A");
    git(linked, "commit", "-q", "-m", "link");
    adoptOutput(both);
    adoptOutput(linked);
    expect(read(both, "CLAUDE.md")).toBe(`Use bun.\n\n${RULE}\n`);
    expect(read(both, ".github/copilot-instructions.md")).toBe(`Use bun.\n\n${RULE}\n`);
    expect(read(both, "AGENTS.md")).toBe(`${RULE}\n`);
    expect(read(linked, "AGENTS.md")).toBe(`Use bun.\n\n${RULE}\n`);
  });

  test("the README gives the Rule and the Gate's workflow word for word as adopt writes them", () => {
    const root = committedRepo({ "src/app.ts": "export const app = 1;\n" });
    expect(adoptOutput(root).exitCode).toBe(0);
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain(RULE);
    expect(readme).toContain(read(root, ".github/workflows/no-comments.yml").replace(PIN, "<commit of a release>"));
  });

  test("refuses a pin that is not a full commit SHA, and writes nothing", () => {
    const root = committedRepo({ "src/app.ts": "export const app = 1;\n" });
    const result = adoptOutput(root, ["--pin", "v1"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("no-comments: --pin must be a full 40-character commit SHA");
    expect(uncommitted(root)).toBe("");
  });

  test("never overwrites a no-comments workflow that does not run the Gate", () => {
    const root = committedRepo({ ".github/workflows/no-comments.yml": "on: push\njobs:\n  lint:\n    steps:\n      - run: npm run lint\n" });
    const result = adoptOutput(root);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("no-comments: .github/workflows/no-comments.yml exists and does not run the Gate");
    expect(uncommitted(root)).toBe("");
  });
});
