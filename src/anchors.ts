import { join } from "node:path";
import { languageFor, mayHaveLanguage } from "./comments.ts";
import { isExemptPath } from "./exempt.ts";
import { git, mergeBase, readBlobs } from "./git.ts";
import { hasLiterals, literalsOf, type Literal } from "./literals.ts";
import { adoptedConfig, readRepoText } from "./repo.ts";
import { lineIndex, listOf, plural } from "./text.ts";

export interface AnchorRun {
  lines: string[];
  exitCode: number;
}

interface RepoFile {
  path: string;
  before: string;
  after: string | null;
}

interface SweptFile extends RepoFile {
  after: string;
}

interface CodeMap {
  code: string;
  positions: number[];
  inComment: Uint8Array;
}

type Direction = "first" | "last" | "only";

interface CommentPlace {
  source: SweptFile;
  before: CodeMap;
  after: CodeMap;
  codeIndex: number;
  nowAt: number | null;
}

interface NamedFiles {
  all: Set<string>;
  visibleTo(literal: Literal): Set<string>;
}

type Assessment =
  | { status: "still"; uses: Literal[]; place: CommentPlace; direction: Direction }
  | { status: "proven"; uses: Literal[]; replacement: string; place: CommentPlace; direction: Direction }
  | { status: "elsewhere"; uses: Literal[]; replacement: string; place: CommentPlace; direction: Direction; otherAt: number }
  | { status: "changed"; uses: Literal[]; replacement: string; place: CommentPlace; direction: Direction }
  | { status: "gone"; uses: Literal[] };

const TEST_DIRECTORY = /(?:^|\/)(?:test|tests|__tests__|spec|specs|androidTest|testFixtures|e2e)\//;
const TEST_FILE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|_test\.\w+|(?:Test|Tests|Spec|IT)\.kts?)$|(?:^|\/)(?:test_[^/]*\.py|conftest\.py)$/;
const COMMENT_DELIMITER = /(?:^|\s)(?:\/\/|\/\*|\*\/)|<!--|-->|"""|'''|(?:^|\n)[ \t]*(?:#[ \t#!=*-]|--[ \t-])/;
const LETTERS = /(?:\p{L}[^\p{L}]*){3}/u;
const GLOB = /[*?[{]/;
const PHRASE = /\S\s+\S/;

export function findAnchors(cwd: string, base: string): AnchorRun {
  const root = git(cwd, "rev-parse", "--show-toplevel").trim();
  const config = adoptedConfig(root);
  const from = mergeBase(root, base, "HEAD");
  const tracked = git(root, "ls-tree", "-r", "-z", "--name-only", from).split("\0").filter(Boolean);
  const paths = tracked.filter((path) => mayHaveLanguage(path) && !isExemptPath(path, config.exempt));
  const blobs = readBlobs(root, paths.map((path) => `${from}:${path}`));
  const files: RepoFile[] = paths.flatMap((path) => {
    const before = blobs.get(`${from}:${path}`);
    if (before === undefined) return [];
    return [{ path, before, after: textAt(root, path) }];
  });
  const covered = new Set(paths);
  const untouched = tracked.filter((path) => !covered.has(path) && !isTestPath(path)).flatMap((path) => textAt(root, path) ?? []);
  const sources = files.filter((file) => !isTestPath(file.path));
  const swept = sources.filter((file): file is SweptFile => file.after !== null && file.after !== file.before);
  const bySuffix = pathsBySuffix(sources.map((file) => file.path));
  const sweptBefore = swept.map((file) => file.before).join("\0");
  const sourcesAfter = [...sources.map((file) => file.after ?? file.before), ...untouched].join("\0");
  const vanishedEverywhere = (text: string) => sweptBefore.includes(text) && !sourcesAfter.includes(text);
  const vanishedFrom = (text: string, holder: string) => swept.filter((file) => file.path !== holder && file.before.includes(text) && !file.after.includes(text));
  const codeMaps = new Map<SweptFile, { before: CodeMap; after: CodeMap }>();
  const mapsOf = (source: SweptFile) => {
    let maps = codeMaps.get(source);
    if (!maps) codeMaps.set(source, (maps = { before: codeMap(source.path, source.before), after: codeMap(source.path, source.after) }));
    return maps;
  };
  const movedIn = (text: string, direction: Direction, visible: Set<string>) =>
    swept.filter((source) => visible.has(source.path) && source.before.includes(text) && source.after.includes(text) && movedOutOfComment(source, mapsOf(source), text, direction));
  const placeOf = (source: SweptFile, text: string, direction: Direction): CommentPlace => {
    const { before, after } = mapsOf(source);
    const was = occurrenceIn(source.before, text, direction === "last" ? "last" : "first", (at) => before.inComment[at] === 1);
    const now = direction === "last" ? source.after.lastIndexOf(text) : source.after.indexOf(text);
    return { source, before, after, codeIndex: codeBefore(before, was), nowAt: now >= 0 ? now : null };
  };

  const holderFiles = files.filter((file) => hasLiterals(file.path));
  const baseLiterals = literalsOf(holderFiles.map((file) => ({ path: file.path, text: file.before })));
  const holders = holderFiles.map((file, index) => {
    const literals = baseLiterals[index] ?? [];
    return { file, literals, named: namedFiles(literals, bySuffix) };
  });
  const unread = baseLiterals.filter((literals) => literals === null).length;
  const notes = unread > 0 ? [`no-comments: python3 isn't installed, so ${plural(unread, "Python file")} ${unread === 1 ? "was" : "were"} not read.`] : [];

  const searchesForCommentText = (holder: RepoFile, literal: Literal, named: NamedFiles) => {
    const vanished = vanishedFrom(literal.text, holder.path);
    const visible = named.visibleTo(literal);
    return vanished.some((source) => visible.has(source.path)) || (named.all.size === 0 && literal.search !== null && vanished.length > 0);
  };
  const searchesTestSource = (holder: RepoFile, literal: Literal) => isTestPath(holder.path) && literal.search !== null && pathLike(literal.text) === null;
  const searchesForProse = (holder: RepoFile, literal: Literal, named: NamedFiles) => {
    const visible = named.visibleTo(literal);
    return searchesTestSource(holder, literal) && vanishedFrom(literal.text, holder.path).some((source) => visible.has(source.path)) && vanishedEverywhere(literal.text);
  };
  const searchesForMovedText = (holder: RepoFile, literal: Literal, named: NamedFiles) =>
    searchesTestSource(holder, literal) && literal.search !== "exists" && PHRASE.test(literal.text) && movedIn(literal.text, directionOf([literal]), named.visibleTo(literal)).length > 0;
  const anchorTexts = new Set<string>();
  const movedTexts = new Map<string, Set<string>>();
  for (const { file, literals, named } of holders) {
    for (const literal of literals) {
      if (anchorTexts.has(literal.text) || !worthChecking(literal.text)) continue;
      if (looksLikeCommentText(literal.text) ? searchesForCommentText(file, literal, named) : searchesForProse(file, literal, named)) anchorTexts.add(literal.text);
      else if (searchesForMovedText(file, literal, named)) movedTexts.set(file.path, (movedTexts.get(file.path) ?? new Set()).add(literal.text));
    }
  }

  const searchers = holders.flatMap((holder) => {
    const texts = new Set([...holder.literals.filter((literal) => anchorTexts.has(literal.text)).map((literal) => literal.text), ...(movedTexts.get(holder.file.path) ?? [])]);
    return texts.size > 0 ? [{ ...holder, texts }] : [];
  });
  const currentLiterals = literalsOf(searchers.map(({ file }) => ({ path: file.path, text: file.after ?? "" })));
  const assessments: { path: string; text: string; assessment: Assessment }[] = [];
  for (const [index, { file, literals, named, texts }] of searchers.entries()) {
    const current = file.after === null ? [] : (currentLiterals[index] ?? []);
    for (const text of texts) {
      const uses = literals.filter((literal) => literal.text === text);
      const direction = directionOf(uses);
      const visible = new Set(uses.flatMap((use) => [...named.visibleTo(use)]));
      const vanished = vanishedFrom(text, file.path);
      const displaced = [...vanished.filter((source) => visible.has(source.path)), ...movedIn(text, direction, visible).filter((source) => source.path !== file.path)];
      const places = (displaced.length > 0 ? displaced : vanished).map((source) => placeOf(source, text, direction));
      if (places.length === 0) continue;
      assessments.push({ path: file.path, text, assessment: assess(text, direction, literals, current, places) });
    }
  }
  if (assessments.length === 0) return { lines: ["no-comments: no file searches for a Comment anchor, text found inside a Comment the Sweep removed.", ...notes], exitCode: 0 };
  const count = (status: Assessment["status"]) => assessments.filter(({ assessment }) => assessment.status === status).length;
  const still = count("still");
  const forHuman = assessments.length - still - count("proven");
  const tally = [
    ...(still > 0 ? [`${still} still to re-anchor`] : []),
    ...(count("proven") > 0 ? [`${count("proven")} re-anchored on the code that followed its Comment`] : []),
    ...(forHuman > 0 ? [`${forHuman} for a human`] : []),
  ];
  return {
    lines: [
      `no-comments: these files search for Comment anchors, text found inside Comments the Sweep removed (${assessments.length}):`,
      ...assessments.flatMap(({ path, text, assessment }) => entryLines(path, text, assessment)),
      `no-comments: ${listOf(tally)}.`,
      ...notes,
    ],
    exitCode: still > 0 ? 1 : 0,
  };
}

function textAt(root: string, path: string): string | null {
  const text = readRepoText(join(root, path));
  return typeof text === "string" ? text : null;
}

export function isTestPath(path: string): boolean {
  return TEST_DIRECTORY.test(path) || TEST_FILE.test(path);
}

function worthChecking(text: string): boolean {
  return text.length >= 4 && /\p{L}/u.test(text);
}

function looksLikeCommentText(text: string): boolean {
  return COMMENT_DELIMITER.test(text) && LETTERS.test(text);
}

function pathLike(text: string): string | null {
  const unrooted = text.replaceAll("\\", "/").replace(/^(?:\.{0,2}\/)+/, "");
  const glob = unrooted.search(GLOB);
  const path = (glob >= 0 ? unrooted.slice(0, glob) : unrooted).replace(/\/+$/, "");
  return path.length >= 3 && /[./]/.test(path) && !/\s/.test(path) ? path : null;
}

function namedFiles(literals: Literal[], bySuffix: Map<string, string[]>): NamedFiles {
  const all = new Set<string>();
  const byTestCase = new Map<number | null, Set<string>>();
  for (const literal of literals) {
    const paths = bySuffix.get(pathLike(literal.text) ?? "") ?? [];
    if (paths.length === 0) continue;
    const named = byTestCase.get(literal.testCaseLine) ?? new Set<string>();
    for (const path of paths) {
      named.add(path);
      all.add(path);
    }
    byTestCase.set(literal.testCaseLine, named);
  }
  const outside = byTestCase.get(null) ?? new Set<string>();
  return { all, visibleTo: (literal) => (literal.testCaseLine === null ? all : new Set([...outside, ...(byTestCase.get(literal.testCaseLine) ?? [])])) };
}

function pathsBySuffix(paths: string[]): Map<string, string[]> {
  const bySuffix = new Map<string, string[]>();
  for (const path of paths) {
    const segments = path.split("/");
    for (let start = 0; start < segments.length; start++) {
      const suffix = segments.slice(start).join("/");
      bySuffix.set(suffix, [...(bySuffix.get(suffix) ?? []), path]);
    }
  }
  return bySuffix;
}

function directionOf(uses: Literal[]): Direction {
  const searches = new Set(uses.map((use) => use.search));
  if (searches.has("every") || (searches.has("first") && searches.has("last"))) return "only";
  return searches.has("last") ? "last" : "first";
}

function movedOutOfComment(source: SweptFile, maps: { before: CodeMap; after: CodeMap }, text: string, direction: Direction): boolean {
  if (direction === "only") return occurrences(source.before, text).length !== occurrences(source.after, text).length;
  const was = direction === "last" ? source.before.lastIndexOf(text) : source.before.indexOf(text);
  const now = direction === "last" ? source.after.lastIndexOf(text) : source.after.indexOf(text);
  return maps.before.inComment[was] === 1 && codeBefore(maps.before, was) !== codeBefore(maps.after, now);
}

function assess(text: string, direction: Direction, before: Literal[], current: Literal[], places: CommentPlace[]): Assessment {
  const uses = current.filter((literal) => literal.text === text);
  const [first] = places;
  if (uses.length > 0 && first) return { status: "still", uses, place: first, direction };
  const added = [...new Set(current.map((literal) => literal.text))].filter((candidate) => countOf(current, candidate) > countOf(before, candidate));
  let unproven: Assessment | undefined;
  for (const replacement of added) {
    const replacementUses = current.filter((literal) => literal.text === replacement);
    const needed = directionOf(replacementUses);
    for (const place of places) {
      const all = occurrences(place.source.after, replacement);
      const landings = all.filter((at) => landsWhereTheCommentWas(place, at, needed));
      const [landing] = landings;
      if (landing === undefined) continue;
      const otherAt = (needed === "last" ? all.at(-1) : needed === "first" ? all[0] : all.find((at) => !landings.includes(at))) ?? landing;
      const found = { uses: replacementUses, replacement, place, direction: needed };
      if (!landings.includes(otherAt)) unproven ??= { status: "elsewhere", ...found, otherAt };
      else if (!codeUnchanged(place, needed)) unproven ??= { status: "changed", ...found };
      else return { status: "proven", ...found };
    }
  }
  return unproven ?? { status: "gone", uses: [] };
}

function landsWhereTheCommentWas(place: CommentPlace, at: number, direction: Direction): boolean {
  const codeIndex = codeBefore(place.after, at);
  if (direction === "last") return place.after.code.length - codeIndex === place.before.code.length - place.codeIndex;
  return codeIndex === place.codeIndex;
}

function codeUnchanged(place: CommentPlace, direction: Direction): boolean {
  const { before, after, codeIndex } = place;
  const above = before.code.slice(0, codeIndex) === after.code.slice(0, codeIndex);
  const below = before.code.slice(codeIndex) === after.code.slice(after.code.length - (before.code.length - codeIndex));
  return direction === "first" ? above : direction === "last" ? below : above && below;
}

function countOf(literals: Literal[], text: string): number {
  return literals.filter((literal) => literal.text === text).length;
}

function entryLines(path: string, text: string, assessment: Assessment): string[] {
  const where = assessment.uses.length > 0 ? `${path}:${linesOf(assessment.uses)}` : path;
  switch (assessment.status) {
    case "still": {
      const { place, direction } = assessment;
      if (place.nowAt === null) return [`  ${where} ${JSON.stringify(text)}`, `    still there. It was only in a Comment above ${followingCode(place)}`];
      const moved =
        direction === "only"
          ? `still there, but one of the places it occurs was a Comment above ${followingCode(place)}`
          : `still there, but it now ${direction} occurs at ${place.source.path}:${lineAt(place.source.after, place.nowAt)}. It was ${direction} in a Comment above ${followingCode(place)}`;
      return [`  ${where} ${JSON.stringify(text)}`, `    ${moved}`];
    }
    case "proven":
      return [
        `  ${where} ${JSON.stringify(text)} -> ${JSON.stringify(assessment.replacement)}`,
        `    re-anchored on the code that followed the Comment: it ${occursWord(assessment.direction)} at ${placeLine(assessment.place)}, where the Comment was, so the test reads the same code.`,
      ];
    case "elsewhere": {
      const { place, direction, otherAt } = assessment;
      const other = `${place.source.path}:${lineAt(place.source.after, otherAt)}`;
      return [
        `  ${where} ${JSON.stringify(text)} -> ${JSON.stringify(assessment.replacement)}`,
        `    it occurs at ${placeLine(place)}, where the Comment was, but ${direction === "only" ? "also" : direction} at ${other}. Show by hand that the test searches past that, or re-anchor on text that ${occursWord(direction)} where the Comment was.`,
      ];
    }
    case "changed": {
      const { place, direction } = assessment;
      const side = direction === "first" ? "above" : direction === "last" ? "below" : "around";
      return [
        `  ${where} ${JSON.stringify(text)} -> ${JSON.stringify(assessment.replacement)}`,
        `    it ${occursWord(direction)} at ${placeLine(place)}, where the Comment was, but the code ${side} it changed after the Sweep. Show by hand that the test reads the same code.`,
      ];
    }
    case "gone":
      return [
        `  ${where} ${JSON.stringify(text)}`,
        "    gone from the test, and no text in it now occurs where the Comment was. Show by hand that the test reads the same code, or say in the pull request why the assertion was dropped.",
      ];
  }
}

function occursWord(direction: Direction): string {
  return direction === "only" ? "occurs only" : `${direction} occurs`;
}

function linesOf(literals: Literal[]): string {
  return [...new Set(literals.map((literal) => literal.line))].join(",");
}

function followingCode(place: CommentPlace): string {
  const after = place.source.after;
  const lines = lineIndex(after);
  const line = lines.lineOf(codeAt(place));
  return `${place.source.path}:${line + 1}: ${after.slice(lines.starts[line], lines.lineEndOf(line)).trim()}`;
}

function placeLine(place: CommentPlace): string {
  return `${place.source.path}:${lineAt(place.source.after, codeAt(place))}`;
}

function codeAt(place: CommentPlace): number {
  return place.after.positions[place.codeIndex] ?? place.source.after.length;
}

function lineAt(text: string, offset: number): number {
  return lineIndex(text).lineOf(offset) + 1;
}

function occurrences(text: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) found.push(at);
  return found;
}

function occurrenceIn(text: string, needle: string, from: "first" | "last", wanted: (at: number) => boolean): number {
  const all = occurrences(text, needle);
  const ordered = from === "last" ? all.reverse() : all;
  return ordered.find(wanted) ?? ordered[0] ?? -1;
}

function codeMap(path: string, text: string): CodeMap {
  const comments = languageFor(path, text)?.extract(path, text) ?? [];
  const inComment = new Uint8Array(text.length);
  for (const comment of comments) inComment.fill(1, comment.pos, comment.end);
  const positions: number[] = [];
  let code = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (inComment[i] || /\s/.test(ch)) continue;
    positions.push(i);
    code += ch;
  }
  return { code, positions, inComment };
}

function codeBefore(map: CodeMap, offset: number): number {
  let lo = 0;
  let hi = map.positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((map.positions[mid] ?? 0) < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
