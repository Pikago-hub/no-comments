import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const ROOT = join(import.meta.dir, "..");
export const CLI_FROM_SOURCE = ["bun", join(ROOT, "src", "cli.ts")];
export const GUARD_FROM_SOURCE = [...CLI_FROM_SOURCE, "guard"];

const temps: string[] = [];

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

export function committedRepo(files: Record<string, string>): string {
  const root = tempDir("no-comments-repo-");
  git(root, "init", "-q", "-b", "main");
  write(root, files);
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", "base");
  return root;
}

export function adoptedRepo(config: string | null = "{}"): string {
  const root = committedRepo(config === null ? {} : { ".no-comments.json": config });
  mkdirSync(join(root, "src"));
  return root;
}

export function fixture(name: string, root: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(import.meta.dir, "fixtures", `${name}-payload.json`), "utf8").replaceAll("<ROOT>", root));
}

export function recordedPayload(tool: "Write" | "Edit", root: string, toolInput: Record<string, unknown>): unknown {
  const payload = fixture(tool.toLowerCase(), root);
  return { ...payload, tool_input: { ...(payload.tool_input as object), ...toolInput } };
}

export function runCli(command: string[], input: unknown, cwd?: string): { exitCode: number; stdout: string } {
  const result = Bun.spawnSync(command, { cwd, stdin: Buffer.from(JSON.stringify(input)) });
  return { exitCode: result.exitCode, stdout: result.stdout.toString().trim() };
}

export function runGuard(command: string[], payload: unknown, cwd?: string): { exitCode: number; stdout: string } {
  return runCli(command, payload, cwd);
}

export function refusalOf(stdout: string): string | null {
  if (!stdout) return null;
  const output = JSON.parse(stdout).hookSpecificOutput;
  return output?.permissionDecision === "deny" ? output.permissionDecisionReason : null;
}

export function blockReasonOf(stdout: string): string | null {
  if (!stdout) return null;
  const output = JSON.parse(stdout);
  return output.decision === "block" ? output.reason : null;
}

export function systemMessageOf(stdout: string): string | null {
  return stdout ? (JSON.parse(stdout).systemMessage ?? null) : null;
}
