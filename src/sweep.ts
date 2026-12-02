import ts from "typescript";
import { extractComments, languageFor, type Language, type RawComment } from "./comments.ts";
import type { RepoConfig } from "./config.ts";
import { directiveMatcher, directiveName, directiveParts } from "./directives.ts";
import { declaresItselfGenerated, isExemptPath } from "./exempt.ts";
import { JSX_KINDS, jsxLayout, type JsxContainer, type JsxLayout } from "./jsx.ts";
import { css } from "./languages/css.ts";
import { dockerfile } from "./languages/dockerfile.ts";
import { json } from "./languages/json.ts";
import { kotlin } from "./languages/kotlin.ts";
import { python } from "./languages/python.ts";
import { shell } from "./languages/shell.ts";
import { parseScript, scriptKindOf, typescript } from "./languages/typescript.ts";
import { yaml } from "./languages/yaml.ts";
import { meaningChange, missingVerifier, ORIGINAL_UNPARSABLE, type Verifier } from "./meaning.ts";
import { isBlank, lineIndex, plural, type LineIndex } from "./text.ts";

export interface SweepInput {
  pathInRepo: string;
  content: string;
  config: RepoConfig;
}

export interface SweepFlag {
  line: number;
  lineAfter: number;
  reason: string;
}

export type SkipReason = "exempt" | "unsupported" | "generated" | "mixed-line-endings" | `no-${Verifier}` | "unparsable";

export type FileSweep =
  | { status: "skipped"; reason: SkipReason }
  | { status: "swept"; after: string; removed: number; directivesKept: string[]; flags: SweepFlag[] }
  | { status: "failed"; reason: string };

export interface Removal {
  start: number;
  end: number;
}

export interface SweepVerification {
  pathInRepo: string;
  before: string;
  after: string;
  removals: Removal[];
  config: RepoConfig;
}

interface Flagged {
  pos: number;
  reason: string;
}

interface Masking {
  text: string;
  lines: LineIndex;
  removing: Uint8Array;
  inText: Uint8Array;
  separatesTokens: Uint8Array;
  flagged: Flagged[];
}

interface Neighbours {
  spaceBefore: number;
  spaceAfter: number;
  left: string;
  right: string;
  hadSpace: boolean;
}

interface Edit {
  from: number;
  to: number;
  insert: string;
}

interface Gap {
  removals: number;
  keepsSpace: boolean;
  separatesTokens: boolean;
  hasSpace: boolean;
  lineBreak: boolean;
  indent: string | null;
}

interface SiteRules {
  keepsSpace(run: Removal): boolean;
  separatesTokens(run: Removal): boolean;
  continuationSkipsCommentLines: boolean;
}

const BOM = "﻿";
const INLINE_SPACES = new Set([" ", "\t", "\f", "\v"]);
const SPACES = new Set([...INLINE_SPACES, "\n"]);
const BRACKETS = { opens: /(\{|\(|\[|->|=>)$/, closes: /^[}\])]/ };
const BLOCK_EDGES = new Map<Language, { opens: RegExp; closes: RegExp }>([
  [typescript, BRACKETS],
  [kotlin, BRACKETS],
  [css, BRACKETS],
  [json, BRACKETS],
  [python, { opens: /[:{([]$/, closes: /^[}\])]/ }],
  [yaml, { opens: /[:{[]$/, closes: /^[}\]]/ }],
]);
const CONTINUATIONS_SKIP_COMMENT_LINES = new Set<Language>([dockerfile]);
export function sweepFile({ pathInRepo, content, config }: SweepInput): FileSweep {
  if (isExemptPath(pathInRepo, config.exempt)) return { status: "skipped", reason: "exempt" };
  const language = languageFor(pathInRepo, content);
  if (!language) return { status: "skipped", reason: "unsupported" };
  const comments = extractComments(language, pathInRepo, content);
  if (declaresItselfGenerated(comments)) return { status: "skipped", reason: "generated" };
  const partsOf = directiveParts(language, config.directives);
  const commentParts = comments.map((comment) => ({ comment, parts: partsOf(comment) }));
  if (commentParts.every(({ parts }) => parts.every((part) => part.directive))) {
    return { status: "swept", after: content, removed: 0, directivesKept: commentParts.map(({ comment, parts }) => directiveName(comment, parts[0])), flags: [] };
  }
  const bom = content.startsWith(BOM) ? BOM : "";
  const body = content.slice(bom.length);
  const lineBreaks = body.match(/\r\n|\r|\n/g) ?? [];
  const crlf = lineBreaks.length > 0 && lineBreaks.every((lineBreak) => lineBreak === "\r\n");
  if (!crlf && lineBreaks.some((lineBreak) => lineBreak !== "\n")) return { status: "skipped", reason: "mixed-line-endings" };
  const text = crlf ? body.replaceAll("\r\n", "\n") : body;
  const missing = missingVerifier(language, pathInRepo, text);
  if (missing) return { status: "skipped", reason: `no-${missing}` };
  const { after, removals, removed, directivesKept, flags } = plan(language, pathInRepo, text, config);
  if (removals.length === 0) return { status: "swept", after: content, removed, directivesKept, flags };
  const failure = verifySweep({ pathInRepo, before: text, after, removals, config });
  if (failure === ORIGINAL_UNPARSABLE) return { status: "skipped", reason: "unparsable" };
  if (failure) return { status: "failed", reason: failure };
  return { status: "swept", after: bom + (crlf ? after.replaceAll("\n", "\r\n") : after), removed, directivesKept, flags };
}

export function verifySweep({ pathInRepo, before, after, removals, config }: SweepVerification): string | null {
  const language = languageFor(pathInRepo, before);
  if (!language) return "no supported language";
  const comments = language.extract(pathInRepo, before);
  const spacedAt = new Set(comments.filter(keepsSpacing).map((raw) => raw.pos));
  const separatingAt = new Set(comments.filter((raw) => raw.spaceMatters).map((raw) => raw.pos));
  const changed = changedBesidesRemovals(before, removals, after, {
    keepsSpace: (run) => before[run.start] === "{" || spacedAt.has(run.start),
    separatesTokens: (run) => separatingAt.has(run.start),
    continuationSkipsCommentLines: CONTINUATIONS_SKIP_COMMENT_LINES.has(language),
  });
  if (changed) return changed;
  const meaning = meaningChange(language, pathInRepo, before, after);
  if (meaning) return meaning;
  const positional = language.positionalDirectives;
  const placedBefore = positional?.(before).join(", ") ?? "";
  const placedAfter = positional?.(after).join(", ") ?? "";
  if (placedBefore !== placedAfter) return `Tool directives that depend on where they sit changed, from [${placedBefore}] to [${placedAfter}]`;
  const isDirective = directiveMatcher(language, config.directives);
  const touched = (raw: RawComment) => removals.some(({ start, end }) => start < raw.end && end > raw.pos);
  const untouched = comments.filter((raw) => !isDirective(raw) && !touched(raw)).length;
  const left = language.extract(pathInRepo, after).filter((raw) => !isDirective(raw)).length;
  return left === untouched ? null : `${plural(left, "Comment")} would remain instead of ${untouched}`;
}

function plan(language: Language, path: string, text: string, config: RepoConfig) {
  const masking: Masking = {
    text,
    lines: lineIndex(text),
    removing: new Uint8Array(text.length),
    inText: new Uint8Array(text.length),
    separatesTokens: new Uint8Array(text.length),
    flagged: [],
  };
  const { comments, directivesKept } = maskComments(masking, language, path, config);
  if (language === python) {
    keepSoleDocstrings(masking, comments);
    keepFStringComments(masking, comments);
  }
  if (language === shell) keepContinuedCommandComments(masking, comments);
  const scriptKind = language === typescript ? scriptKindOf(path) : undefined;
  const jsxKind = scriptKind !== undefined && JSX_KINDS.has(scriptKind) ? scriptKind : null;
  const { edits, after } = jsxKind === null ? layOut(language, path, masking) : layOutKeepingJsxChildren(language, path, masking, jsxKind);
  const removals = maskedRuns(masking.removing);
  const removed = comments.filter((raw) => masking.removing.subarray(raw.pos, raw.end).some(Boolean)).length;
  if (removals.length > 0 && isBlank(after)) masking.flagged.push({ pos: 0, reason: "the file holds only Comments, so the Sweep empties it" });
  const flags = masking.flagged
    .sort((a, b) => a.pos - b.pos)
    .map(({ pos, reason }) => ({ line: masking.lines.lineOf(pos) + 1, lineAfter: lineAt(after, positionAfter(edits, pos)), reason }));
  return { after, removals, removed, directivesKept, flags };
}

function maskComments(masking: Masking, language: Language, path: string, config: RepoConfig) {
  const partsOf = directiveParts(language, config.directives);
  const comments: RawComment[] = [];
  const directivesKept: string[] = [];
  for (const raw of language.extract(path, masking.text)) {
    const parts = partsOf(raw);
    if (parts.every((part) => part.directive)) {
      directivesKept.push(directiveName(raw, parts[0]));
      continue;
    }
    const bodyStart = raw.end - raw.body.length;
    const wordsAt = parts.findIndex((part) => !part.directive);
    const words = parts.slice(wordsAt);
    if (wordsAt > 0 && !words.some((part) => part.readByTool) && masking.text.slice(bodyStart, raw.end) === raw.body) {
      directivesKept.push(directiveName(raw, parts[0]));
      for (const part of words) masking.removing.fill(1, bodyStart + part.start, bodyStart + part.end);
    } else if (parts.some((part) => part.readByTool)) {
      const reason = parts[0]?.readByTool ? "a Tool directive followed by other words, left in place" : "a Tool directive after other words, left in place";
      masking.flagged.push({ pos: raw.pos, reason });
      continue;
    } else {
      masking.removing.fill(1, raw.pos, raw.end);
      if (keepsSpacing(raw)) masking.inText.fill(1, raw.pos, raw.end);
      if (raw.spaceMatters) masking.separatesTokens.fill(1, raw.pos, raw.end);
    }
    comments.push(raw);
  }
  return { comments, directivesKept };
}

function keepsSpacing(raw: RawComment): boolean {
  return raw.kind === "markup" || raw.spaceMatters === true;
}

function keepSoleDocstrings(masking: Masking, comments: RawComment[]): void {
  for (const raw of comments) {
    if (raw.kind !== "doc" || !isSoleStatement(masking, raw)) continue;
    masking.removing.fill(0, raw.pos, raw.end);
    masking.flagged.push({ pos: raw.pos, reason: "a docstring that is the only statement in its block, left in place" });
  }
}

function keepFStringComments(masking: Masking, comments: RawComment[]): void {
  for (const raw of comments) {
    if (!raw.insideFString || !masking.removing.subarray(raw.pos, raw.end).includes(1)) continue;
    masking.removing.fill(0, raw.pos, raw.end);
    masking.flagged.push({ pos: raw.pos, reason: "a Comment inside an f-string, left in place" });
  }
}

function keepContinuedCommandComments(masking: Masking, comments: RawComment[]): void {
  const { text, lines, removing } = masking;
  for (const raw of comments) {
    const line = lines.lineOf(raw.pos);
    if (line === 0 || !removing[raw.pos] || !isBlank(text.slice(lines.starts[line], raw.pos))) continue;
    if (!unmaskedCode(masking, lines.starts[line - 1] ?? 0, lines.lineEndOf(line - 1)).endsWith("\\")) continue;
    removing.fill(0, raw.pos, raw.end);
    masking.flagged.push({ pos: raw.pos, reason: "a Comment inside a continued shell command, left in place" });
  }
}

function layOut(language: Language, path: string, masking: Masking) {
  const segments = keepTokenSeparators(masking, keepMultiLineInlineComments(masking, segmentsOf(masking)));
  const edits = removalEdits(language, masking, segments);
  let after = applyEdits(path, masking.text, edits);
  if (masking.text.endsWith("\n") && after.length > 0 && !after.endsWith("\n")) after += "\n";
  return { edits, after };
}

function layOutKeepingJsxChildren(language: Language, path: string, masking: Masking, kind: ts.ScriptKind) {
  const before = jsxLayout(parseScript(path, masking.text, kind));
  let removing = maskJsxContainers(masking, before);
  let laidOut = layOut(language, path, masking);
  while (removing.length > 0) {
    const changed = changedElements(before.signatures, jsxLayout(parseScript(path, laidOut.after, kind)).signatures);
    const kept = removing.filter((container) => changed.has(container.parent));
    if (kept.length === 0) break;
    for (const container of kept) keepJsxContainer(masking, container, "a JSX Comment whose removal would change its element's children, left in place");
    removing = removing.filter((container) => !changed.has(container.parent));
    laidOut = layOut(language, path, masking);
  }
  return laidOut;
}

function maskJsxContainers(masking: Masking, layout: JsxLayout): JsxContainer[] {
  const { text, removing, inText } = masking;
  const masked: JsxContainer[] = [];
  for (const container of layout.containers) {
    let commented = false;
    let onlyComments = true;
    for (let i = container.start + 1; i < container.end - 1; i++) {
      if (removing[i]) commented = true;
      else if (!isSpace(text[i])) onlyComments = false;
    }
    if (!commented || !onlyComments) continue;
    if (container.textOnBothSides) {
      keepJsxContainer(masking, container, "a JSX Comment between two pieces of text, left in place");
    } else {
      removing.fill(1, container.start, container.end);
      inText.fill(1, container.start, container.end);
      masked.push(container);
    }
  }
  return masked;
}

function keepJsxContainer(masking: Masking, container: JsxContainer, reason: string): void {
  masking.removing.fill(0, container.start, container.end);
  masking.inText.fill(0, container.start, container.end);
  masking.flagged.push({ pos: container.start, reason });
}

function changedElements(before: string[], after: string[]): Set<number> {
  if (before.length !== after.length) return new Set(before.keys());
  return new Set(before.flatMap((signature, index) => (signature === after[index] ? [] : [index])));
}

function segmentsOf({ text, removing }: Masking): Removal[] {
  const segments: Removal[] = [];
  for (let i = 0; i < text.length; ) {
    if (!removing[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && removing[i]) i++;
    for (;;) {
      let j = i;
      while (j < text.length && INLINE_SPACES.has(text[j] ?? "") && !removing[j]) j++;
      if (j === i || !removing[j]) break;
      i = j;
      while (i < text.length && removing[i]) i++;
    }
    segments.push({ start, end: i });
  }
  return segments;
}

function keepMultiLineInlineComments(masking: Masking, segments: Removal[]): Removal[] {
  return segments.filter((segment) => {
    const { prefix, suffix } = surroundings(masking, segment);
    if (isBlank(prefix) || isBlank(suffix) || !masking.text.slice(segment.start, segment.end).includes("\n")) return true;
    masking.removing.fill(0, segment.start, segment.end);
    masking.flagged.push({ pos: segment.start, reason: "a multi-line Comment inside a line of code, left in place" });
    return false;
  });
}

function keepTokenSeparators(masking: Masking, segments: Removal[]): Removal[] {
  return segments.filter((segment) => {
    const { prefix, suffix } = surroundings(masking, segment);
    if (isBlank(prefix) || isBlank(suffix) || !masking.separatesTokens.subarray(segment.start, segment.end).includes(1)) return true;
    const { hadSpace, left, spaceAfter } = neighbours(masking, segment, prefix, suffix);
    if (hadSpace || !cssTokensJoin(left, masking.text.slice(segment.end + spaceAfter, segment.end + spaceAfter + 2))) return true;
    masking.removing.fill(0, segment.start, segment.end);
    masking.flagged.push({ pos: segment.start, reason: "a CSS Comment that keeps two tokens apart, left in place" });
    return false;
  });
}

function neighbours({ text, removing }: Masking, segment: Removal, prefix: string, suffix: string): Neighbours {
  const spaceBefore = trailingSpace(prefix);
  const spaceAfter = suffix.length - suffix.replace(/^[ \t\f\v]+/, "").length;
  return {
    spaceBefore,
    spaceAfter,
    left: text[segment.start - spaceBefore - 1] ?? "",
    right: text[segment.end + spaceAfter] ?? "",
    hadSpace: spaceBefore + spaceAfter > 0 || removing.subarray(segment.start, segment.end).includes(0),
  };
}

function surroundings({ text, lines }: Masking, { start, end }: Removal) {
  const firstLine = lines.lineOf(start);
  const lastLine = lines.lineOf(end - 1);
  return { firstLine, lastLine, prefix: text.slice(lines.starts[firstLine], start), suffix: text.slice(end, lines.lineEndOf(lastLine)) };
}

function removalEdits(language: Language, masking: Masking, segments: Removal[]): Edit[] {
  const { text, lines, inText } = masking;
  const { starts, lineEndOf } = lines;
  const lineCount = starts.length;
  const realLines = text.endsWith("\n") ? lineCount - 1 : lineCount;
  const isCommentLine = new Uint8Array(lineCount);
  const edits: Edit[] = [];
  for (const segment of segments) {
    const { firstLine, lastLine, prefix, suffix } = surroundings(masking, segment);
    if (isBlank(prefix) && isBlank(suffix)) {
      isCommentLine.fill(1, firstLine, lastLine + 1);
      continue;
    }
    const { spaceBefore, spaceAfter, left, right, hadSpace } = neighbours(masking, segment, prefix, suffix);
    if (isBlank(suffix)) {
      edits.push({ from: segment.start - spaceBefore, to: lineEndOf(lastLine), insert: "" });
    } else if (isBlank(prefix)) {
      edits.push({ from: segment.start, to: segment.end + spaceAfter, insert: "" });
    } else {
      const insert = inlineSeparator(left, right, hadSpace, inText[segment.start] === 1);
      edits.push({ from: segment.start - spaceBefore, to: segment.end + spaceAfter, insert });
    }
  }
  const edges = BLOCK_EDGES.get(language);
  const codeOfLine = (line: number) => unmaskedCode(masking, starts[line] ?? 0, lineEndOf(line)).trim();
  const isBlankLine = (line: number) => !isCommentLine[line] && isBlank(text.slice(starts[line], lineEndOf(line)));
  const opensBlock = (line: number) => edges?.opens.test(codeOfLine(line)) ?? false;
  const closesBlock = (line: number) => edges?.closes.test(codeOfLine(line)) ?? false;
  const lineSpanEnd = (line: number) => starts[line + 1] ?? text.length;
  for (let line = 0; line < lineCount; ) {
    if (!isCommentLine[line]) {
      line++;
      continue;
    }
    const first = line;
    let last = line;
    let next = line + 1;
    while (next < realLines && (isCommentLine[next] || isBlankLine(next))) {
      if (isCommentLine[next]) last = next;
      next++;
    }
    line = last + 1;
    let internalBlank = false;
    for (let q = first + 1; q < last; q++) if (isBlankLine(q)) internalBlank = true;
    let previousCode = first - 1;
    while (previousCode >= 0 && (isBlankLine(previousCode) || isCommentLine[previousCode])) previousCode--;
    let nextCode = last + 1;
    while (nextCode < realLines && (isBlankLine(nextCode) || isCommentLine[nextCode])) nextCode++;
    const atStart = previousCode < 0 || opensBlock(previousCode);
    const atEnd = nextCode >= realLines || closesBlock(nextCode);
    const before = first - 1;
    const after = last + 1;
    const blankBefore = before >= 0 && isBlankLine(before);
    const blankAfter = after < realLines && isBlankLine(after);
    let from = starts[first] ?? 0;
    let to = lineSpanEnd(last);
    let insert = "";
    if (last === lineCount - 1 && !text.endsWith("\n") && first > 0) {
      from = (starts[first] ?? 0) - 1;
      to = text.length;
    }
    if (blankAfter && (blankBefore || atStart)) to = lineSpanEnd(after);
    else if (blankBefore && atEnd) from = starts[before] ?? from;
    else if (internalBlank && !blankBefore && !blankAfter && !atStart && !atEnd) insert = "\n";
    edits.push({ from, to, insert });
  }
  return edits.sort((a, b) => a.from - b.from);
}

function trailingSpace(prefix: string): number {
  let start = prefix.length;
  while (start > 0 && isSpace(prefix[start - 1])) start--;
  if (start < prefix.length && isEscaped(prefix, start)) start++;
  return prefix.length - start;
}

function inlineSeparator(left: string, right: string, hadSpace: boolean, inText: boolean): string {
  if (inText) return hadSpace ? " " : "";
  if ("([{".includes(left) || ")]},;".includes(right)) return "";
  return hadSpace || isWordChar(left) === isWordChar(right) ? " " : "";
}

function applyEdits(path: string, text: string, edits: Edit[]): string {
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.from < cursor) throw new Error(`${path}: overlapping removals at offset ${edit.from}`);
    out += text.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  return out + text.slice(cursor);
}

function positionAfter(edits: Edit[], pos: number): number {
  let shift = 0;
  for (const edit of edits) if (edit.to <= pos) shift += edit.insert.length - (edit.to - edit.from);
  return pos + shift;
}

function lineAt(text: string, pos: number): number {
  let line = 1;
  for (let i = 0; i < pos; i++) if (text[i] === "\n") line++;
  return line;
}

function changedBesidesRemovals(before: string, removals: Removal[], after: string, rules: SiteRules): string | null {
  const runs = [...removals].sort((a, b) => a.start - b.start);
  let next = 0;
  let i = 0;
  let j = 0;
  let left = "";
  let escaped = false;
  while (i < before.length || j < after.length) {
    if (runs[next]?.start !== i && (escaped || (!isSpace(before[i]) && !isSpace(after[j])))) {
      if (before[i] !== after[j]) return changedNear(before, i, after, j);
      escaped = before[i] === "\\" && !escaped;
      left = before[i] ?? "";
      i++;
      j++;
      continue;
    }
    const gapStart = i;
    const gap: Gap = { removals: 0, keepsSpace: true, separatesTokens: false, hasSpace: false, lineBreak: false, indent: null };
    let indenting = false;
    while (i < before.length) {
      const run = runs[next];
      if (run?.start === i) {
        gap.removals++;
        gap.keepsSpace &&= rules.keepsSpace(run);
        gap.separatesTokens ||= rules.separatesTokens(run);
        gap.lineBreak ||= before.slice(run.start, run.end).includes("\n");
        indenting = false;
        i = run.end;
        next++;
        continue;
      }
      const char = before[i] ?? "";
      if (!isSpace(char)) break;
      gap.hasSpace = true;
      if (char === "\n") {
        gap.lineBreak = true;
        gap.indent = "";
        indenting = true;
      } else if (indenting) {
        gap.indent = (gap.indent ?? "") + char;
      }
      i++;
    }
    const afterGapStart = j;
    while (isSpace(after[j])) j++;
    const afterGap = after.slice(afterGapStart, j);
    const fits = gap.removals === 0 ? afterGap === before.slice(gapStart, i) : gapFits(gap, afterGap, left, before.slice(i, i + 2), rules);
    if (!fits) return changedNear(before, gapStart, after, afterGapStart);
  }
  return null;
}

function gapFits(gap: Gap, afterGap: string, left: string, next: string, rules: SiteRules): boolean {
  const right = next[0] ?? "";
  if (left === "" || right === "") return true;
  const continued = left === "\n" && rules.continuationSkipsCommentLines;
  if (afterGap.includes("\n") !== gap.lineBreak && !continued) return false;
  if (gap.keepsSpace ? (afterGap === "") === gap.hasSpace : isWordChar(left) && isWordChar(right) && afterGap === "") return false;
  if (afterGap === "" && gap.separatesTokens && cssTokensJoin(left, next)) return false;
  return gap.indent === null || afterGap.slice(afterGap.lastIndexOf("\n") + 1) === gap.indent;
}

function cssTokensJoin(left: string, next: string): boolean {
  const right = next[0] ?? "";
  const digit = (ch: string) => /\d/.test(ch);
  const name = (ch: string) => /[\w-]|[^\x00-\x7f]/.test(ch);
  const startsNumber = digit(right) || ((right === "+" || right === ".") && digit(next[1] ?? ""));
  if (name(left)) return name(right) || right === "\\" || right === "(" || startsNumber || (digit(left) && right === "%");
  if (left === "#" || left === "@") return name(right) || right === "\\";
  if (left === "." || left === "+") return digit(right);
  return left === "/" && right === "*";
}

function changedNear(before: string, i: number, after: string, j: number): string {
  const near = (text: string, at: number) => JSON.stringify(text.slice(Math.max(0, at - 30), at + 30));
  return `more than Comments changed, near ${near(before, i)} -> ${near(after, j)}`;
}

function isSoleStatement(masking: Masking, docstring: RawComment): boolean {
  const { text } = masking;
  const lineStart = text.lastIndexOf("\n", docstring.pos - 1) + 1;
  const codeBefore = unmaskedCode(masking, lineStart, docstring.pos).trimEnd();
  if (codeBefore !== "") return codeBefore.endsWith(":");
  const lineEnd = text.indexOf("\n", docstring.end);
  const codeAfter = unmaskedCode(masking, docstring.end, lineEnd < 0 ? text.length : lineEnd).trim();
  if (codeAfter.startsWith(";")) return true;
  if (!previousCodeLine(masking, lineStart)?.endsWith(":")) return false;
  const following = nextCodeLine(masking, lineEnd < 0 ? text.length : lineEnd + 1);
  return !following || indentation(following) < docstring.pos - lineStart;
}

function unmaskedCode({ text, removing }: Masking, from: number, to: number): string {
  let code = "";
  for (let i = from; i < to; i++) if (!removing[i]) code += text[i];
  return code;
}

function previousCodeLine(masking: Masking, beforeLineStart: number): string | null {
  let end = beforeLineStart - 1;
  while (end > 0) {
    const start = masking.text.lastIndexOf("\n", end - 1) + 1;
    const code = unmaskedCode(masking, start, end).trim();
    if (code !== "") return code;
    end = start - 1;
  }
  return null;
}

function nextCodeLine(masking: Masking, from: number): string | null {
  const { text } = masking;
  let start = from;
  while (start < text.length) {
    const lineEnd = text.indexOf("\n", start);
    const end = lineEnd < 0 ? text.length : lineEnd;
    if (unmaskedCode(masking, start, end).trim() !== "") return text.slice(start, end);
    start = end + 1;
  }
  return null;
}

function indentation(line: string): number {
  return line.length - line.trimStart().length;
}

function maskedRuns(mask: Uint8Array): Removal[] {
  const runs: Removal[] = [];
  for (let i = 0; i < mask.length; ) {
    if (!mask[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < mask.length && mask[i]) i++;
    runs.push({ start, end: i });
  }
  return runs;
}

function isEscaped(text: string, at: number): boolean {
  let backslashes = 0;
  while (text[at - 1 - backslashes] === "\\") backslashes++;
  return backslashes % 2 === 1;
}

function isSpace(char: string | undefined): boolean {
  return char !== undefined && SPACES.has(char);
}

function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}_$]/u.test(char);
}
