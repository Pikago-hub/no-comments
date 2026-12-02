import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addedByAgent, isCheckable, mayBeCheckable, TOOL_DIRECTIVES_NOTE, type Finding } from "./agent-check.ts";
import { hashFiles, readBlobs, workingTree } from "./git.ts";
import { adoptedRepoAt, CHECKED_FILE_LIMIT, type AdoptedRepo } from "./repo.ts";
import { contentHash, readTurnState, writeTurnState, type FileSnapshot } from "./turn-state.ts";
import { firstLine, plural } from "./text.ts";

export type TurnDecision = { kind: "allow" } | { kind: "block"; reason: string } | { kind: "warn"; message: string };

interface HookEvent {
  cwd?: string;
  session_id?: string;
  stop_hook_active?: boolean;
}

const ALLOW: TurnDecision = { kind: "allow" };
const SNAPSHOT_FILE_LIMIT = 256 * 1024;
const SNAPSHOT_TOTAL_LIMIT = 16 * 1024 * 1024;

export function recordTurnStart(payload: unknown): void {
  const event = payload as HookEvent;
  if (!event.session_id) return;
  const repo = adoptedRepoAt(event.cwd ?? process.cwd());
  if (!repo) return;
  const files: Record<string, FileSnapshot> = {};
  let budget = SNAPSHOT_TOTAL_LIMIT;
  for (const [path, text] of readCheckable(repo)) {
    const keep = text.length <= SNAPSHOT_FILE_LIMIT && text.length <= budget;
    if (keep) budget -= text.length;
    files[path] = keep ? { hash: contentHash(text), content: text } : { hash: contentHash(text) };
  }
  writeTurnState(event.session_id, { root: repo.root, files });
}

export function decideTurnEnd(payload: unknown): TurnDecision {
  const event = payload as HookEvent;
  const repo = adoptedRepoAt(event.cwd ?? process.cwd());
  if (!repo) return ALLOW;
  const state = event.session_id ? readTurnState(event.session_id) : null;
  const snapshot = state?.root === repo.root ? state.files : null;
  const findings = findingsThisTurn(repo, snapshot);
  if (findings.length === 0) return ALLOW;
  const signature = findings.map((f) => `${f.path}:${f.violation.line}:${f.violation.text}`).sort().join("\n");
  if (event.stop_hook_active && (!event.session_id || state?.lastBlock === signature)) {
    return { kind: "warn", message: `no-comments: this turn ended with ${plural(findings.length, "Comment")} still added. The Gate will reject them in the pull request.` };
  }
  if (event.session_id) writeTurnState(event.session_id, { root: repo.root, files: snapshot ?? {}, lastBlock: signature });
  return {
    kind: "block",
    reason: [
      `no-comments: this turn added ${plural(findings.length, "Comment")} that the Guard could not see, probably written by a shell command or a script. This repo allows no comments, so remove them before finishing:`,
      ...findings.map((f) => `  ${f.path} line ${f.violation.line}: ${firstLine(f.violation.text)}`),
      TOOL_DIRECTIVES_NOTE,
    ].join("\n"),
  };
}

function findingsThisTurn(repo: AdoptedRepo, snapshot: Record<string, FileSnapshot> | null): Finding[] {
  const { changed, deletedBlobs } = workingTree(repo.root);
  const previous = new Map(changed.map((f) => [f.path, f.previousPath]));
  const current = readCheckable(repo, changed.map((f) => f.path));
  const touched = [...current].filter(([path, text]) => snapshot?.[path]?.hash !== contentHash(text));
  const untracked = touched.filter(([path]) => previous.get(path) === null).map(([path]) => path);
  hashFiles(repo.root, untracked).forEach((sha, i) => {
    const source = deletedBlobs.get(sha);
    const path = untracked[i];
    if (source && path) previous.set(path, source);
  });
  const fromHead = touched.filter(([path]) => snapshot?.[path]?.content === undefined && previous.get(path)).map(([path]) => `HEAD:${previous.get(path)}`);
  const headBlobs = readBlobs(repo.root, fromHead);
  const findings: Finding[] = [];
  for (const [path, after] of touched) {
    const before = snapshot?.[path]?.content ?? headBlobs.get(`HEAD:${previous.get(path)}`) ?? "";
    try {
      findings.push(...addedByAgent(path, after, before, repo.config));
    } catch {}
  }
  return findings;
}

function readCheckable(repo: AdoptedRepo, paths?: string[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const path of paths ?? workingTree(repo.root).changed.map((f) => f.path)) {
    if (!mayBeCheckable(path, repo.config)) continue;
    try {
      const stat = lstatSync(join(repo.root, path));
      if (!stat.isFile() || stat.size > CHECKED_FILE_LIMIT) continue;
      const text = readFileSync(join(repo.root, path), "utf8");
      if (isCheckable(path, text)) files.set(path, text);
    } catch {}
  }
  return files;
}
