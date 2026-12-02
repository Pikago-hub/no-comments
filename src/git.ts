export interface ChangedFile {
  path: string;
  previousPath: string | null;
}

export interface WorkingTree {
  changed: ChangedFile[];
  deletedBlobs: Map<string, string>;
}

interface RawEntry {
  status: string;
  oldSha: string;
  newMode: string;
  path: string;
  previousPath: string | null;
}

const REGULAR_FILE = /^100(644|755)$/;

export function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`);
  return result.stdout.toString();
}

export function tryGit(cwd: string, ...args: string[]): string | null {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  return result.exitCode === 0 ? result.stdout.toString() : null;
}

export function filesInRepo(root: string): string[] {
  return git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
}

export function trackedFiles(root: string): string[] {
  return git(root, "ls-files", "-z").split("\0").filter(Boolean);
}

export function mergeBase(root: string, base: string, head: string): string {
  const found = tryGit(root, "merge-base", base, head);
  if (found) return found.trim();
  if (tryGit(root, "rev-parse", "--is-shallow-repository")?.trim() === "true") {
    throw new Error(`this checkout is shallow, so ${base} and ${head} have no merge base here. Check out with fetch-depth: 0.`);
  }
  throw new Error(`no merge base between ${base} and ${head}. Is ${base} fetched?`);
}

export function changedFiles(root: string, from: string, to: string): ChangedFile[] {
  return toChangedFiles(rawDiff(root, from, to));
}

export function workingTree(root: string): WorkingTree {
  const hasHead = tryGit(root, "rev-parse", "--verify", "-q", "HEAD") !== null;
  const entries = hasHead ? rawDiff(root, "HEAD") : [];
  const listed = hasHead ? ["--others"] : ["--others", "--cached"];
  const added = git(root, "ls-files", ...listed, "--exclude-standard", "-z")
    .split("\0")
    .filter(Boolean)
    .map((path) => ({ path, previousPath: null }));
  const deletedBlobs = new Map(entries.filter((e) => e.status === "D").map((e) => [e.oldSha, e.path] as const));
  return { changed: [...toChangedFiles(entries), ...added], deletedBlobs };
}

export function readBlobs(root: string, specs: string[]): Map<string, string> {
  const blobs = new Map<string, string>();
  if (specs.length === 0) return blobs;
  const result = Bun.spawnSync(["git", "cat-file", "--batch"], { cwd: root, stdin: Buffer.from(`${specs.join("\n")}\n`) });
  if (result.exitCode !== 0) throw new Error(`git cat-file --batch failed: ${result.stderr.toString().trim()}`);
  const output = result.stdout;
  let offset = 0;
  for (const spec of specs) {
    const end = output.indexOf(10, offset);
    const header = output.subarray(offset, end).toString();
    offset = end + 1;
    const [, type, size] = header.split(" ");
    if (type !== "blob" || size === undefined) continue;
    blobs.set(spec, output.subarray(offset, offset + Number(size)).toString("utf8"));
    offset += Number(size) + 1;
  }
  return blobs;
}

export function hashFiles(root: string, paths: string[]): string[] {
  if (paths.length === 0) return [];
  const result = Bun.spawnSync(["git", "hash-object", "--stdin-paths"], { cwd: root, stdin: Buffer.from(`${paths.join("\n")}\n`) });
  return result.exitCode === 0 ? result.stdout.toString().trim().split("\n") : [];
}

function rawDiff(root: string, ...revs: string[]): RawEntry[] {
  const fields = git(root, "diff", "--raw", "-z", "-M", "-l0", "--no-abbrev", ...revs).split("\0").filter(Boolean);
  const entries: RawEntry[] = [];
  for (let i = 0; i < fields.length; ) {
    const [, newMode = "", oldSha = "", , status = ""] = (fields[i++] ?? "").split(" ");
    const renamed = status.startsWith("R");
    const previousPath = renamed ? (fields[i++] ?? null) : null;
    entries.push({ status, oldSha, newMode, path: fields[i++] ?? "", previousPath });
  }
  return entries;
}

function toChangedFiles(entries: RawEntry[]): ChangedFile[] {
  return entries
    .filter((e) => /^[AMRT]/.test(e.status) && REGULAR_FILE.test(e.newMode))
    .map((e) => ({ path: e.path, previousPath: e.status.startsWith("R") ? e.previousPath : e.status === "A" ? null : e.path }));
}
