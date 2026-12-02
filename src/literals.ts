import ts from "typescript";
import { kotlin, scanKotlin, type KotlinString } from "./languages/kotlin.ts";
import { python } from "./languages/python.ts";
import { parseScript, scriptKindOf } from "./languages/typescript.ts";
import { binaryOf } from "./meaning.ts";
import { lineIndex, type LineIndex } from "./text.ts";

export type Search = "first" | "last" | "every" | "exists";

export interface Literal {
  text: string;
  line: number;
  search: Search | null;
  testCaseLine: number | null;
}

export interface LiteralSource {
  path: string;
  text: string;
}

const PYTHON_LITERALS = String.raw`
import ast, json, sys

def literals(text):
    try:
        tree = ast.parse(text)
        return read(tree)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return {"helpers": {}, "literals": []}


def callee_of(call):
    func = call.func
    return func.attr if isinstance(func, ast.Attribute) else func.id if isinstance(func, ast.Name) else None


def read(tree):
    parents = {}
    for node in ast.walk(tree):
        for child in ast.iter_child_nodes(node):
            parents[child] = node
    def test_case(node):
        parent = parents.get(node)
        while parent is not None:
            if isinstance(parent, (ast.FunctionDef, ast.AsyncFunctionDef)) and parent.name.startswith("test"):
                return parent.lineno
            parent = parents.get(parent)
        return None

    def searched_by(child):
        whole = True
        parent = parents.get(child)
        while isinstance(parent, (ast.BinOp, ast.JoinedStr)):
            whole = False
            child, parent = parent, parents.get(parent)
        callee = None
        if isinstance(parent, ast.Call) and any(arg is child for arg in parent.args):
            callee = callee_of(parent)
        elif isinstance(parent, ast.Compare) and parent.left is child and parent.ops and isinstance(parent.ops[0], ast.In):
            callee = "in"
        outer = parents.get(parent)
        negated = (isinstance(outer, ast.UnaryOp) and isinstance(outer.op, ast.Not)) or (isinstance(outer, ast.Call) and callee_of(outer) == "assertFalse")
        return None if negated or callee is None else [callee, whole]

    def flows_of(function):
        arguments = function.args
        params = {arg.arg for arg in arguments.posonlyargs + arguments.args + arguments.kwonlyargs}
        mentions = lambda node: any(isinstance(name, ast.Name) and name.id in params for name in ast.walk(node))
        callees = []
        for node in ast.walk(function):
            if isinstance(node, ast.Call) and any(mentions(arg) for arg in node.args + [keyword.value for keyword in node.keywords]):
                callees.append(callee_of(node))
            elif isinstance(node, ast.Compare) and node.ops and isinstance(node.ops[0], ast.In) and mentions(node.left):
                callees.append("in")
        return [callee for callee in callees if callee is not None]

    helpers = {node.name: flows_of(node) for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith("test")}
    constants = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            constants[node.value] = node.targets[0].id
    uses = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load) and node.id in constants.values():
            search = searched_by(node)
            if search is not None:
                uses.setdefault(node.id, []).append(search)

    found = []
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
            continue
        search = searched_by(node)
        searches = uses.get(constants[node], []) if node in constants else ([] if search is None else [search])
        found.append((node.lineno, node.col_offset, node.value, searches, test_case(node)))
    return {"helpers": helpers, "literals": [[value, line, callees, case] for line, _, value, callees, case in sorted(found, key=lambda entry: entry[:2])]}

json.dump([literals(text) for text in json.load(sys.stdin)], sys.stdout)
`;

const SEARCHES = new Map<string, Search>([
  ...["in", "includes", "contains", "startsWith", "endsWith", "startswith", "endswith", "matches", "fullmatch", "toContain", "toMatch", "assertIn", "assertRegex"].map(
    (name) => [name, "exists"] as const,
  ),
  ...["indexOf", "search", "match", "substringBefore", "substringAfter", "index", "find", "partition", "between", "RegExp", "Regex", "compile"].map((name) => [name, "first"] as const),
  ...["lastIndexOf", "substringBeforeLast", "substringAfterLast", "rindex", "rfind", "rpartition"].map((name) => [name, "last"] as const),
  ...["split", "rsplit", "replace", "replaceAll", "matchAll", "findall", "finditer", "count"].map((name) => [name, "every"] as const),
]);

const REGEX_CALLS = new Set(["RegExp", "Regex", "compile", "toMatch", "match", "matches", "matchAll", "search", "fullmatch", "findall", "finditer", "assertRegex"]);
const REGEX_RUN_BREAK = /[\^$.?*+[\]{}]/;
const REGEX_SYNTAX = /[\\^$.?*+[\](){}|]/;
const QUANTIFIER = /[?*+{]/;
const CLASS_ESCAPE = /[dDwWsSbBpPkuxcf0-9]/;
const NEGATING_CALLS = new Set(["assertFalse"]);
const MIN_RUN = 4;

const MODULE_CALLS = new Set(["require", "mock", "doMock", "unmock", "requireActual", "importActual", "requireMock"]);
const TEST_CASE_CALLS = new Set(["it", "test", "specify"]);
const KOTLIN_TEST_ANNOTATION = /@(?:Test|ParameterizedTest|RepeatedTest)\b/g;
const KOTLIN_FUNCTION = /\bfun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/g;
const KOTLIN_CONSTANT = /\bval\s+(\w+)(?:\s*:\s*String)?\s*=\s*$/;
const KOTLIN_PARAM = /(?:^|,)\s*(?:@\w+\s+)*(?:(?:vararg|noinline|crossinline)\s+)?(\w+)\s*:/g;

const PASS_THROUGH = new Set([
  ts.SyntaxKind.TemplateSpan,
  ts.SyntaxKind.TemplateExpression,
  ts.SyntaxKind.BinaryExpression,
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.SatisfiesExpression,
]);

const KOTLIN_ESCAPES: Record<string, string> = { t: "\t", b: "\b", n: "\n", r: "\r" };

export function hasLiterals(path: string): boolean {
  return scriptKindOf(path) !== undefined || kotlin.handles(path) || python.handles(path);
}

export function literalsOf(sources: LiteralSource[]): (Literal[] | null)[] {
  const pythonSources = sources.filter((source) => scriptKindOf(source.path) === undefined && python.handles(source.path));
  const fromPython = new Map(pythonSources.map((source, index) => [source, index]));
  const pythonFound = pythonLiterals(pythonSources.map((source) => source.text));
  return sources.map((source) => {
    const kind = scriptKindOf(source.path);
    if (kind !== undefined) return scriptLiterals(source.path, source.text, kind);
    if (kotlin.handles(source.path)) return kotlinLiterals(source.text);
    const index = fromPython.get(source);
    return index === undefined ? [] : (pythonFound?.[index] ?? null);
  });
}

function searchOf(callee: string, helpers: Map<string, Search>): Search | null {
  return SEARCHES.get(callee) ?? helpers.get(callee) ?? null;
}

function searchHelpers(flows: Map<string, string[]>): Map<string, Search> {
  const helpers = new Map<string, Search>();
  for (let round = 0, changed = true; changed && round <= flows.size; round++) {
    changed = false;
    for (const [name, callees] of flows) {
      const search = strictest(callees.map((callee) => searchOf(callee, helpers)));
      if (search === null || helpers.get(name) === search) continue;
      helpers.set(name, search);
      changed = true;
    }
  }
  return helpers;
}

function asFragment(search: Search | null): Search | null {
  return search === null ? null : "exists";
}

function strictest(searches: (Search | null)[]): Search | null {
  const found = new Set(searches.filter((search): search is Search => search !== null));
  if (found.has("every") || (found.has("first") && found.has("last"))) return "every";
  return found.has("last") ? "last" : found.has("first") ? "first" : found.has("exists") ? "exists" : null;
}

function scriptLiterals(path: string, text: string, kind: ts.ScriptKind): Literal[] {
  const source = parseScript(path, text, kind);
  const flows = new Map<string, string[]>();
  const constants = new Map<string, ts.Node>();
  const collect = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name) flows.set(node.name.text, scriptFlows(node));
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = unwrapped(node.initializer);
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) flows.set(node.name.text, scriptFlows(value));
      else if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) constants.set(node.name.text, value);
    }
    ts.forEachChild(node, collect);
  };
  collect(source);
  const helpers = searchHelpers(flows);
  const searchedThrough = new Map<ts.Node, Search[]>();
  const credit = (node: ts.Node) => {
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && !isNegated(node)) {
      const search = searchOf(calleeName(node.expression) ?? "", helpers);
      for (const argument of search ? (node.arguments ?? []) : []) {
        const constant = ts.isIdentifier(argument) ? constants.get(argument.text) : undefined;
        if (constant && search) searchedThrough.set(constant, [...(searchedThrough.get(constant) ?? []), search]);
      }
    }
    ts.forEachChild(node, credit);
  };
  credit(source);
  const found: Literal[] = [];
  const visit = (node: ts.Node) => {
    const line = () => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    if ((ts.isStringLiteral(node) || ts.isTemplateLiteralToken(node)) && !namesModule(node)) {
      const callee = searchCallee(node);
      const search = strictest([searchOf(callee, helpers), ...(searchedThrough.get(node) ?? [])]);
      found.push(...withRuns(node.text, line(), callee, isJoined(node) ? asFragment(search) : search, testCaseLineOf(node, source)));
    } else if (ts.isRegularExpressionLiteral(node)) {
      const pattern = node.text.slice(1, node.text.lastIndexOf("/"));
      const search = isNegatedRegex(node) ? null : (searchOf(searchCallee(node), helpers) ?? "exists");
      const testCaseLine = testCaseLineOf(node, source);
      found.push(...regexRuns(pattern).map((run) => ({ text: run, line: line(), search: REGEX_SYNTAX.test(pattern) ? asFragment(search) : search, testCaseLine })));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function scriptFlows(fn: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression): string[] {
  const params = new Set(fn.parameters.flatMap((param) => (ts.isIdentifier(param.name) ? [param.name.text] : [])));
  const callees: string[] = [];
  const walk = (node: ts.Node) => {
    if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && (node.arguments ?? []).some((argument) => mentions(argument, params))) callees.push(calleeName(node.expression) ?? "");
    ts.forEachChild(node, walk);
  };
  if (fn.body) walk(fn.body);
  return callees;
}

function mentions(node: ts.Node, names: Set<string>): boolean {
  return (ts.isIdentifier(node) && names.has(node.text)) || (ts.forEachChild(node, (child) => mentions(child, names) || undefined) ?? false);
}

function unwrapped(expression: ts.Expression): ts.Expression {
  let inner = expression;
  while (ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

function namesModule(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return true;
  if (ts.isLiteralTypeNode(parent)) return parent.parent !== undefined && ts.isImportTypeNode(parent.parent);
  if (!ts.isCallExpression(parent) || parent.arguments[0] !== node) return false;
  return parent.expression.kind === ts.SyntaxKind.ImportKeyword || MODULE_CALLS.has(calleeName(parent.expression) ?? "");
}

function testCaseLineOf(node: ts.Node, source: ts.SourceFile): number | null {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (!ts.isArrowFunction(child) && !ts.isFunctionExpression(child)) continue;
    if (ts.isCallExpression(parent) && parent.arguments.includes(child) && TEST_CASE_CALLS.has(rootName(parent.expression))) {
      return source.getLineAndCharacterOfPosition(parent.getStart(source)).line + 1;
    }
  }
  return null;
}

function rootName(callee: ts.Expression): string {
  let expression = callee;
  while (ts.isPropertyAccessExpression(expression) || ts.isCallExpression(expression)) expression = expression.expression;
  return ts.isIdentifier(expression) ? expression.text : "";
}

function calleeName(callee: ts.Expression): string | undefined {
  return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
}

function isJoined(node: ts.Node): boolean {
  for (let parent = node.parent; parent && PASS_THROUGH.has(parent.kind); parent = parent.parent) {
    if (ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent) || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken)) return true;
  }
  return false;
}

function searchCallee(node: ts.Node): string {
  let child = node;
  let parent = node.parent;
  while (parent && PASS_THROUGH.has(parent.kind)) {
    child = parent;
    parent = parent.parent;
  }
  if (!parent || !(ts.isCallExpression(parent) || ts.isNewExpression(parent)) || !parent.arguments?.includes(child as ts.Expression)) return "";
  return isNegated(parent) ? "" : (calleeName(parent.expression) ?? "");
}

function isNegated(call: ts.CallExpression | ts.NewExpression): boolean {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee) && ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === "not") return true;
  let outer: ts.Node = call;
  while (outer.parent && ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  if (parent && ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken) return true;
  return parent !== undefined && ts.isCallExpression(parent) && NEGATING_CALLS.has(calleeName(parent.expression) ?? "");
}

function isNegatedRegex(node: ts.Node): boolean {
  const parent = node.parent;
  return parent !== undefined && (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && isNegated(parent);
}

function withRuns(text: string, line: number, callee: string, search: Search | null, testCaseLine: number | null): Literal[] {
  const runs = REGEX_CALLS.has(callee) ? regexRuns(text).filter((run) => run !== text) : [];
  return [{ text, line, search, testCaseLine }, ...runs.map((run) => ({ text: run, line, search: asFragment(search), testCaseLine }))];
}

function regexRuns(pattern: string): string[] {
  const runs: string[] = [];
  let run = "";
  let depth = 0;
  const breakRun = () => {
    if (depth === 0) runs.push(run);
    run = "";
  };
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? "";
    if (ch === "\\") {
      const escaped = pattern[i + 1] ?? "";
      i++;
      if (CLASS_ESCAPE.test(escaped)) breakRun();
      else run += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped === "r" ? "\r" : escaped;
    } else if (ch === "|" && depth === 0) {
      return [];
    } else if (ch === "(" || ch === ")") {
      breakRun();
      depth += ch === "(" ? 1 : -1;
    } else if (ch === "[") {
      breakRun();
      while (i < pattern.length && pattern[i] !== "]") i += pattern[i] === "\\" ? 2 : 1;
    } else if (REGEX_RUN_BREAK.test(ch)) {
      if (QUANTIFIER.test(ch)) run = run.slice(0, -1);
      breakRun();
    } else {
      run += ch;
    }
  }
  breakRun();
  return runs.filter((piece) => piece.length >= MIN_RUN);
}

function kotlinLiterals(text: string): Literal[] {
  const { comments, strings } = scanKotlin(text);
  const opaque = new Uint8Array(text.length);
  for (const comment of comments) opaque.fill(1, comment.pos, comment.end);
  for (const string of strings) {
    opaque.fill(1, string.open, string.open + (string.raw ? 3 : 1));
    for (const part of string.parts) opaque.fill(1, part.start, part.end);
    opaque.fill(1, Math.max(string.open + 1, string.close - (string.raw ? 3 : 1)), string.close);
  }
  const lines = lineIndex(text);
  const testCases = kotlinTestCases(text, opaque);
  const helpers = searchHelpers(kotlinFlows(text, opaque, lines));
  const constantOf = new Map<KotlinString, string>();
  for (const string of strings) {
    const name = KOTLIN_CONSTANT.exec(text.slice(lines.starts[lines.lineOf(string.open)], string.open))?.[1];
    if (name && string.parts.length === 1) constantOf.set(string, name);
  }
  const constantNames = new Set(constantOf.values());
  const searchedThrough = new Map<string, Search[]>();
  const calls: { name: string; negated: boolean }[] = [];
  const found: Literal[] = [];
  const pending: { name: string; literal: Literal }[] = [];
  let next = 0;
  for (let i = 0; i < text.length; i++) {
    while (strings[next]?.open === i) {
      const string = strings[next++] as KotlinString;
      const line = lines.lineOf(string.open) + 1;
      const callee = kotlinCallee(text, opaque, string, calls);
      const testCase = testCases.find((range) => range.start <= string.open && string.open < range.end);
      const testCaseLine = testCase ? lines.lineOf(testCase.start) + 1 : null;
      const texts = kotlinPieces(text, string);
      const search = texts.length > 1 ? asFragment(searchOf(callee, helpers)) : searchOf(callee, helpers);
      const pieces = texts.filter((piece) => piece !== "").flatMap((piece) => withRuns(piece, line, callee, search, testCaseLine));
      found.push(...pieces);
      const constant = constantOf.get(string);
      if (constant) pending.push(...pieces.map((literal) => ({ name: constant, literal })));
    }
    if (opaque[i]) continue;
    if (/[A-Za-z_]/.test(text[i] ?? "") && !/[\w$]/.test(text[i - 1] ?? "")) {
      const word = /^\w+/.exec(text.slice(i, i + 64))?.[0] ?? "";
      if (constantNames.has(word)) {
        const search = searchOf(kotlinCallee(text, opaque, { open: i, close: i + word.length, raw: false, parts: [] }, calls), helpers);
        if (search) searchedThrough.set(word, [...(searchedThrough.get(word) ?? []), search]);
      }
    }
    if (text[i] === "(") calls.push({ name: wordBefore(text, opaque, i), negated: bangBefore(text, opaque, i) });
    else if (text[i] === ")") calls.pop();
  }
  for (const { name, literal } of pending) literal.search = strictest([literal.search, ...(searchedThrough.get(name) ?? [])]);
  return found;
}

function kotlinTestCases(text: string, opaque: Uint8Array): { start: number; end: number }[] {
  const cases: { start: number; end: number }[] = [];
  for (const { index: start } of text.matchAll(KOTLIN_TEST_ANNOTATION)) {
    if (opaque[start]) continue;
    let open = start;
    while (open < text.length && (opaque[open] || text[open] !== "{")) open++;
    cases.push({ start, end: Math.min(closing(text, opaque, open) + 1, text.length) });
  }
  return cases;
}

function kotlinFlows(text: string, opaque: Uint8Array, lines: LineIndex): Map<string, string[]> {
  const flows = new Map<string, string[]>();
  for (const match of text.matchAll(KOTLIN_FUNCTION)) {
    if (opaque[match.index]) continue;
    const open = match.index + match[0].length - 1;
    const close = closing(text, opaque, open);
    let paramText = "";
    for (let i = open + 1; i < close; i++) paramText += opaque[i] ? " " : text[i];
    const params = [...paramText.matchAll(KOTLIN_PARAM)].map((param) => param[1] ?? "");
    const body = params.length > 0 ? kotlinBody(text, opaque, lines, match.index, close) : null;
    if (body) flows.set(match[1] ?? "", kotlinCallees(text, opaque, body, new Set(params)));
  }
  return flows;
}

function kotlinBody(text: string, opaque: Uint8Array, lines: LineIndex, fun: number, close: number): { start: number; end: number } | null {
  const lineEnd = lines.lineEndOf(lines.lineOf(close));
  for (let i = close + 1; i < lineEnd; i++) {
    if (opaque[i]) continue;
    if (text[i] === "{") return { start: i, end: closing(text, opaque, i) };
    if (text[i] === "=") return { start: i, end: expressionEnd(text, lines, fun, i) };
  }
  return null;
}

function expressionEnd(text: string, lines: LineIndex, fun: number, from: number): number {
  const indentOf = (line: number) => /^[ \t]*/.exec(text.slice(lines.starts[line] ?? 0, lines.lineEndOf(line)))?.[0].length ?? 0;
  const funIndent = indentOf(lines.lineOf(fun));
  for (let line = lines.lineOf(from) + 1; line < lines.starts.length; line++) {
    const start = lines.starts[line] ?? text.length;
    if (text.slice(start, lines.lineEndOf(line)).trim() !== "" && indentOf(line) <= funIndent) return start;
  }
  return text.length;
}

function kotlinCallees(text: string, opaque: Uint8Array, body: { start: number; end: number }, params: Set<string>): string[] {
  const mentioned = new RegExp(`\\b(?:${[...params].join("|")})\\b`);
  const callees: string[] = [];
  for (let i = body.start; i < body.end; i++) {
    if (opaque[i]) continue;
    if (text[i] === "(" && mentioned.test(text.slice(i + 1, closing(text, opaque, i)))) callees.push(wordBefore(text, opaque, i));
    else if (/\w/.test(text[i] ?? "") && !/\w/.test(text[i - 1] ?? "")) {
      const word = /^\w+/.exec(text.slice(i, i + 64))?.[0] ?? "";
      if (params.has(word) && wordAfter(text, opaque, i + word.length) === "in") callees.push("in");
    }
  }
  return callees;
}

function closing(text: string, opaque: Uint8Array, open: number): number {
  const opener = text[open];
  const closer = opener === "(" ? ")" : "}";
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (opaque[i]) continue;
    if (text[i] === opener) depth++;
    else if (text[i] === closer && --depth === 0) return i;
  }
  return text.length;
}

function kotlinCallee(text: string, opaque: Uint8Array, string: KotlinString, calls: { name: string; negated: boolean }[]): string {
  if (calls.some((call) => NEGATING_CALLS.has(call.name))) return "";
  const infix = wordBefore(text, opaque, string.open);
  if (SEARCHES.has(infix)) return infix;
  const after = wordAfter(text, opaque, string.close);
  if (after === "in" || after === "!in") return after === "in" ? "in" : "";
  const call = calls.at(-1);
  return call && !call.negated ? call.name : "";
}

function bangBefore(text: string, opaque: Uint8Array, paren: number): boolean {
  let at = paren;
  while (at > 0 && !opaque[at - 1] && /[\w.\s]/.test(text[at - 1] ?? "")) at--;
  return text[at - 1] === "!";
}

function kotlinPieces(text: string, string: KotlinString): string[] {
  const pieces: string[] = [];
  for (const { start, end } of string.parts) {
    let piece = "";
    for (let i = start; i < end; i++) {
      const ch = text[i] ?? "";
      if (!string.raw && ch === "\\") {
        const escaped = text[i + 1] ?? "";
        if (escaped === "u") {
          piece += String.fromCharCode(Number.parseInt(text.slice(i + 2, i + 6), 16));
          i += 5;
        } else {
          piece += KOTLIN_ESCAPES[escaped] ?? escaped;
          i++;
        }
      } else if (ch === "$" && /[A-Za-z_]/.test(text[i + 1] ?? "")) {
        pieces.push(piece);
        piece = "";
        i++;
        while (/\w/.test(text[i + 1] ?? "")) i++;
      } else {
        piece += ch;
      }
    }
    pieces.push(piece);
  }
  return pieces;
}

function wordBefore(text: string, opaque: Uint8Array, at: number): string {
  let end = at;
  while (end > 0 && !opaque[end - 1] && /\s/.test(text[end - 1] ?? "")) end--;
  let start = end;
  while (start > 0 && !opaque[start - 1] && /\w/.test(text[start - 1] ?? "")) start--;
  return text.slice(start, end);
}

function wordAfter(text: string, opaque: Uint8Array, at: number): string {
  let start = at;
  while (start < text.length && !opaque[start] && /\s/.test(text[start] ?? "")) start++;
  let end = text[start] === "!" ? start + 1 : start;
  while (end < text.length && !opaque[end] && /\w/.test(text[end] ?? "")) end++;
  return text.slice(start, end);
}

function pythonLiterals(texts: string[]): Literal[][] | null {
  if (texts.length === 0) return [];
  const binary = binaryOf("python3");
  if (binary === null) return null;
  const result = Bun.spawnSync([binary, "-I", "-c", PYTHON_LITERALS], { stdin: Buffer.from(JSON.stringify(texts)) });
  if (result.exitCode !== 0) return null;
  const files = JSON.parse(result.stdout.toString()) as { helpers: Record<string, string[]>; literals: [string, number, [string, boolean][], number | null][] }[];
  return files.map(({ helpers, literals }) => {
    const local = searchHelpers(new Map(Object.entries(helpers)));
    return literals.flatMap(([text, line, searches, testCaseLine]) => {
      const search = strictest(searches.map(([callee, whole]) => (whole ? searchOf(callee, local) : asFragment(searchOf(callee, local)))));
      const callees = searches.map(([callee]) => callee);
      return withRuns(text, line, callees.find((callee) => REGEX_CALLS.has(callee)) ?? callees[0] ?? "", search, testCaseLine);
    });
  });
}
