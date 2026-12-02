import { css } from "./languages/css.ts";
import { dockerfile } from "./languages/dockerfile.ts";
import { envExample } from "./languages/env-example.ts";
import { html } from "./languages/html.ts";
import { ignoreFile } from "./languages/ignore-file.ts";
import { json } from "./languages/json.ts";
import { kotlin } from "./languages/kotlin.ts";
import { proguard } from "./languages/proguard.ts";
import { properties } from "./languages/properties.ts";
import { python } from "./languages/python.ts";
import { shell } from "./languages/shell.ts";
import { sql } from "./languages/sql.ts";
import { typescript } from "./languages/typescript.ts";
import { xml } from "./languages/xml.ts";
import { yaml } from "./languages/yaml.ts";
import { interpreterOf } from "./languages/scanning.ts";
import { lineIndex } from "./text.ts";

export type CommentKind = "line" | "block" | "doc" | "markup" | "shebang";

export interface Comment {
  kind: CommentKind;
  line: number;
  endLine: number;
  text: string;
  body: string;
  inert?: boolean;
}

export interface RawComment {
  kind: CommentKind;
  pos: number;
  end: number;
  body: string;
  spaceMatters?: boolean;
  inert?: boolean;
  insideFString?: boolean;
}

export interface Language {
  handles(path: string): boolean;
  interpreters?: RegExp;
  extract(path: string, text: string): RawComment[];
  directives: RegExp[];
  looseDirectives?: RegExp[];
  directiveSeparator?: RegExp;
  positionalDirectives?(text: string): string[];
}

const LANGUAGES: Language[] = [
  typescript,
  kotlin,
  xml,
  proguard,
  properties,
  python,
  sql,
  yaml,
  ignoreFile,
  envExample,
  shell,
  dockerfile,
  css,
  json,
  html,
];

export function languageFor(path: string, content: string): Language | undefined {
  return LANGUAGES.find((l) => l.handles(path)) ?? (hasNoExtension(path) ? languageOfInterpreter(content) : undefined);
}

export function mayHaveLanguage(path: string): boolean {
  return hasNoExtension(path) || LANGUAGES.some((l) => l.handles(path));
}

export function extractComments(language: Language, path: string, content: string): Comment[] {
  return withLines(content, language.extract(path, content));
}

function hasNoExtension(path: string): boolean {
  return !path.slice(path.lastIndexOf("/") + 1).includes(".");
}

function languageOfInterpreter(content: string): Language | undefined {
  const interpreter = interpreterOf(content);
  return interpreter === undefined ? undefined : LANGUAGES.find((l) => l.interpreters?.test(interpreter));
}

function withLines(content: string, raws: RawComment[]): Comment[] {
  const { lineOf } = lineIndex(content);
  return raws.map((r) => ({
    kind: r.kind,
    line: lineOf(r.pos) + 1,
    endLine: lineOf(Math.max(r.pos, r.end - 1)) + 1,
    text: content.slice(r.pos, r.end),
    body: r.body,
    ...(r.inert ? { inert: true } : {}),
  }));
}
