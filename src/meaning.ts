import ts from "typescript";
import type { Language } from "./comments.ts";
import { isEmptyJsxContainer, JSX_KINDS, jsxLayout } from "./jsx.ts";
import { json } from "./languages/json.ts";
import { python } from "./languages/python.ts";
import { shell, shellDialectOf, type ShellDialect } from "./languages/shell.ts";
import { parseScript, scriptKindOf, typescript } from "./languages/typescript.ts";
import { yaml } from "./languages/yaml.ts";

export type Verifier = "python3" | ShellDialect;

interface MeaningCheck {
  verifier?(path: string, text: string): Verifier;
  change(path: string, before: string, after: string): string | null;
}

export const ORIGINAL_UNPARSABLE = "the original doesn't parse";
const NO_LONGER_PARSES = "the result no longer parses";
const PYTHON_TREE_CHECK = String.raw`
import ast, sys

def parse(source, typed):
    try:
        return ast.parse(source, type_comments=typed)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None

def is_string_statement(node):
    return isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, (str, bytes))

def same(a, b):
    pairs = [(a, b)]
    while pairs:
        x, y = pairs.pop()
        if type(x) is not type(y):
            return False
        if isinstance(x, ast.AST):
            pairs.extend((getattr(x, f, None), getattr(y, f, None)) for f in x._fields if f != "type_ignores")
        elif isinstance(x, list):
            x = [item for item in x if not is_string_statement(item)]
            y = [item for item in y if not is_string_statement(item)]
            if len(x) != len(y):
                return False
            pairs.extend(zip(x, y))
        elif x != y:
            return False
    return True

data = sys.stdin.buffer.read()
header = data.index(b"\n")
size = int(data[:header])
before, after = data[header + 1 : header + 1 + size], data[header + 1 + size :]
was = parse(before, True)
typed = was is not None
was = was if typed else parse(before, False)
now = None if was is None else parse(after, typed)
print("unparsable" if was is None else "no-longer-parses" if now is None else "same" if same(was, now) else "changed")
`;

const CHECKS = new Map<Language, MeaningCheck>([
  [typescript, { change: scriptChange }],
  [json, { change: jsonChange }],
  [yaml, { change: (_path, before, after) => yamlChange(before, after) }],
  [python, { verifier: () => "python3", change: (_path, before, after) => pythonTreeChange(before, after) }],
  [shell, { verifier: shellDialectOf, change: shellChange }],
]);
const binaries = new Map<Verifier, string | null>();

export function missingVerifier(language: Language, path: string, text: string): Verifier | null {
  const verifier = CHECKS.get(language)?.verifier?.(path, text);
  return verifier !== undefined && binaryOf(verifier) === null ? verifier : null;
}

export function meaningChange(language: Language, path: string, before: string, after: string): string | null {
  return CHECKS.get(language)?.change(path, before, after) ?? null;
}

export function binaryOf(verifier: Verifier): string | null {
  if (!binaries.has(verifier)) binaries.set(verifier, Bun.which(verifier));
  return binaries.get(verifier) ?? null;
}

function scriptChange(path: string, before: string, after: string): string | null {
  const kind = scriptKindOf(path) ?? ts.ScriptKind.TS;
  const was = parseScript(path, before, kind);
  if (parseErrorCount(was) > 0) return ORIGINAL_UNPARSABLE;
  const now = parseScript(path, after, kind);
  if (parseErrorCount(now) > 0) return NO_LONGER_PARSES;
  if (!sameStrings(scriptTokens(was), scriptTokens(now))) return "the script's tokens changed";
  if (JSX_KINDS.has(kind) && !sameStrings(jsxLayout(was).signatures, jsxLayout(now).signatures)) return "the JSX children changed";
  return null;
}

function scriptTokens(source: ts.SourceFile): string[] {
  const { text } = source;
  const tokens: string[] = [];
  const visit = (node: ts.Node) => {
    if ((node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) || ts.isJsxText(node) || isEmptyJsxContainer(node)) return;
    const children = node.getChildren(source);
    if (children.length > 0) {
      for (const child of children) visit(child);
      return;
    }
    if (node.kind === ts.SyntaxKind.SyntaxList) return;
    const start = node.getStart(source);
    const lineBreak = tokens.length > 0 && node.kind !== ts.SyntaxKind.EndOfFileToken && /[\n\r\u2028\u2029]/.test(text.slice(node.pos, start));
    tokens.push(`${lineBreak ? "+" : "-"}${node.kind} ${text.slice(start, node.end)}`);
  };
  visit(source);
  return tokens;
}

function jsonChange(path: string, before: string, after: string): string | null {
  if (parseErrorCount(ts.parseJsonText(path, before)) > 0) return ORIGINAL_UNPARSABLE;
  return parseErrorCount(ts.parseJsonText(path, after)) > 0 ? NO_LONGER_PARSES : null;
}

function parseErrorCount(source: ts.SourceFile): number {
  return (source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length ?? 0;
}

function sameStrings(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function yamlChange(before: string, after: string): string | null {
  const was = parsedYaml(before);
  if (was === undefined) return ORIGINAL_UNPARSABLE;
  return parsedYaml(after) === was ? null : "the parsed YAML changed";
}

function parsedYaml(text: string): string | undefined {
  try {
    return JSON.stringify(Bun.YAML.parse(text));
  } catch {
    return undefined;
  }
}

function pythonTreeChange(before: string, after: string): string | null {
  const binary = binaryOf("python3");
  if (binary === null) return null;
  const was = Buffer.from(before);
  const input = Buffer.concat([Buffer.from(`${was.length}\n`), was, Buffer.from(after)]);
  const result = Bun.spawnSync([binary, "-I", "-c", PYTHON_TREE_CHECK], { stdin: input });
  const verdict = result.exitCode === 0 ? result.stdout.toString().trim() : "";
  if (verdict === "same") return null;
  if (verdict === "unparsable") return ORIGINAL_UNPARSABLE;
  if (verdict === "no-longer-parses") return NO_LONGER_PARSES;
  return verdict === "changed" ? "the Python syntax tree changed" : "python3 could not compare the result with the original";
}

function shellChange(path: string, before: string, after: string): string | null {
  const dialect = shellDialectOf(path, before);
  if (!shellParses(dialect, before)) return ORIGINAL_UNPARSABLE;
  return shellParses(dialect, after) ? null : NO_LONGER_PARSES;
}

function shellParses(dialect: ShellDialect, text: string): boolean {
  const binary = binaryOf(dialect);
  if (binary === null) return true;
  return Bun.spawnSync([binary, ...(dialect === "zsh" ? ["-f", "-n"] : ["-n"])], { stdin: Buffer.from(text), env: {} }).exitCode === 0;
}
