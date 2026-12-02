import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mayHaveLanguage } from "./comments.ts";
import { CONFIG_FILE, withAbsoluteMode, type RepoConfig } from "./config.ts";
import { exemptionFor } from "./exempt.ts";
import { git, trackedFiles } from "./git.ts";
import { adoptedConfig, readRepoText } from "./repo.ts";
import { sweepFile, type FileSweep, type SkipReason } from "./sweep.ts";
import { listOf, plural } from "./text.ts";

type RepoSkipReason = SkipReason | "too-large" | "not-utf8";

const SKIPS: Record<RepoSkipReason, { counted: string } | { listed: string } | null> = {
  exempt: { counted: "Exempt file" },
  generated: { counted: "generated file" },
  "mixed-line-endings": { listed: "mixed line endings, so not swept" },
  "no-python3": { listed: "python3 isn't installed to verify it, so not swept" },
  "no-bash": { listed: "bash isn't installed to verify it, so not swept" },
  "no-zsh": { listed: "zsh isn't installed to verify it, so not swept" },
  "too-large": { listed: "larger than 2 MB, so not swept" },
  "not-utf8": { listed: "not UTF-8, so not swept" },
  unparsable: { listed: "doesn't parse, so not swept" },
  unsupported: null,
};

export interface RepoSweep {
  lines: string[];
  exitCode: number;
}

interface Tally {
  count: number;
  firstPath: string;
}

export function sweepRepo(cwd: string, write: boolean): RepoSweep {
  const root = git(cwd, "rev-parse", "--show-toplevel").trim();
  const config = adoptedConfig(root);
  const counts = new Map<string, Tally>();
  const kinds = new Map<string, Tally>();
  const exemptions = new Map<string, Tally>();
  const generated: string[] = [];
  const needHuman: string[] = [];
  const failures: string[] = [];
  let changedFiles = 0;
  let removed = 0;
  const skip = (path: string, reason: RepoSkipReason) => {
    const skipped = SKIPS[reason];
    if (reason === "generated") generated.push(path);
    if (skipped && "counted" in skipped) tally(counts, skipped.counted, path);
    else if (skipped) needHuman.push(`${path}: ${skipped.listed}`);
  };
  for (const path of trackedFiles(root)) {
    if (!mayHaveLanguage(path)) continue;
    const exemption = exemptionFor(path, config.exempt);
    if (exemption !== null) {
      skip(path, "exempt");
      tally(exemptions, exemption, path);
      continue;
    }
    const content = readRepoText(join(root, path));
    if (content === null) continue;
    if (typeof content !== "string") {
      skip(path, content.skipped);
      continue;
    }
    const result = sweepOrFail(path, content, config);
    if (result.status === "skipped") {
      skip(path, result.reason);
      continue;
    }
    if (result.status === "failed") {
      failures.push(`${path}: ${result.reason}`);
      continue;
    }
    for (const kind of result.directivesKept) tally(kinds, kind, path);
    needHuman.push(...result.flags.map((flag) => `${path}:${write ? flag.lineAfter : flag.line}: ${flag.reason}`));
    if (result.after === content) continue;
    changedFiles++;
    removed += result.removed;
    if (write) writeFileSync(join(root, path), result.after);
  }
  const directivesKept = total(kinds);
  const switchesMode = config.mode !== "absolute";
  if (write && switchesMode) writeFileSync(join(root, CONFIG_FILE), withAbsoluteMode(readFileSync(join(root, CONFIG_FILE), "utf8")));
  const summary = write
    ? `no-comments: the Sweep removed ${plural(removed, "Comment")} from ${plural(changedFiles, "file")} and kept ${plural(directivesKept, "Tool directive")}.`
    : `no-comments: a Sweep would remove ${plural(removed, "Comment")} from ${plural(changedFiles, "file")} and keep ${plural(directivesKept, "Tool directive")}. Nothing was written.`;
  const skipped = Object.values(SKIPS).flatMap((skip) => (skip && "counted" in skip && counts.has(skip.counted) ? [plural(counts.get(skip.counted)?.count ?? 0, skip.counted)] : []));
  return {
    lines: [
      summary,
      ...(skipped.length > 0 ? [`no-comments: skipped ${listOf(skipped)}.`] : []),
      ...(switchesMode ? [write ? `no-comments: switched ${CONFIG_FILE} to Absolute mode.` : `no-comments: a write would switch ${CONFIG_FILE} to Absolute mode.`] : []),
      ...section(`no-comments: Tool directives, by kind (${directivesKept}):`, byCount(kinds)),
      ...section(`no-comments: Exempt files, by pattern (${total(exemptions)}):`, byCount(exemptions)),
      ...section(`no-comments: files that say they are generated (${generated.length}):`, generated),
      ...section(`no-comments: these need a human (${needHuman.length}):`, needHuman),
      ...section(`no-comments: these failed verification, so the Sweep leaves them unchanged (${failures.length}):`, failures),
    ],
    exitCode: failures.length > 0 ? 1 : 0,
  };
}

function sweepOrFail(pathInRepo: string, content: string, config: RepoConfig): FileSweep {
  try {
    return sweepFile({ pathInRepo, content, config });
  } catch (error) {
    return { status: "failed", reason: `the Sweep crashed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function tally(counts: Map<string, Tally>, key: string, path: string): void {
  const entry = counts.get(key);
  if (entry) entry.count++;
  else counts.set(key, { count: 1, firstPath: path });
}

function total(counts: Map<string, Tally>): number {
  return [...counts.values()].reduce((sum, { count }) => sum + count, 0);
}

function byCount(counts: Map<string, Tally>): string[] {
  return [...counts]
    .sort(([a, m], [b, n]) => n.count - m.count || (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, { count, firstPath }]) => `${key} (${count}), as in ${firstPath}`);
}

function section(heading: string, items: string[]): string[] {
  return items.length > 0 ? [heading, ...items.map((item) => `  ${item}`)] : [];
}
