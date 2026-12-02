import ts from "typescript";
import { isBlank } from "./text.ts";

export interface JsxContainer {
  start: number;
  end: number;
  parent: number;
  textOnBothSides: boolean;
}

export interface JsxLayout {
  containers: JsxContainer[];
  signatures: string[];
}

export const JSX_KINDS = new Set([ts.ScriptKind.TSX, ts.ScriptKind.JSX, ts.ScriptKind.JS]);
const EXPRESSION_CHILD = "\u0000";
const BETWEEN_RENDERINGS = "\u0001";

export function jsxLayout(source: ts.SourceFile): JsxLayout {
  const containers: JsxContainer[] = [];
  const signatures: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      const parent = signatures.length;
      signatures.push("");
      const rendered: string[] = [];
      node.children.forEach((child, at) => {
        if (isEmptyJsxContainer(child)) {
          const textOnBothSides = textBeside(node.children, at - 1, -1) && textBeside(node.children, at + 1, 1);
          containers.push({ start: child.getStart(source), end: child.end, parent, textOnBothSides });
        } else if (ts.isJsxText(child)) {
          const text = renderedText(child.text);
          if (text !== null) rendered.push(text);
        } else {
          rendered.push(EXPRESSION_CHILD);
        }
      });
      signatures[parent] = JSON.stringify(rendered);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { containers, signatures };
}

export function isEmptyJsxContainer(node: ts.Node): boolean {
  return ts.isJsxExpression(node) && !node.expression && !node.dotDotDotToken;
}

function textBeside(children: ts.NodeArray<ts.JsxChild>, from: number, step: number): boolean {
  for (let at = from; at >= 0 && at < children.length; at += step) {
    const child = children[at];
    if (!child || isEmptyJsxContainer(child) || (ts.isJsxText(child) && isBlank(child.text))) continue;
    return ts.isJsxText(child);
  }
  return false;
}

function renderedText(raw: string): string | null {
  const byTypeScript = typescriptText(raw);
  const byBabel = babelText(raw);
  return byTypeScript === undefined && byBabel === "" ? null : `${byTypeScript ?? ""}${BETWEEN_RENDERINGS}${byBabel}`;
}

function typescriptText(text: string): string | undefined {
  let rendered: string | undefined;
  let firstNonWhitespace = 0;
  let lastNonWhitespace = -1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (ts.isLineBreak(code)) {
      if (firstNonWhitespace !== -1 && lastNonWhitespace !== -1) rendered = joinLine(rendered, text.slice(firstNonWhitespace, lastNonWhitespace + 1));
      firstNonWhitespace = -1;
    } else if (!ts.isWhiteSpaceSingleLine(code)) {
      lastNonWhitespace = i;
      if (firstNonWhitespace === -1) firstNonWhitespace = i;
    }
  }
  return firstNonWhitespace !== -1 ? joinLine(rendered, text.slice(firstNonWhitespace)) : rendered;
}

function joinLine(rendered: string | undefined, line: string): string {
  return rendered === undefined ? line : `${rendered} ${line}`;
}

function babelText(text: string): string {
  const lines = text.split(/\r\n|\n|\r/);
  let lastNonEmpty = 0;
  lines.forEach((line, i) => {
    if (/[^ \t]/.test(line)) lastNonEmpty = i;
  });
  let rendered = "";
  lines.forEach((line, i) => {
    let trimmed = line.replace(/\t/g, " ");
    if (i > 0) trimmed = trimmed.replace(/^ +/, "");
    if (i < lines.length - 1) trimmed = trimmed.replace(/ +$/, "");
    if (trimmed) rendered += i === lastNonEmpty ? trimmed : `${trimmed} `;
  });
  return rendered;
}
