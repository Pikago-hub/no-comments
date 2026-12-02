import type { Language, RawComment } from "../comments.ts";
import { CSS_DIRECTIVES, cssCommentsBetween } from "./css.ts";
import { jsonCommentsBetween } from "./json.ts";
import { JAVASCRIPT_DIRECTIVES, type ScriptDialect, scriptCommentsBetween } from "./typescript.ts";
import { XML_DIRECTIVES } from "./xml.ts";

const RAW_TEXT_ELEMENTS = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
const JSON_TYPES = new Set(["application/json", "importmap", "application/ld+json", "speculationrules"]);
const SCRIPT_TYPES = new Map<string, ScriptDialect>([
  ["", "js"],
  ["module", "js"],
  ["text/javascript", "js"],
  ["application/javascript", "js"],
  ["text/ecmascript", "js"],
  ["application/ecmascript", "js"],
  ["text/jsx", "js"],
  ["text/babel", "js"],
  ["text/typescript", "ts"],
  ["application/typescript", "ts"],
  ["text/tsx", "tsx"],
]);
const SCRIPT_LANGS = new Map<string, ScriptDialect>([
  ["js", "js"],
  ["jsx", "js"],
  ["ts", "ts"],
  ["tsx", "tsx"],
]);

const HTML_DIRECTIVES: RegExp[] = [/^\s*prettier-ignore(?:-attribute(?:\s+[\w-]+)*)?\s*$/, ...XML_DIRECTIVES, ...JAVASCRIPT_DIRECTIVES, ...CSS_DIRECTIVES];

export const html: Language = {
  handles: (path) => /\.html?$/i.test(path),
  extract: htmlComments,
  directives: HTML_DIRECTIVES,
};

function htmlComments(_path: string, text: string): RawComment[] {
  const lower = text.toLowerCase();
  const comments: RawComment[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("<", i);
    if (open < 0) break;
    if (text.startsWith("<!--", open)) {
      const { bodyEnd, end } = commentBounds(text, open);
      comments.push({ pos: open, end, kind: "markup", body: text.slice(open + 4, bodyEnd) });
      i = end;
    } else if (text[open + 1] === "!" || text[open + 1] === "?") {
      const close = text.indexOf(">", open);
      i = close < 0 ? text.length : close + 1;
    } else if (/[A-Za-z]/.test(text[open + 1] ?? "")) {
      const tagEnd = startTagEnd(text, open);
      const name = /^<([A-Za-z][^\s/>]*)/.exec(text.slice(open, open + 64))?.[1]?.toLowerCase() ?? "";
      i = tagEnd;
      if (RAW_TEXT_ELEMENTS.has(name)) {
        const contentEnd = name === "plaintext" ? text.length : endTagAt(lower, name, tagEnd);
        const tag = text.slice(open, tagEnd);
        if (name === "script") comments.push(...scriptComments(text, tagEnd, contentEnd, tag));
        if (name === "style") comments.push(...cssCommentsBetween(text, tagEnd, contentEnd));
        i = contentEnd;
      }
    } else {
      i = open + 1;
    }
  }
  return comments;
}

function endTagAt(lower: string, name: string, from: number): number {
  for (let close = lower.indexOf(`</${name}`, from); close >= 0; close = lower.indexOf(`</${name}`, close + 1)) {
    if (/^[\t\n\f\r />]?$/.test(lower[close + name.length + 2] ?? "")) return close;
  }
  return lower.length;
}

function commentBounds(text: string, open: number): { bodyEnd: number; end: number } {
  if (text.startsWith("<!-->", open)) return { bodyEnd: open + 4, end: open + 5 };
  if (text.startsWith("<!--->", open)) return { bodyEnd: open + 4, end: open + 6 };
  const closes = [text.indexOf("-->", open + 4), text.indexOf("--!>", open + 4)].filter((at) => at >= 0);
  if (closes.length === 0) return { bodyEnd: text.length, end: text.length };
  const close = Math.min(...closes);
  return { bodyEnd: close, end: close + (text.startsWith("-->", close) ? 3 : 4) };
}

function startTagEnd(text: string, open: number): number {
  let i = open + 1;
  while (i < text.length && text[i] !== ">") {
    const ch = text[i];
    if ((ch === '"' || ch === "'") && /[=\s]/.test(text[i - 1] ?? "")) {
      const close = text.indexOf(ch, i + 1);
      i = close < 0 ? text.length : close + 1;
    } else {
      i++;
    }
  }
  return Math.min(i + 1, text.length);
}

function scriptComments(text: string, start: number, end: number, tag: string): RawComment[] {
  const type = attribute(tag, "type");
  if (JSON_TYPES.has(type)) return jsonCommentsBetween(text, start, end);
  const dialectOfType = SCRIPT_TYPES.get(type);
  const dialect = dialectOfType && (SCRIPT_LANGS.get(attribute(tag, "lang")) ?? dialectOfType);
  return dialect ? scriptCommentsBetween(text, start, end, dialect) : [];
}

function attribute(tag: string, name: string): string {
  const match = new RegExp(String.raw`\s${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`, "i").exec(tag);
  return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim().toLowerCase();
}
