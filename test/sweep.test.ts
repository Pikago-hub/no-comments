import { describe, expect, test } from "bun:test";
import type { RepoConfig } from "../src/config.ts";
import { sweepFile, verifySweep, type FileSweep } from "../src/sweep.ts";

const CONFIG: RepoConfig = { mode: "diff", directives: [], exempt: [] };

function sweep(pathInRepo: string, lines: string[], config = CONFIG): FileSweep {
  return sweepFile({ pathInRepo, content: lines.join("\n"), config });
}

function swept(pathInRepo: string, lines: string[], config = CONFIG): string {
  const result = sweep(pathInRepo, lines, config);
  if (result.status !== "swept") throw new Error(`expected a sweep, got ${JSON.stringify(result)}`);
  return result.after;
}

function verify(pathInRepo: string, before: string, after: string, ...comments: string[]): string | null {
  const removals = comments.map((comment) => ({ start: before.indexOf(comment), end: before.indexOf(comment) + comment.length }));
  return verifySweep({ pathInRepo, before, after, removals, config: CONFIG });
}

describe("the Sweep", () => {
  test("removes an own-line Comment with its line and a trailing one with its leading whitespace, and keeps Tool directives", () => {
    const result = sweep("src/a.ts", [
      "// explains a",
      "// eslint-disable-next-line no-console",
      "console.log(1); // says hello",
      "export const a = 1;",
      "",
    ]);
    expect(result).toEqual({
      status: "swept",
      after: "// eslint-disable-next-line no-console\nconsole.log(1);\nexport const a = 1;\n",
      removed: 2,
      directivesKept: ["eslint-disable-next-line"],
      flags: [],
    });
  });

  test("names each Tool directive it keeps by its kind", () => {
    const script = ["#!/usr/bin/env node", '/// <reference types="node" />', "// eslint-disable-next-line no-console", "console.log(1); // says hello", "// @ts-expect-error", "export const a: string = 1;", ""];
    expect(sweep("src/cli.ts", script)).toMatchObject({ status: "swept", directivesKept: ["shebang", "reference", "eslint-disable-next-line", "@ts-expect-error"] });
    const python = ["# -*- coding: utf-8 -*-", "import os  # noqa: F401 # for plugins", "x: int = os.sep  # type: ignore[assignment]", ""];
    expect(sweep("tools/run.py", python)).toMatchObject({ status: "swept", directivesKept: ["-*-", "noqa", "type: ignore"] });
    const workflow = ["jobs:", "  test:", "    steps:", "      - uses: actions/checkout@0ad4b8fadaa221de15dcec353f45205ec38ea70b # v4.1.1", "      - uses: actions/setup-node@v4 # tag=v4", ""];
    expect(sweep(".github/workflows/ci.yml", workflow)).toMatchObject({ status: "swept", directivesKept: ["pinned version", "pinned version"] });
  });

  test("leaves a file with no Comment to remove as it is, whatever its line endings", () => {
    const script = "#!/usr/bin/env bash\r\necho one\necho two\r\n";
    expect(sweepFile({ pathInRepo: "run.sh", content: script, config: CONFIG })).toEqual({ status: "swept", after: script, removed: 0, directivesKept: ["shebang"], flags: [] });
    const module = "export const a = 1;\r\nexport const b = 2;\n";
    expect(sweepFile({ pathInRepo: "src/a.ts", content: module, config: CONFIG })).toEqual({ status: "swept", after: module, removed: 0, directivesKept: [], flags: [] });
  });

  test("tidies the blank lines a removal leaves: one blank line between code, none at the start or end of a block", () => {
    expect(swept("src/a.ts", ["const a = 1;", "", "// explains b", "", "const b = 2;", ""])).toBe("const a = 1;\n\nconst b = 2;\n");
    expect(swept("src/a.ts", ["function f() {", "  // explains the body", "", "  return 1;", "}", ""])).toBe("function f() {\n  return 1;\n}\n");
    expect(swept("src/a.ts", ["function f() {", "  return 1;", "", "  // trailing note", "}", ""])).toBe("function f() {\n  return 1;\n}\n");
    expect(swept("src/a.ts", ["const a = 1;", "// one", "", "// two", "const b = 2;", ""])).toBe("const a = 1;\n\nconst b = 2;\n");
    expect(swept("pkg/a.py", ["def f():", '    """Does f."""', "", "    return 1", ""])).toBe("def f():\n    return 1\n");
  });

  test("removes a Comment that starts a line of code, and one inside a line, without joining tokens", () => {
    expect(swept("src/a.ts", ["/* note */ const a = 1;", ""])).toBe("const a = 1;\n");
    expect(swept("src/a.ts", ["call(/* why */ arg);", "const b = a /* x */ + c;", "const d = typeof/* x */e;", ""])).toBe(
      "call(arg);\nconst b = a + c;\nconst d = typeof e;\n",
    );
    expect(swept("src/a.ts", ["const e = a -/* x */- b;", ""])).toBe("const e = a - - b;\n");
    expect(swept("a.kt", ["val e = a -/* x */- b", ""])).toBe("val e = a - - b\n");
    expect(swept("q.sql", ["select 1 -/* x */- 2;", ""])).toBe("select 1 - - 2;\n");
    expect(swept("src/a.ts", ["const f = 1 /* x */\f/* y */ + 2;", ""])).toBe("const f = 1 + 2;\n");
    expect(swept("src/a.js", ["function g(x) {", "  return // why\u2028x;", "}", ""])).toBe("function g(x) {\n  return \u2028x;\n}\n");
  });

  test("keeps CSS spacing exactly as it was around a removed Comment, since a space between selectors is a combinator", () => {
    expect(swept("a.css", [":not(.a)/* x */:hover { color: red; }", ".a /* x */ .b { color: red; }", ""])).toBe(
      ":not(.a):hover { color: red; }\n.a .b { color: red; }\n",
    );
    expect(swept("index.html", ["<style>", "  .a/* x */.b, .c /* x */ .d { color: red; }", "</style>", ""])).toBe(
      "<style>\n  .a.b, .c .d { color: red; }\n</style>\n",
    );
    expect(swept("a.css", [".a/* x */ /* y */.b { color: red; }", ""])).toBe(".a .b { color: red; }\n");
  });

  test("leaves a CSS Comment that keeps two tokens apart in place and flags it", () => {
    const lines = [".a { margin: 0/* x */auto; }", ".b { font: 12px/**/Arial; padding: 1/**/.5em; }", ".c { margin: 0/* x */ auto; }", ""];
    const flag = (line: number) => ({ line, lineAfter: line, reason: "a CSS Comment that keeps two tokens apart, left in place" });
    expect(sweep("a.css", lines)).toEqual({
      status: "swept",
      after: ".a { margin: 0/* x */auto; }\n.b { font: 12px/**/Arial; padding: 1/**/.5em; }\n.c { margin: 0 auto; }\n",
      removed: 1,
      directivesKept: [],
      flags: [flag(1), flag(2), flag(2)],
    });
  });

  test("never removes the space that a backslash escapes", () => {
    expect(swept("run.sh", ["echo a\\  # note", "echo b", ""])).toBe("echo a\\ \necho b\n");
  });

  test("leaves a multi-line comment inside a line of code in place and flags it", () => {
    const result = sweep("src/a.ts", ["function f() {", "  return /* first", "  second */ value;", "}", ""]);
    expect(result).toEqual({
      status: "swept",
      after: "function f() {\n  return /* first\n  second */ value;\n}\n",
      removed: 0,
      directivesKept: [],
      flags: [{ line: 2, lineAfter: 2, reason: "a multi-line Comment inside a line of code, left in place" }],
    });
  });

  test("removes JSX comment containers with their braces, but leaves one between two pieces of text and flags it", () => {
    expect(swept("src/a.tsx", ["export const A = () => (", "  <div>", "    {/* the header */}", "    <h1>Hi</h1>", "    <p>{/* x */}</p>", "  </div>", ");", ""])).toBe(
      "export const A = () => (\n  <div>\n    <h1>Hi</h1>\n    <p></p>\n  </div>\n);\n",
    );
    expect(swept("src/b.jsx", ["export const B = () => <p>Hi {/* x */}<b>there</b></p>;", ""])).toBe("export const B = () => <p>Hi <b>there</b></p>;\n");
    expect(swept("src/c.js", ["export const C = () => <div>{/* x */}<b /></div>;", ""])).toBe("export const C = () => <div><b /></div>;\n");
    const lines = ["export const D = () => (", "  <p>", "    Hello", "    {/* pause */}", "    world{/* a */}{/* b */}!", "  </p>", ");", ""];
    const joined = sweep("src/d.tsx", lines);
    const flag = (line: number) => ({ line, lineAfter: line, reason: "a JSX Comment between two pieces of text, left in place" });
    expect(joined).toEqual({ status: "swept", after: lines.join("\n"), removed: 0, directivesKept: [], flags: [flag(4), flag(5), flag(5)] });
  });

  test("leaves a JSX Comment whose removal would change its element's children in place and flags it, whether the text loses a space or splits differently", () => {
    const flag = (line: number) => ({ line, lineAfter: line, reason: "a JSX Comment whose removal would change its element's children, left in place" });
    const cases: [string[], number][] = [
      [["export const A = () => (", "  <p>", "    Read the {/* TODO link */}", '    <a href="/docs">docs</a>', "  </p>", ");", ""], 3],
      [["export const B = ({ count, label }) => (", "  <span>", "    {count} {/* items */}", "    {label}", "  </span>", ");", ""], 3],
      [["export const C = () => (", "  <p>", "    <b>Hello</b>", "    {/* c */} world", "  </p>", ");", ""], 4],
      [["export const T = () => <Trans>Hi{/* x */} <b>there</b></Trans>;", ""], 1],
    ];
    for (const [lines, line] of cases) {
      expect(sweep("src/a.tsx", lines)).toEqual({ status: "swept", after: lines.join("\n"), removed: 0, directivesKept: [], flags: [flag(line)] });
    }
    expect(swept("src/b.tsx", ["export const D = () => (", "  <p>", "    Read the{/* x */}", "    <b>docs</b>", "  </p>", ");", ""])).toBe(
      "export const D = () => (\n  <p>\n    Read the\n    <b>docs</b>\n  </p>\n);\n",
    );
  });

  test("its verification catches a broken removal: changed code or spacing, a dedent, or a joined line that semicolon insertion or Kotlin depends on", () => {
    const changed = "const a = 1;\n// note\nconst b = 2;\n";
    expect(verify("src/a.ts", changed, "const a = 1;\nconst b = 2;\n", "// note")).toBeNull();
    expect(verify("src/a.ts", changed, "const a = 1;\nconst b = 3;\n", "// note")).toContain("more than Comments changed");
    expect(verify("src/a.ts", 'const a = "x  y"; // note\n', 'const a = "x y";\n', "// note")).toContain("more than Comments changed");
    const nested = "function f() {\n  // note\n  return 1;\n}\n";
    expect(verify("src/a.ts", nested, "function f() {\n  return 1;\n}\n", "// note")).toBeNull();
    expect(verify("src/a.ts", nested, "function f() {\nreturn 1;\n}\n", "// note")).toContain("more than Comments changed");
    const asi = "function f() {\n  return /* first\n  second */ value;\n}\n";
    expect(verify("src/a.ts", asi, "function f() {\n  return value;\n}\n", "/* first\n  second */")).toContain("more than Comments changed");
    const kotlin = "val a = b /* first\n second */ - c\n";
    expect(verify("a.kt", kotlin, "val a = b - c\n", "/* first\n second */")).toContain("more than Comments changed");
    const selector = ".a /* x */ .b {}\n";
    expect(verify("a.css", selector, ".a .b {}\n", "/* x */")).toBeNull();
    expect(verify("a.css", selector, ".a.b {}\n", "/* x */")).toContain("more than Comments changed");
    expect(verify("a.css", ".a { margin: 0/* x */auto; }\n", ".a { margin: 0auto; }\n", "/* x */")).toContain("more than Comments changed");
    const escaped = "echo a\\  # note\n";
    expect(verify("run.sh", escaped, "echo a\\ \n", "# note")).toBeNull();
    expect(verify("run.sh", escaped, "echo a\\\n", "# note")).toContain("more than Comments changed");
    const jsx = "export const A = () => (\n  <p>\n    Read the {/* x */}\n    <a>docs</a>\n  </p>\n);\n";
    expect(verify("src/a.tsx", jsx, "export const A = () => (\n  <p>\n    Read the\n    <a>docs</a>\n  </p>\n);\n", " {/* x */}")).toBe("the JSX children changed");
    const terminator = "function f(x) {\n  return // why\u2028x;\n}\n";
    expect(verify("src/a.js", terminator, "function f(x) {\n  return x;\n}\n", "// why\u2028")).toBe("the script's tokens changed");
    const zsh = "for f in (#i)*.jpg; do echo $f; done\n";
    expect(verify("a.zsh", zsh, "for f in (\n", "#i)*.jpg; do echo $f; done")).toBe("the result no longer parses");
    const cookie = "#!/usr/bin/env python3\n# Export job\n# -*- coding: latin-1 -*-\nprint(1)\n";
    expect(verify("job.py", cookie, "#!/usr/bin/env python3\n# -*- coding: latin-1 -*-\nprint(1)\n", "# Export job")).toBe(
      "Tool directives that depend on where they sit changed, from [] to [coding latin-1]",
    );
    expect(verify("a.py", '"""Helpers."""\n# type: ignore\nx = 1\n', "# type: ignore\nx = 1\n", '"""Helpers."""')).toBe(
      "Tool directives that depend on where they sit changed, from [] to [type: ignore for the whole file]",
    );
    expect(verify("Dockerfile", "# Worker image\n# check=error=true\nFROM alpine\n", "# check=error=true\nFROM alpine\n", "# Worker image")).toBe(
      "Tool directives that depend on where they sit changed, from [] to [check=error=true]",
    );
    expect(verify("a.py", 'f"{print(1)}"\nx = 1\n', "x = 1\n", 'f"{print(1)}"')).toBe("the Python syntax tree changed");
    const sql = "select 1 - /* x */ - 2;\n";
    expect(verify("q.sql", sql, "select 1 - - 2;\n", "/* x */")).toBeNull();
    expect(verify("q.sql", sql, "select 1 -- 2;\n", "/* x */")).toBe("1 Comment would remain instead of 0");
  });

  test("keeps the Tool directive part of a comment that adds a reason, and removes the reason", () => {
    expect(swept("tool.py", ["x = 1  # noqa: E501 # the URL is long", ""])).toBe("x = 1  # noqa: E501\n");
    expect(swept("run.sh", ["#!/bin/bash", "# shellcheck disable=SC2086 # we want word splitting", "echo $FLAGS", ""])).toBe(
      "#!/bin/bash\n# shellcheck disable=SC2086\necho $FLAGS\n",
    );
  });

  test("leaves a Tool directive that runs on into other words in place and flags it when its tool still reads it, and removes one its tool ignores", () => {
    const flag = (line: number) => ({ line, lineAfter: line, reason: "a Tool directive followed by other words, left in place" });
    const python = ["import os", "", 'if os.name == "nt":  # pragma: no cover - windows only', "    pass", "sep = os.sep  # noqa because the linter is wrong", ""];
    expect(sweep("tool.py", python)).toEqual({ status: "swept", after: python.join("\n"), removed: 0, directivesKept: [], flags: [flag(3), flag(5)] });
    expect(swept("src/grid.ts", ["// prettier-ignore because the columns line up", "// global state lives here", "export const grid = [1, 0, 0, 1];", ""])).toBe(
      "export const grid = [1, 0, 0, 1];\n",
    );
  });

  test("leaves a Tool directive that comes after other words in place and flags it, since tools disagree on whether they read it", () => {
    const lines = ['x: int = "a"  # legacy # type: ignore', "y = 2  # the URL is long # noqa", ""];
    const flag = (line: number) => ({ line, lineAfter: line, reason: "a Tool directive after other words, left in place" });
    expect(sweep("tool.py", lines)).toEqual({ status: "swept", after: lines.join("\n"), removed: 0, directivesKept: [], flags: [flag(1), flag(2)] });
  });

  test("removes a directive-shaped Comment its tool never reads where it sits, rather than move it to where the tool would read it", () => {
    expect(swept("job.py", ["#!/usr/bin/env python3", "# Export job", "# -*- coding: latin-1 -*-", 'print(len("é"))', ""])).toBe('#!/usr/bin/env python3\nprint(len("é"))\n');
    expect(swept("Dockerfile", ["# Worker image", "# check=error=true", "FROM alpine as builder", ""])).toBe("FROM alpine as builder\n");
  });

  test("keeps a type: ignore and a vim modeline wherever they sit, and refuses a removal that would make a type: ignore cover the whole file", () => {
    expect(swept("calc.py", ["result: int = compute(", "    # type: ignore", "    1,  # the base", ")", ""])).toBe("result: int = compute(\n    # type: ignore\n    1,\n)\n");
    expect(swept("tail.py", ["x = 1  # one", "# vim: set fileencoding=utf-8 :", ""])).toBe("x = 1\n# vim: set fileencoding=utf-8 :\n");
    expect(sweep("helpers.py", ['"""Helpers."""', "# type: ignore", 'x: int = "a"', ""])).toEqual({
      status: "failed",
      reason: "Tool directives that depend on where they sit changed, from [] to [type: ignore for the whole file]",
    });
  });

  test("leaves a Comment inside a continued shell command in place and flags it, since removing its line would join the command", () => {
    expect(sweep("release.sh", ["docker run \\", "  --rm \\", "  # --privileged \\", "  app", "# done", ""])).toEqual({
      status: "swept",
      after: "docker run \\\n  --rm \\\n  # --privileged \\\n  app\n",
      removed: 1,
      directivesKept: [],
      flags: [{ line: 3, lineAfter: 3, reason: "a Comment inside a continued shell command, left in place" }],
    });
  });

  test("removes a Comment line inside a continued Dockerfile instruction, since Docker drops it before joining the lines", () => {
    expect(swept("Dockerfile", ["FROM node:20", "RUN apt-get update \\", "  # the compiler", "  && apt-get install -y gcc", ""])).toBe(
      "FROM node:20\nRUN apt-get update \\\n  && apt-get install -y gcc\n",
    );
  });

  test("removes Python docstrings, but leaves one that is the only statement in its block and flags it", () => {
    const result = sweep("pkg/a.py", [
      '"""The module."""',
      "",
      "def f():",
      '    """Does f."""',
      "    return 1",
      "",
      "class Empty:",
      '    """Only a docstring."""',
      "    # and a comment",
      "",
      "def g(): \"\"\"Inline.\"\"\"",
      "",
    ]);
    expect(result).toEqual({
      status: "swept",
      after: 'def f():\n    return 1\n\nclass Empty:\n    """Only a docstring."""\n\ndef g(): """Inline."""\n',
      removed: 3,
      directivesKept: [],
      flags: [
        { line: 8, lineAfter: 5, reason: "a docstring that is the only statement in its block, left in place" },
        { line: 11, lineAfter: 7, reason: "a docstring that is the only statement in its block, left in place" },
      ],
    });
    expect(swept("pkg/b.py", ["def h(a,", "      b):", '    """Signature on two lines."""', "    return a", ""])).toBe("def h(a,\n      b):\n    return a\n");
    expect(swept("pkg/c.py", ["DATA = 1", "", "b'''", 'msgid "greeting"', "'''", ""])).toBe("DATA = 1\n");
  });

  test("leaves a Comment inside an f-string's replacement field in place and flags it, since a self-documenting field prints the space before it", () => {
    expect(sweep("pkg/d.py", ['total = f"{1+2 = # the sum', '  }"', "# a note", "print(total)", ""])).toEqual({
      status: "swept",
      after: 'total = f"{1+2 = # the sum\n  }"\nprint(total)\n',
      removed: 1,
      directivesKept: [],
      flags: [{ line: 1, lineAfter: 1, reason: "a Comment inside an f-string, left in place" }],
    });
  });

  test("skips Exempt files, files that declare themselves generated, and files in no supported language", () => {
    expect(sweep("db/migrations/0001_init.sql", ["-- CreateTable", "create table a (id int);", ""], { ...CONFIG, exempt: ["db/migrations/*.sql"] })).toEqual({
      status: "skipped",
      reason: "exempt",
    });
    expect(sweep("src/api.ts", ["// Code generated by openapi. DO NOT EDIT.", "export const a = 1;", ""])).toEqual({ status: "skipped", reason: "generated" });
    expect(sweep("main.go", ["// Package main", "package main", ""])).toEqual({ status: "skipped", reason: "unsupported" });
  });

  test("skips a file that doesn't parse, since its Comments can't be told from code with certainty and its meaning can't be checked", () => {
    expect(sweep("src/broken.ts", ["const a = ;", "// note", ""])).toEqual({ status: "skipped", reason: "unparsable" });
    expect(sweep("config.json", ['{ "a": }', "// note", ""])).toEqual({ status: "skipped", reason: "unparsable" });
    expect(sweep("chart/templates/service.yaml", ["{{- if .Values.enabled }}", "# the service", "kind: Service", "{{- end }}", ""])).toEqual({ status: "skipped", reason: "unparsable" });
    expect(sweep("legacy.py", ['print "hi"  # greet', ""])).toEqual({ status: "skipped", reason: "unparsable" });
    expect(sweep("run.sh", ["if then  # broken", ""])).toEqual({ status: "skipped", reason: "unparsable" });
  });

  test("keeps a byte order mark and CRLF line endings, and skips a file that mixes line endings", () => {
    expect(sweepFile({ pathInRepo: "src/a.ts", content: "// note\r\nconst a = 1; // why\r\n", config: CONFIG })).toEqual({
      status: "swept",
      after: "const a = 1;\r\n",
      removed: 2,
      directivesKept: [],
      flags: [],
    });
    expect(sweepFile({ pathInRepo: "a.css", content: "﻿/* the theme */\n.a { color: red; }\n", config: CONFIG })).toEqual({
      status: "swept",
      after: "﻿.a { color: red; }\n",
      removed: 1,
      directivesKept: [],
      flags: [],
    });
    expect(sweepFile({ pathInRepo: "src/a.ts", content: "// note\r\nconst a = 1;\n", config: CONFIG })).toEqual({ status: "skipped", reason: "mixed-line-endings" });
  });

  test("removes markup comments without inserting space into text", () => {
    expect(swept("res/layout.xml", ["<LinearLayout>", "    <!-- the title -->", "    <TextView/><!-- x --><Button/>", "    <TextView text=\"a\"/>", "</LinearLayout>", ""])).toBe(
      "<LinearLayout>\n    <TextView/><Button/>\n    <TextView text=\"a\"/>\n</LinearLayout>\n",
    );
    expect(swept("index.html", ["<p>Hello<!-- pause -->world</p>", ""])).toBe("<p>Helloworld</p>\n");
  });

  test("removes YAML Comments but leaves a # inside a block scalar, which is content", () => {
    expect(swept("ci.yml", ["# the pipeline", "run: |", "  # not a comment", "  echo hi", "name: build # inline", ""])).toBe(
      "run: |\n  # not a comment\n  echo hi\nname: build\n",
    );
  });

  test("flags a file that only had Comments", () => {
    const result = sweep("src/empty.ts", ["// nothing here yet", ""]);
    expect(result).toEqual({
      status: "swept",
      after: "",
      removed: 1,
      directivesKept: [],
      flags: [{ line: 1, lineAfter: 1, reason: "the file holds only Comments, so the Sweep empties it" }],
    });
  });
});
