import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { CONFIG_FILE, parseRepoConfig, type RepoConfig } from "./config.ts";
import { tryGit } from "./git.ts";

export const CHECKED_FILE_LIMIT = 2 * 1024 * 1024;

export interface AdoptedRepo {
  root: string;
  config: RepoConfig;
}

export function adoptedRepoAt(path: string): AdoptedRepo | null {
  const root = tryGit(nearestDirectory(path), "rev-parse", "--show-toplevel")?.trim();
  if (!root) return null;
  const committed = tryGit(root, "show", `HEAD:${CONFIG_FILE}`);
  const text = committed ?? (existsSync(join(root, CONFIG_FILE)) ? readFileSync(join(root, CONFIG_FILE), "utf8") : null);
  return text === null ? null : { root, config: parseRepoConfig(text) };
}

export type UnreadableText = { skipped: "too-large" | "not-utf8" };

export function adoptedConfig(root: string): RepoConfig {
  const path = join(root, CONFIG_FILE);
  if (!existsSync(path)) throw new Error(`this repo has no ${CONFIG_FILE}, so it is not Adopted. Run /no-comments adopt first.`);
  return parseRepoConfig(readFileSync(path, "utf8"));
}

export function readRepoText(path: string): string | UnreadableText | null {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  if (stat.size > CHECKED_FILE_LIMIT) return { skipped: "too-large" };
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  } catch {
    return { skipped: "not-utf8" };
  }
}

export function pathInRepo(root: string, path: string): string {
  const dir = nearestDirectory(path);
  return relative(root, join(realpathSync(dir), relative(dir, path)));
}

function nearestDirectory(path: string): string {
  let dir = path;
  while (!(existsSync(dir) && statSync(dir).isDirectory())) {
    const parent = dirname(dir);
    if (parent === dir) return dir;
    dir = parent;
  }
  return dir;
}
