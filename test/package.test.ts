import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { adoptedRepo, recordedPayload, refusalOf, removeTempDirs, ROOT, runGuard, tempDir } from "./support.ts";

const BUNDLE = join(ROOT, "dist", "no-comments.js");

afterEach(removeTempDirs);

function buildCommand(outfile: string): string[] {
  const script: string = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.build;
  return [...script.split(/\s+/), "--outfile", outfile];
}

describe("the installed plugin", () => {
  test("its committed bundle is exactly what the current source builds", () => {
    const out = join(tempDir("no-comments-build-"), "no-comments.js");
    const build = Bun.spawnSync(buildCommand(out), { cwd: ROOT });
    expect(build.exitCode).toBe(0);
    expect(readFileSync(out).equals(readFileSync(BUNDLE))).toBe(true);
  });

  test("its manifest and package.json carry the same version, under the MIT license", () => {
    const manifest = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
    const plugin = manifest(".claude-plugin/plugin.json");
    const pkg = manifest("package.json");
    expect({ version: plugin.version, license: plugin.license }).toEqual({ version: pkg.version, license: pkg.license });
    expect(pkg.license).toBe("MIT");
    expect(readFileSync(join(ROOT, "LICENSE"), "utf8")).toStartWith("MIT License");
  });

  test("its committed bundle carries no path from the machine that built it", () => {
    const bundle = readFileSync(BUNDLE, "utf8");
    expect(bundle).not.toContain(ROOT);
    expect(bundle).not.toMatch(/\/(Users|home)\/[^/"]+\//);
  });

  test("its Guard refuses a Comment when run alone, with no node_modules anywhere near it", () => {
    const pluginDir = tempDir("no-comments-plugin-");
    mkdirSync(join(pluginDir, "dist"));
    copyFileSync(BUNDLE, join(pluginDir, "dist", "no-comments.js"));
    const project = adoptedRepo();
    const payload = recordedPayload("Write", project, { file_path: join(project, "a.ts"), content: "// hello\nexport const a = 1;\n" });
    const result = runGuard(["bun", join(pluginDir, "dist", "no-comments.js"), "guard"], payload, project);
    expect(refusalOf(result.stdout)).toContain("line 1: // hello");
  });
});
