import type { RawComment } from "../comments.ts";

const SHEBANG = /^#![ \t]*(\S+)[ \t]*(.*)/;

export function lineEnd(text: string, start: number, limit = text.length): number {
  let i = start;
  while (i < limit && text[i] !== "\n" && text[i] !== "\r") i++;
  return i;
}

export function lineBreakLength(text: string, at: number): number {
  if (text[at] === "\r" && text[at + 1] === "\n") return 2;
  return text[at] === "\n" || text[at] === "\r" ? 1 : 0;
}

export function nextLineStart(text: string, start: number): number {
  const end = lineEnd(text, start);
  return end + lineBreakLength(text, end);
}

export function hashComment(text: string, pos: number, end: number): RawComment {
  return { pos, end, kind: "line", body: text.slice(pos + 1, end) };
}

export function interpreterOf(text: string): string | undefined {
  const shebang = SHEBANG.exec(text);
  if (!shebang) return undefined;
  const command = baseName(shebang[1] ?? "");
  if (command !== "env") return command;
  const program = (shebang[2] ?? "").split(/\s+/).find((arg) => arg !== "" && !arg.startsWith("-") && !arg.includes("="));
  return program === undefined ? undefined : baseName(program);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
