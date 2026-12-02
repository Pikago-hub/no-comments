import { describe, expect, test } from "bun:test";
import { check } from "../src/check.ts";
import type { RepoConfig } from "../src/config.ts";

const diffMode: RepoConfig = { mode: "diff", directives: [], exempt: [] };
const addedTexts = (pathInRepo: string, after: string) => check({ pathInRepo, before: "", after, config: diffMode }).map((v) => v.text);

describe("Adding a comment", () => {
  test("adding a line Comment to a TypeScript file is a violation naming its line and text", () => {
    const before = "export const a = 1;\n";
    const after = "export const a = 1;\n// explains b\nexport const b = 2;\n";
    expect(check({ pathInRepo: "src/x.ts", before, after, config: diffMode })).toEqual([
      { line: 2, endLine: 2, kind: "line", text: "// explains b" },
    ]);
  });
  test("adding a second copy of an existing Comment is a violation on the new copy", () => {
    const before = "// shared\nexport const a = 1;\n";
    const after = "// shared\nexport const a = 1;\n// shared\nexport const b = 2;\n";
    expect(check({ pathInRepo: "src/x.ts", before, after, config: diffMode })).toEqual([
      { line: 3, endLine: 3, kind: "line", text: "// shared" },
    ]);
  });

  test("keeping, deleting or moving existing Comments within a file is allowed", () => {
    const before = "// first\nexport const a = 1;\n/* second */\nexport const b = 2;\n";
    const kept = "// first\nexport const a = 10;\n/* second */\nexport const b = 20;\n";
    const deleted = "export const a = 1;\nexport const b = 2;\n";
    const moved = "/* second */\nexport const a = 1;\n// first\nexport const b = 2;\n";
    for (const after of [kept, deleted, moved]) {
      expect(check({ pathInRepo: "src/x.ts", before, after, config: diffMode })).toEqual([]);
    }
  });

  test("rewording an existing Comment is a violation", () => {
    const before = "// old wording\nexport const a = 1;\n";
    const after = "// new wording\nexport const a = 1;\n";
    expect(check({ pathInRepo: "src/x.ts", before, after, config: diffMode })).toEqual([
      { line: 1, endLine: 1, kind: "line", text: "// new wording" },
    ]);
  });
  test("copying an existing Comment into another file is a violation there", () => {
    const after = "// copied from a.ts\nexport const b = 2;\n";
    expect(check({ pathInRepo: "src/b.ts", before: "", after, config: diffMode })).toEqual([
      { line: 1, endLine: 1, kind: "line", text: "// copied from a.ts" },
    ]);
  });
});

describe("Tool directives", () => {
  test("adding JS-family Tool directives is allowed", () => {
    const after = [
      "#!/usr/bin/env bun",
      '/// <reference types="vite/client" />',
      "/* eslint-disable react-hooks/set-state-in-effect */",
      "// eslint-disable-next-line react-hooks/exhaustive-deps -- the setter is stable",
      "// @ts-expect-error the removed value must be rejected",
      "// @ts-nocheck",
      "// prettier-ignore",
      "// biome-ignore lint/suspicious/noExplicitAny: legacy payload",
      "/* istanbul ignore next */",
      "export const a = 1;",
      "",
    ].join("\n");
    expect(check({ pathInRepo: "src/x.ts", before: "", after, config: diffMode })).toEqual([]);
  });
  test("IntelliJ formatter toggles are Tool directives", () => {
    const after = "// @formatter:off\nexport const table = [1,2,3];\n// @formatter:on\n";
    expect(check({ pathInRepo: "src/x.ts", before: "", after, config: diffMode })).toEqual([]);
  });

  test("prose that merely starts with a directive's word is still a Comment", () => {
    const prose = [
      "// global state lives here",
      "// eslint is configured in the root",
      "/* global cache of sessions, see PR #123 */",
      "// language = the user's choice",
      "// prettier-ignore this once we upgrade",
    ];
    const after = prose.join("\nexport const a = 1;\n") + "\n";
    expect(check({ pathInRepo: "src/x.ts", before: "", after, config: diffMode }).map((v) => v.text)).toEqual(prose);
  });
});

describe("Absolute mode", () => {
  test("every Comment in the file is a violation, including ones that already existed", () => {
    const source = "// was already here\nexport const a = 1;\n// eslint-disable-next-line no-console\nconsole.log(a);\n";
    const absoluteMode: RepoConfig = { ...diffMode, mode: "absolute" };
    expect(check({ pathInRepo: "src/x.ts", before: source, after: source, config: absoluteMode })).toEqual([
      { line: 1, endLine: 1, kind: "line", text: "// was already here" },
    ]);
  });
});

describe("Repo-declared Tool directives", () => {
  test("a directive pattern from the repo config is allowed", () => {
    const config: RepoConfig = { ...diffMode, directives: ["^\\s*raw-color-ok:"] };
    const after = 'export const c = "#2A2A2A"; // raw-color-ok: brand colour\n';
    expect(check({ pathInRepo: "src/x.ts", before: "", after, config })).toEqual([]);
  });
});

describe("What counts as a Comment in TypeScript and JavaScript", () => {
  test("comment-like text inside strings, regexes, template literals and JSX text never counts", () => {
    const after = [
      'const url = "http://example.com/*not*/";',
      "const re = /\\/\\/not-a-comment/g;",
      "const tpl = `a // not ${b} c /* not */`;",
      "export const C = () => <a title=\"//no\">Don't // not a comment, it's text</a>;",
      "",
    ].join("\n");
    expect(check({ pathInRepo: "src/x.tsx", before: "", after, config: diffMode })).toEqual([]);
  });

  test("a JSX comment container and a comment inside a template expression both count", () => {
    const after = "const t = `${x /* inside */}`;\nexport const C = () => <div>{/* label */}</div>;\n";
    expect(check({ pathInRepo: "src/x.tsx", before: "", after, config: diffMode }).map((v) => v.text)).toEqual([
      "/* inside */",
      "/* label */",
    ]);
  });

  test("a line Comment ends at any JavaScript line terminator, including U+2028 and U+2029", () => {
    expect(addedTexts("src/x.js", "const a = 1; // one\u2028const b = 2; // two\u2029const c = 3; // three\n")).toEqual(["// one", "// two", "// three"]);
  });

  test("a multi-line doc comment is one violation spanning its lines", () => {
    const after = "/**\n * Explains a.\n */\nexport const a = 1;\n";
    expect(check({ pathInRepo: "src/x.js", before: "", after, config: diffMode })).toEqual([
      { line: 1, endLine: 3, kind: "doc", text: "/**\n * Explains a.\n */" },
    ]);
  });

  test("files in languages the checker does not cover yet have no violations", () => {
    expect(check({ pathInRepo: "cmd/main.go", before: "", after: "// a comment\npackage main\n", config: diffMode })).toEqual([]);
  });

  test("the first sweep's TSX self-test finds exactly its seven Comments and skips the shebang", () => {
    const after = [
      "#!/usr/bin/env bun",
      "// one",
      'const url = "http://x.com/*not*/"; // two',
      "const re = /\\/\\/not-a-comment/g; const r2 = /[/*]/;",
      "const tpl = `a // not ${ b /* three */ } c /* not */`;",
      "/** four */",
      "export function C() {",
      "  return <div title=\"//no\">Don't // not a comment {/* five */} it's</div>;",
      "}",
      "const d = a / b /* six */ / c;",
      "/* seven */",
    ].join("\n");
    expect(check({ pathInRepo: "x.tsx", before: "", after, config: diffMode }).map((v) => v.text)).toEqual([
      "// one",
      "// two",
      "/* three */",
      "/** four */",
      "/* five */",
      "/* six */",
      "/* seven */",
    ]);
  });
});

describe("Exempt files", () => {
  const comment = "// explains\nexport const a = 1;\n";

  test("a new file that declares itself generated in its header is never checked", () => {
    const after = "// @generated by openapi-codegen\nexport const api = 1;\n// a note the generator wrote\n";
    expect(check({ pathInRepo: "src/api.ts", before: "", after, config: diffMode })).toEqual([]);
  });

  test("an edit cannot exempt an existing file by adding a generated declaration to it", () => {
    const after = "// @generated\n// a note\nexport const a = 1;\n";
    expect(check({ pathInRepo: "src/a.ts", before: "export const a = 1;\n", after, config: diffMode }).map((v) => v.text)).toEqual([
      "// @generated",
      "// a note",
    ]);
  });

  test("generated words in code or strings near the top do not exempt a file", () => {
    const after = 'const autoGenerated = "@generated";\n// a note\n';
    expect(check({ pathInRepo: "src/a.ts", before: "", after, config: diffMode }).map((v) => v.text)).toEqual(["// a note"]);
  });

  test("a declaration deep inside a header doc comment exempts the file, as Mock Service Worker writes it", () => {
    const after = "/* eslint-disable */\n/**\n * Mock Service Worker.\n * @see https://github.com/mswjs/msw\n * - Please do NOT modify this file.\n */\nconst a = 1; // note\n";
    expect(check({ pathInRepo: "public/mockServiceWorker.js", before: "", after, config: diffMode })).toEqual([]);
  });

  test("tool banners such as 'This file was generated by' and 'Code generated by ... DO NOT EDIT' exempt the file", () => {
    for (const banner of ["// This file was generated by Wrangler", "// Code generated by protoc-gen-ts. DO NOT EDIT."]) {
      expect(check({ pathInRepo: "src/types.ts", before: "", after: `${banner}\n${comment}`, config: diffMode })).toEqual([]);
    }
  });

  test("a generated word deep inside a file does not exempt it", () => {
    const after = "export const a = 1;\n".repeat(10) + "// @generated\n// a real Comment\n";
    expect(check({ pathInRepo: "src/a.ts", before: "", after, config: diffMode }).map((v) => v.text)).toEqual([
      "// @generated",
      "// a real Comment",
    ]);
  });

  test("well-known generated and vendored files are never checked", () => {
    const paths = [
      "next-env.d.ts",
      "apps/web/expo-env.d.ts",
      "src/routeTree.gen.ts",
      "src/api.generated.ts",
      "src/__generated__/types.ts",
      "node_modules/left-pad/index.js",
      "apps/web/.next/server/app.js",
      "dist/index.js",
      "coverage/lcov-report/sorter.js",
      "vendor/lib/a.js",
      "third_party/x/index.js",
    ];
    for (const pathInRepo of paths) expect(check({ pathInRepo, before: "", after: comment, config: diffMode })).toEqual([]);
  });

  test("source folders that merely share a name with an output folder are still checked", () => {
    const paths = ["src/build/plan.ts", "app/vendor/[id]/page.tsx", "src/features/coverage/CoverageMap.tsx", "docs/src/components/Hero.tsx"];
    for (const pathInRepo of paths) expect(check({ pathInRepo, before: "", after: comment, config: diffMode })).toHaveLength(1);
  });

  test("repo patterns work like gitignore: globs, bare folders, and names without a slash at any depth", () => {
    const config: RepoConfig = { ...diffMode, exempt: ["src/legacy/**", "scripts/codegen", "*.fixture.ts"] };
    for (const pathInRepo of ["src/legacy/old.ts", "scripts/codegen/out.ts", "test/deep/a.fixture.ts"]) {
      expect(check({ pathInRepo, before: "", after: comment, config })).toEqual([]);
    }
    expect(check({ pathInRepo: "src/current.ts", before: "", after: comment, config })).toHaveLength(1);
  });
});

describe("What counts as a Comment in Kotlin and Android files", () => {
  test("line, block, nested block and KDoc Comments in Kotlin are detected", () => {
    const after = "// line\nval a = 1 /* block */\n/* outer /* nested */ still outer */\n/**\n * KDoc\n */\nfun b() = 2\n";
    expect(check({ pathInRepo: "app/src/main/A.kt", before: "", after, config: diffMode })).toEqual([
      { line: 1, endLine: 1, kind: "line", text: "// line" },
      { line: 2, endLine: 2, kind: "block", text: "/* block */" },
      { line: 3, endLine: 3, kind: "block", text: "/* outer /* nested */ still outer */" },
      { line: 4, endLine: 6, kind: "doc", text: "/**\n * KDoc\n */" },
    ]);
  });

  test("the first sweep's Kotlin self-test finds exactly its seven Comments", () => {
    const after = [
      "package a",
      "// one",
      'val s = "http://x // no ${ m["k"] /* two */ } /* no */"',
      'val r = """raw // no',
      '  ${ x /* three */ } "quoted" /* no */"""" // four',
      "val c = '\"'; val d = '\\''; /* five /* nested */ still five */",
      "fun `name with // slashes`() = 1 /** six */",
      'val e = "${"inner // no"}" // seven',
    ].join("\n");
    expect(check({ pathInRepo: "A.kt", before: "", after, config: diffMode }).map((v) => v.text)).toEqual([
      "// one",
      "/* two */",
      "/* three */",
      "// four",
      "/* five /* nested */ still five */",
      "/** six */",
      "// seven",
    ]);
  });

  test("Gradle Kotlin scripts are Kotlin too", () => {
    const after = 'plugins {\n    id("com.android.application") // the app module\n}\n';
    expect(check({ pathInRepo: "app/build.gradle.kts", before: "", after, config: diffMode }).map((v) => v.text)).toEqual(["// the app module"]);
  });

  test("ktlint toggles and repo-declared Tool directives pass in Kotlin", () => {
    const config: RepoConfig = { ...diffMode, directives: ["^\\s*raw-color-ok:"] };
    const after = "/* ktlint-disable max-line-length */\nval brand = Color(0xFF2A2A2A) // raw-color-ok: brand colour\n/* ktlint-enable max-line-length */\n";
    expect(check({ pathInRepo: "app/src/main/Theme.kt", before: "", after, config })).toEqual([]);
  });

  test("Comments in XML are detected, but not text inside CDATA", () => {
    const after = '<resources>\n  <!-- Ticket panel -->\n  <string name="a">A</string>\n  <!--\n    spans lines\n  -->\n  <string name="b"><![CDATA[<!-- not a comment -->]]></string>\n</resources>\n';
    expect(check({ pathInRepo: "app/src/main/res/values/strings.xml", before: "", after, config: diffMode })).toEqual([
      { line: 2, endLine: 2, kind: "markup", text: "<!-- Ticket panel -->" },
      { line: 4, endLine: 6, kind: "markup", text: "<!--\n    spans lines\n  -->" },
    ]);
  });

  test("Comments in ProGuard rules are detected wherever they start, and keep rules are not", () => {
    const after = "# Ktor\n-keep class io.ktor.** { *; } # keep the server\n-keep class a.B { *; }# why\n-dontwarn org.slf4j.**\n";
    expect(check({ pathInRepo: "app/proguard-rules.pro", before: "", after, config: diffMode }).map((v) => v.text)).toEqual([
      "# Ktor",
      "# keep the server",
      "# why",
    ]);
  });

  test("Comments in properties files start a line with # or !, and a # inside a value is not a Comment", () => {
    const after = "# Gradle settings\n  ! legacy marker\norg.gradle.jvmargs=-Xmx2048m\ncolor=#2A2A2A\n";
    expect(check({ pathInRepo: "gradle.properties", before: "", after, config: diffMode }).map((v) => v.text)).toEqual([
      "# Gradle settings",
      "! legacy marker",
    ]);
  });

  test("Kotlin 2.2 multi-dollar strings treat a single ${ as text", () => {
    const before = 'val sh = $$"""cd "${0%/*}""""\nfun a() = 1\n';
    const after = 'val sh = $$"""cd "${0%/*}""""\nfun a() = 2\n// new\nval t = $$"""cost: $${price} and ${"""\n';
    expect(check({ pathInRepo: "Scripts.kt", before, after, config: diffMode }).map((v) => v.text)).toEqual(["// new"]);
  });

  test("a Kotlin script's shebang is a Tool directive and does not swallow the file", () => {
    const after = "#!/usr/bin/env kotlinc -cp lib/* -script\n// a note\nprintln(1)\n";
    expect(check({ pathInRepo: "tools/run.main.kts", before: "", after, config: diffMode }).map((v) => v.text)).toEqual(["// a note"]);
  });

  test("XML processing instructions are not mistaken for Comments", () => {
    const after = '<?xml-stylesheet href="a<!--b"?>\n<root>\n  <!-- real -->\n</root>\n';
    expect(check({ pathInRepo: "res/a.xml", before: "", after, config: diffMode }).map((v) => v.text)).toEqual(["<!-- real -->"]);
  });

  test("ProGuard rules are recognised under each name Android projects give them", () => {
    const after = "-keep class a.B { *; } # why\n";
    for (const pathInRepo of ["app/proguard-rules.pro", "proguard-project.txt", "proguard.cfg"]) {
      expect(check({ pathInRepo, before: "", after, config: diffMode }).map((v) => v.text)).toEqual(["# why"]);
    }
  });

  test("a properties value continued onto the next line is not a Comment", () => {
    const after = "colors=#1A1A1A,\\\n    #2A2A2A\n# a real one\n";
    expect(check({ pathInRepo: "gradle.properties", before: "", after, config: diffMode }).map((v) => v.text)).toEqual(["# a real one"]);
  });

  test("IntelliJ suppression markers are Tool directives, and ktlint toggles carry no prose", () => {
    const xmlAfter = '<resources>\n  <!--suppress HardcodedText -->\n  <string name="a">A</string>\n</resources>\n';
    expect(check({ pathInRepo: "res/values/a.xml", before: "", after: xmlAfter, config: diffMode })).toEqual([]);
    expect(check({ pathInRepo: "app.properties", before: "", after: '# suppress inspection "UnusedProperty"\nk=v\n', config: diffMode })).toEqual([]);
    for (const prose of ["// ktlint-disable because this is old, see PR #123", "// ktlint-disable Legacy code"]) {
      expect(check({ pathInRepo: "A.kt", before: "", after: `${prose}\n`, config: diffMode })).toHaveLength(1);
    }
  });
});

describe("What counts as a Comment in Python", () => {
  test("# Comments are detected, but not a # inside a string", () => {
    const after = `import re\n\nPATTERN = re.compile("a#b")  # matches a#b\nlabel = 'issue #12'\n# own line\n`;
    expect(addedTexts("app/util.py", after)).toEqual(["# matches a#b", "# own line"]);
  });

  test("module, class and function docstrings are Comments", () => {
    const after = String.raw`"""Billing helpers."""
from __future__ import annotations


class Invoice:
    r'''An invoice with a \d+ number.'''

    def total(self) -> "Cents":
        """Sum the lines.

        Returns cents.
        """
        return sum(self.lines)


async def fetch(): "Fetch one."; return 1
class Empty: u"Nothing here."
`;
    expect(addedTexts("billing.py", after)).toEqual([
      `"""Billing helpers."""`,
      String.raw`r'''An invoice with a \d+ number.'''`,
      `"""Sum the lines.\n\n        Returns cents.\n        """`,
      `"Fetch one."`,
      `u"Nothing here."`,
    ]);
  });

  test("a string statement anywhere is a Comment, but not one holding an f-string or t-string, which runs code", () => {
    const after = `def run():\n    setup()\n    """Now the slow part."""\n    work()\n\n\nRATE = 3\n"""Requests per second."""\nb"Bytes."\nf"""Formatted {RATE}."""\nt"Template {RATE}."\n"Joined " f"{print('hi')}"\n`;
    expect(addedTexts("run.py", after)).toEqual([`"""Now the slow part."""`, `"""Requests per second."""`, `b"Bytes."`]);
  });

  test("strings used as values are not Comments", () => {
    const after = `GREETING = """Hello,
world"""
names = ("a"
         "b")
handler = lambda: "not a docstring"
note: "Annotation" = None
label: "Forward"
case: "Pattern"
("a", "tuple")
"joined".join(names)


def greet(name: str = "x") -> "Greeting":
    print("""Banner""")
    if match := PATTERN.search(name):
        return "found"
    return {"key": "value"}
`;
    expect(addedTexts("greet.py", after)).toEqual([]);
  });

  test("f-strings, format specs and nested quotes never hide or fake a Comment", () => {
    const after = String.raw`hexed = f"{value:#x} {data["key"]} {{# literal}} {width!r:>{pad}} \N{BULLET}"  # real
path = rf"C:\temp\{name}"  # also real
banner = f'''
{ "#".join(parts) }
'''
`;
    expect(addedTexts("fmt.py", after)).toEqual(["# real", "# also real"]);
  });

  test("Python pragmas, shebangs and encoding lines are Tool directives, alone or chained", () => {
    const after = `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import os  # noqa: F401
from typing import Any  # type: ignore[attr-defined]  # noqa: E501
from typing import cast  # type: ignore [attr-defined]
value: Any = os.environ  # pyright: ignore[reportGeneralTypeIssues]
# pylint: disable=invalid-name
# mypy: disable-error-code="no-untyped-def"
# fmt: off
X = [1,2,3]  # isort: skip
# fmt: on
if DEBUG:  # pragma: no cover
    pass
if TRACE:  # pragma: NO COVER
    pass
`;
    expect(addedTexts("tool.py", after)).toEqual([]);
  });

  test("every form of encoding declaration Python reads is a Tool directive", () => {
    expect(addedTexts("a.py", "# -*- mode: python; coding: utf-8 -*-\nx = 1\n")).toEqual([]);
    expect(addedTexts("b.py", "# This Python file uses the following encoding: utf-8\nx = 1\n")).toEqual([]);
  });

  test("PEP 484 type comments and Pyre, ty and pyrefly pragmas are Tool directives", () => {
    const after = `items = []  # type: List[Dict[str, int]]
for row in rows:  # type: Row | None
    pass
def scale(x, factor):
    # type: (int, float) -> float
    return x * factor
# pyre-strict
total = scale(1, 2)  # pyre-fixme[6]: Expected int
other = scale(1, 2)  # ty: ignore[invalid-argument-type]
last = scale(1, 2)  # pyrefly: ignore
`;
    expect(addedTexts("typed.py", after)).toEqual([]);
  });

  test("an encoding declaration below the lines Python and Emacs read one on is a Comment, but a vim modeline never is, since vim reads one near either end", () => {
    expect(addedTexts("a.py", "#!/usr/bin/env python3\n# Export job\n# -*- coding: latin-1 -*-\nprint(1)\n")).toEqual(["# Export job", "# -*- coding: latin-1 -*-"]);
    expect(addedTexts("b.py", "import os\n# -*- coding: utf-8 -*-\n")).toEqual(["# -*- coding: utf-8 -*-"]);
    expect(addedTexts("c.py", "x = 1  # -*- coding: utf-8 -*-\n")).toEqual([]);
    expect(addedTexts("d.py", "\n# -*- coding: utf-8 -*-\nx = 1\n")).toEqual([]);
    expect(addedTexts("e.py", "x = 1\n\n# vim: set fileencoding=utf-8 :\n")).toEqual([]);
  });

  test("a type: ignore on a line of its own is a Tool directive wherever it sits, since mypy applies one to any expression that spans its line", () => {
    const after = '# type: ignore\n"""Doc."""\nx = 1  # type: ignore\n# type: ignore\ny: int = compute(\n    # type: ignore\n    1,\n)\n';
    expect(addedTexts("a.py", after)).toEqual(['"""Doc."""']);
  });

  test("Python stub files are checked too", () => {
    expect(addedTexts("stubs/tool.pyi", "def f() -> int: ...  # type: ignore\n# a reminder\n")).toEqual(["# a reminder"]);
  });

  test("a pragma carrying an explanation or free text is a Comment", () => {
    const after = `import os  # noqa: F401  # used by plugins
import re  # noqa because reasons
# mypy: remember-to-fix
# pyright: todo=fix
# coding: whatever
kind = 1  # type: the account type
`;
    expect(addedTexts("tool.py", after)).toEqual([
      "# noqa: F401  # used by plugins",
      "# noqa because reasons",
      "# mypy: remember-to-fix",
      "# pyright: todo=fix",
      "# coding: whatever",
      "# type: the account type",
    ]);
  });
});

describe("What counts as a Comment in SQL", () => {
  test("line, block and nested block Comments are detected", () => {
    const after = "-- users\nCREATE TABLE users (\n  id serial PRIMARY KEY, -- surrogate key\n  /* outer /* inner */ still outer */\n  name text\n);\n";
    expect(addedTexts("db/schema.sql", after)).toEqual(["-- users", "-- surrogate key", "/* outer /* inner */ still outer */"]);
  });

  test("the first sweep's SQL self-test finds its Comments, and its statement breakpoint is a Tool directive", () => {
    const after = String.raw`-- one
SELECT 'it''s -- no', E'a\' -- no', "col--no" /* two /* n */ */ FROM t;--> statement-breakpoint
CREATE FUNCTION f() RETURNS void AS $$ BEGIN -- three
END $$ LANGUAGE plpgsql;`;
    expect(addedTexts("drizzle/0001_init.sql", after)).toEqual(["-- one", "/* two /* n */ */", "-- three"]);
  });

  test("quoted identifiers and doubled quotes are never misread", () => {
    const after = `SELECT "a""--b", 'x''/*y', "z" FROM t; -- one\n`;
    expect(addedTexts("q.sql", after)).toEqual(["-- one"]);
  });

  test("function and DO bodies are read as SQL, and a quote inside one never runs past its end", () => {
    const after = `CREATE FUNCTION g(int) RETURNS text AS $fn$
  SELECT $1::text; -- two
$fn$ LANGUAGE sql;
DO $$ BEGIN RAISE NOTICE 'it''s'; END $$; -- three
CREATE FUNCTION h() RETURNS text AS -- four
$$ SELECT 'don''t'; $$ LANGUAGE sql;
SELECT a$b$c FROM t; -- five
`;
    expect(addedTexts("fn.sql", after)).toEqual(["-- two", "-- three", "-- four", "-- five"]);
  });

  test("only an SQL or PL/pgSQL body is read as SQL, so a body in another language or with no language is a value", () => {
    const after = `CREATE FUNCTION f(n int) RETURNS int AS $$
  n--;
  return n;
$$ LANGUAGE plv8; -- one
CREATE FUNCTION p() RETURNS int LANGUAGE plpython3u AS $$
return 1 -- not SQL
$$; -- two
CREATE FUNCTION q() RETURNS int LANGUAGE "plpgsql" AS $$ BEGIN RETURN 1; -- three
END $$;
CREATE FUNCTION r() RETURNS int AS $$ SELECT 1 -- four
$$ LANGUAGE 'sql';
DO LANGUAGE plv8 $$ x--; $$; -- five
DO $$ BEGIN NULL; -- six
END $$;
CREATE FUNCTION s() RETURNS int AS $$ SELECT 1 -- no language
$$;
`;
    expect(addedTexts("fn.sql", after)).toEqual(["-- one", "-- two", "-- three", "-- four", "-- five", "-- six"]);
  });

  test("a dollar-quoted string outside a function body is a value, not code", () => {
    const after = `SELECT $$50% off -- today only$$;
INSERT INTO links VALUES ($$https://x.io/*a*/$$);
CREATE FUNCTION k() RETURNS text AS $fn$
  SELECT $q$-- not here$q$; -- here
$fn$ LANGUAGE sql;
`;
    expect(addedTexts("values.sql", after)).toEqual(["-- here"]);
  });

  test("migration markers and sqlc query names are Tool directives", () => {
    const after = `-- +goose Up
-- +goose StatementBegin
CREATE TABLE a (id int);
-- +goose StatementEnd
-- +migrate Down
-- migrate:up transaction:false
-- atlas:txmode none
-- name: GetAuthor :one
SELECT * FROM a WHERE id = $1;
--> statement-breakpoint
`;
    expect(addedTexts("db/queries.sql", after)).toEqual([]);
  });

  test("Liquibase markers are Tool directives only in a file whose first line declares it Liquibase formatted", () => {
    const changelog = `
--liquibase formatted sql
--changeset alice:1 runOnChange:true
--preconditions onFail:HALT
-- precondition-sql-check expectedResult:0 SELECT COUNT(*) FROM a
--rollback DROP TABLE a;
-- precondition for the menu's flip-above behaviour
CREATE TABLE a (id int);
`;
    expect(addedTexts("db/changelog.sql", changelog)).toEqual(["-- precondition for the menu's flip-above behaviour"]);
    const seed = `-- precondition for the menu's flip-above behaviour
-- rollback by hand if the seed fails
--changeset alice:1
--liquibase formatted sql
INSERT INTO a VALUES (1);
`;
    expect(addedTexts("db/seed.sql", seed)).toEqual([
      "-- precondition for the menu's flip-above behaviour",
      "-- rollback by hand if the seed fails",
      "--changeset alice:1",
      "--liquibase formatted sql",
    ]);
  });
});

describe("Tool directives belong to their language", () => {
  test("a Tool directive from another language is a Comment", () => {
    expect(addedTexts("src/a.ts", "// +goose Up\n// type: ignore\nexport {};\n")).toEqual(["// +goose Up", "// type: ignore"]);
    expect(addedTexts("app/a.py", "x = 1  # eslint-disable-line\n")).toEqual(["# eslint-disable-line"]);
    expect(addedTexts("db/a.sql", "SELECT 1; -- noqa\n")).toEqual(["-- noqa"]);
  });

  test("Emacs and Vim modelines are Tool directives in every language, but prose naming an editor is a Comment", () => {
    expect(addedTexts("a.sh", "# -*- mode: sh -*-\n# vim: set ft=sh:\n# vim: remember the tests\n")).toEqual(["# vim: remember the tests"]);
    expect(addedTexts("src/a.ts", "// -*- c++ -*-\n// vim: ts=2 sw=2 et\n// -*- not a modeline\nexport {};\n")).toEqual(["// -*- not a modeline"]);
    expect(addedTexts("app.css", "/* vim: set ts=2 sw=2: */\n/* -*- mode: css; indent-tabs-mode: nil -*- */\n")).toEqual([]);
    expect(addedTexts("b.sh", "# vim: ts=2 remember the tests\n")).toEqual(["# vim: ts=2 remember the tests"]);
    expect(addedTexts("src/b.ts", "/* vim: ts=2 sw=2 et\n * retries are capped at three\n */\nexport {};\n")).toEqual(["/* vim: ts=2 sw=2 et\n * retries are capped at three\n */"]);
  });
});

describe("What counts as a Comment in YAML", () => {
  test("the first sweep's YAML self-test reads the way YAML parsers read it", () => {
    const after = `# one\nname: Don't # two\nrun: echo "x # no" # three\nurl: http://a/#frag\n`;
    expect(addedTexts(".github/workflows/ci.yml", after)).toEqual(["# one", "# two", `# no" # three`]);
    expect(addedTexts(".github/workflows/ci.yml", `run: "x # no" # three\n`)).toEqual(["# three"]);
  });

  test("a # inside a quoted value, a plain value or a block scalar is not a Comment", () => {
    const after = String.raw`title: 'it''s # not'
quote: "a \" # not"
multi: "spans
  # lines"
color: a#b
body: |
  ## A Markdown heading
  echo hi # content
folded: >-
  # content
list:
  - name: |
      # content
    other: y # real
flow: {a: "x # no", b: [1, '#', 2]} # real too
`;
    expect(addedTexts("config.yaml", after)).toEqual(["# real", "# real too"]);
  });

  test("a Comment after a block scalar indicator counts, and the block ends where its indentation does", () => {
    const after = "script: | # one\n  # content\n    # deeper content\n # two\nnext: 1 # three\n";
    expect(addedTexts("a.yml", after)).toEqual(["# one", "# two", "# three"]);
  });

  test("an explicit indentation indicator fixes where a block's content starts", () => {
    const after = "key: |2\n    four\n  # content\nnext: 1 # one\nlist:\n  - |1\n    two\n   # content\n  - x # two\nmap:\n  - k: >2-\n        six\n      # content\n    j: 1 # three\n--- |2\n  text\n # four\n";
    expect(addedTexts("a.yml", after)).toEqual(["# one", "# two", "# three", "# four"]);
  });

  test("a block header on a line of its own takes its indentation from the key above it", () => {
    expect(addedTexts("a.yml", "key:\n  |2\n    text\n  # content\nnext: 1 # one\n")).toEqual(["# one"]);
  });

  test("the version after a pinned action is a Tool directive, since Dependabot and Renovate read it", () => {
    const after = [
      "steps:",
      "  - uses: actions/checkout@0ad4b8fadaa221de15dcec353f45205ec38ea70b # v4.1.1",
      "  - uses: actions/setup-node@60edb5dd545a775178f52524783378180af0d1f8 # 4.0.2",
      "  - uses: docker/build-push-action@4f58ea79222b3b9dc2c8bbdd6debcef730109a75 # tag=v6.9.0",
      "  - uses: 'actions/cache@v4' # v4.2.0-beta.1",
      "  - uses: actions/upload-artifact@v4 # upload the report",
      "",
    ].join("\n");
    expect(addedTexts(".github/workflows/ci.yml", after)).toEqual(["# upload the report"]);
  });

  test("a version-shaped Comment anywhere but after a pinned action is a Comment", () => {
    const after = [
      "# v2",
      "steps:",
      "  - uses: ./.github/actions/setup # 1.0",
      "  - run: make # 3",
      "    retries: 3 # 3",
      "",
    ].join("\n");
    expect(addedTexts(".github/workflows/ci.yml", after)).toEqual(["# v2", "# 1.0", "# 3", "# 3"]);
  });

  test("YAML schema lines, yamllint toggles and prettier-ignore are Tool directives", () => {
    const after = "# yaml-language-server: $schema=https://json.schemastore.org/github-workflow.json\nname: CI # yamllint disable-line rule:line-length\n# prettier-ignore\nkey:   value\n";
    expect(addedTexts("ci.yml", after)).toEqual([]);
  });
});

describe("What counts as a Comment in shell scripts", () => {
  test("the first sweep's shell self-test finds its Comments, and the shebang is a Tool directive", () => {
    const after = "#!/bin/bash\n# one\necho \"a # no\" 'b # no' $# ${#arr[@]} # two\ncat <<MARK\n# not a comment (heredoc)\nMARK\nX=1 # three";
    expect(addedTexts("scripts/run.sh", after)).toEqual(["# one", "# two", "# three"]);
  });

  test("heredocs of every form hide their bodies, and only a # that starts a word is a Comment", () => {
    const after = `cat <<-'EOF'
\t# body
\tEOF
cat <<A <<"B" # one
# body a
A
# body b
B
grep x <<< "# not a heredoc" # two
echo a#b a\\ #b \${x#y} $((16#ff)) $(( 1 << 2 )) # three
echo "$(echo "# nested" # four
)"
printf $'it\\'s # quoted' # five
`;
    expect(addedTexts("deploy.sh", after)).toEqual(["# one", "# two", "# three", "# four", "# five"]);
  });

  test("a # right after a substitution or an array assignment continues the word, but one after a subshell or a case pattern is a Comment", () => {
    const after = "tag=$(date +%F)#nightly\nn=$((1+2))#x\nwhen=`date`#y\ndiff <(ls)#z\narr=(a b)#c\n(cd /tmp)# one\ncase x in x)# two\nesac\n";
    expect(addedTexts("deploy.sh", after)).toEqual(["# one", "# two"]);
  });

  test("a heredoc's delimiter can be a number", () => {
    expect(addedTexts("deploy.sh", "cat <<1\n# data\n1\necho done # one\n")).toEqual(["# one"]);
  });

  test("in zsh, a # inside a glob group or right after one is part of the pattern", () => {
    const after = "for f in (#i)*.jpg; do echo $f; done # one\nls (a|b)#.txt *(#qN) # two\n[[ $x == (#i)yes ]] # three\n(#four\n)\n";
    expect(addedTexts("init.zsh", after)).toEqual(["# one", "# two", "# three"]);
    expect(addedTexts("bin/tool", `#!/bin/zsh\n${after}`)).toEqual(["# one", "# two", "# three"]);
    expect(addedTexts("init.sh", "echo a; (#c\necho in)\n")).toEqual(["#c"]);
  });

  test("shellcheck directives are Tool directives, but one carrying a reason is a Comment", () => {
    const after = "# shellcheck source=./lib.sh\n# shellcheck disable=SC2086\necho $x\n# shellcheck disable=SC2086 # we want splitting\necho $y\n";
    expect(addedTexts("a.bash", after)).toEqual(["# shellcheck disable=SC2086 # we want splitting"]);
  });

  test("Husky hooks are shell scripts", () => {
    expect(addedTexts(".husky/pre-commit", "bun test # quick\n")).toEqual(["# quick"]);
  });

  test("a heredoc inside a subshell, a process substitution or a function body still hides its body, and so does a parameter expansion", () => {
    const after = `( cd /tmp && cat <<'SQL' | psql
# body one
SQL
)
diff <(cat <<EOF
# body two
EOF
) b.txt # one
f() ( cat <<EOF
# body three
EOF
)
x=$(( (1 << 2) )) # two
echo \${x:- # default} "\${y:-"# nested"}" # three
`;
    expect(addedTexts("ops.sh", after)).toEqual(["# one", "# two", "# three"]);
  });

  test("inside [[ ]], (( is only grouping, so the Comments after it are still found", () => {
    const after = `if [[ -n "$a" &&
      (("$a" == 1 && -n "$b") ||
      ("$a" == 2)) ]]
then echo ok; fi
if [[ -n "$a" && # one
      -n "$b" ]]; then echo ok; fi
[[ abc =~ ^[[:alpha:]]+$ ]] && echo ok # two
cat <<EOF
# body
EOF
`;
    expect(addedTexts("check.sh", after)).toEqual(["# one", "# two"]);
  });

  test("a regex after =~ is one word, ANSI-C quotes work in every scope, and [[ only opens a test where a command can start", () => {
    const after = `while read -r line; do
  [[ $line =~ ^[[:space:]]*(#|$) ]] && continue # one
done < conf
if [[ $c == $'\\'' ]]; then echo quote; fi # two
y=\${x//$'\\''/_} # three
echo [[ x # four
cat <<EOF
# body
EOF
`;
    expect(addedTexts("parse.sh", after)).toEqual(["# one", "# two", "# three", "# four"]);
  });

  test("a script without an extension is recognised by its shebang, whatever its language", () => {
    expect(addedTexts("bin/deploy", "#!/usr/bin/env bash\nset -e # strict\n")).toEqual(["# strict"]);
    expect(addedTexts("script/bootstrap", "#!/bin/sh\n# install\n")).toEqual(["# install"]);
    expect(addedTexts("bin/tool", "#!/usr/bin/env -S python3 -u\nx = 1  # note\n")).toEqual(["# note"]);
    expect(addedTexts("bin/cli", "#!/usr/bin/env node\n// entry\nrun();\n")).toEqual(["// entry"]);
    expect(addedTexts("bin/notes", "plain text # here\n")).toEqual([]);
    expect(addedTexts("notes.txt", "#!/bin/sh\n# not a script\n")).toEqual([]);
  });
});

describe("What counts as a Comment in Dockerfiles", () => {
  test("own-line Comments and shell Comments in RUN count, while arguments, quotes and heredoc bodies don't", () => {
    const after = `# syntax=docker/dockerfile:1
FROM node:22 AS base
# install deps
RUN apt-get update \\
    # refresh the index
    && apt-get install -y curl # pull curl
ENV COLOR=#fff LABEL="a # b"
RUN echo "# not a comment" 'neither # this'
COPY <<EOF /app/config
# file content
EOF
CMD ["node", "server.js"]
`;
    expect(addedTexts("Dockerfile", after)).toEqual(["# install deps", "# refresh the index", "# pull curl"]);
  });

  test("parser directives and hadolint ignores are Tool directives, and Dockerfiles go by several names", () => {
    const after = "# syntax=docker/dockerfile:1\n# escape=\\\n# hadolint ignore=DL3008,DL3009\nFROM alpine\n# a reminder\n";
    for (const path of ["Dockerfile", "docker/Dockerfile.dev", "api.Dockerfile", "Containerfile"]) {
      expect(addedTexts(path, after)).toEqual(["# a reminder"]);
    }
  });

  test("a parser directive is a Tool directive only at the top, before any other Comment, blank line or instruction", () => {
    const after = "# syntax=docker/dockerfile:1\n# CHECK=error=true\n# Worker image\n# escape=`\nFROM alpine\n# syntax=x\n";
    expect(addedTexts("Dockerfile", after)).toEqual(["# Worker image", "# escape=`", "# syntax=x"]);
    expect(addedTexts("Dockerfile", "\n# syntax=docker/dockerfile:1\nFROM alpine\n")).toEqual(["# syntax=docker/dockerfile:1"]);
    expect(addedTexts("Dockerfile", "# Worker\n# escape=`\nRUN echo a \\\n  # inside\n  b\n")).toEqual(["# Worker", "# escape=`", "# inside"]);
  });

  test("only a whole word starting with << opens a heredoc, and a RUN heredoc that is the whole command is a shell script", () => {
    const after = `FROM alpine
RUN grep x <<<"bar" && echo $((1<<2)) "see <<EOF" # one
# two
RUN <<EOF
set -e
# three
apk add curl # four
EOF
RUN cat <<EOF > /etc/motd
# data
EOF
RUN --mount=type=cache,target=/var/cache/apk <<-EOT
\t# five
\tEOT
RUN <<EOF
#!/usr/bin/env python3
print("run by python, not the shell")
EOF
# six
`;
    expect(addedTexts("Dockerfile", after)).toEqual(["# one", "# two", "# three", "# four", "# five", "# six"]);
  });

  test("a heredoc fed to a shell is a script, and a RUN that only starts with [ is still shell form", () => {
    const after = `FROM debian
RUN <<EOT bash
  set -ex
  # one
EOT
RUN bash -ex <<'EOF'
# two
EOF
RUN [ -d /etc/app ] || mkdir -p /etc/app; cat <<EOF > /etc/app/app.conf # three
# listen on all interfaces
EOF
CMD ["sh", "-c", "echo # not a comment"]
`;
    expect(addedTexts("Dockerfile", after)).toEqual(["# one", "# two", "# three"]);
  });
});

describe("What counts as a Comment in CSS, JSON and HTML", () => {
  test("CSS Comments are found, but not inside strings or unquoted URLs", () => {
    const after = `/* header */\na { color: red; /* inline */ background: url(http://x/*y*/z.png); content: "/* not */"; }\n/*! license kept by minifiers */\n`;
    expect(addedTexts("styles/app.css", after)).toEqual(["/* header */", "/* inline */", "/*! license kept by minifiers */"]);
  });

  test("stylelint and prettier toggles and source map lines are Tool directives in CSS", () => {
    const after = "/* stylelint-disable-next-line color-no-hex */\na { color: #fff; }\n/* prettier-ignore */\nb{}\n/*# sourceMappingURL=app.css.map */\n";
    expect(addedTexts("app.css", after)).toEqual([]);
  });

  test("a PurgeCSS toggle marked to survive minifying is a Tool directive, while other preserved comments are Comments", () => {
    const after = "/*! purgecss start ignore */\n.keep{color:red}\n/*! purgecss end ignore */\n/*! a license */\n";
    expect(addedTexts("app.css", after)).toEqual(["/*! a license */"]);
  });

  test("the first sweep's JSON self-test finds exactly its two Comments", () => {
    const after = `{ "a": "http://x /* no */", // one\n /* two */ "b": 1 }`;
    expect(addedTexts("tsconfig.json", after)).toEqual(["// one", "/* two */"]);
  });

  test("JSON with comments is read in every flavour, including JSON5's single quotes", () => {
    expect(addedTexts(".vscode/settings.jsonc", `{ "a": 1 /* why */ }\n`)).toEqual(["/* why */"]);
    expect(addedTexts("config.json5", `{ a: 'http://x // no', // yes\n}\n`)).toEqual(["// yes"]);
    expect(addedTexts(".babelrc", `{ "presets": [] // why\n}\n`)).toEqual(["// why"]);
  });

  test("a .prettierrc is YAML, which is how Prettier reads it even when it holds JSON", () => {
    expect(addedTexts(".prettierrc", "semi: false # house style\nhomepage: https://example.com/docs\n")).toEqual(["# house style"]);
    expect(addedTexts(".prettierrc", `{ "semi": false, # house style\n  "tabWidth": 2 }\n`)).toEqual(["# house style"]);
  });

  test("HTML Comments are found, along with Comments in its scripts and styles, but not in text, attributes or data", () => {
    const after = `<!DOCTYPE html>
<!-- page header -->
<html>
<head>
  <title>a <!-- not a comment --></title>
  <style>
    /* css comment */
    a { color: red }
  </style>
  <script>
    // js comment
    const s = "<!-- not a comment -->";
  </script>
  <script type="application/json">{"a": "// not"}</script>
</head>
<body data-x="<!-- not -->">
  <textarea><!-- not --></textarea>
</body>
</html>
`;
    expect(addedTexts("public/index.html", after)).toEqual(["<!-- page header -->", "/* css comment */", "// js comment"]);
  });

  test("text in xmp, iframe, noembed, noframes, noscript and plaintext is raw, and a script ends only at a real end tag", () => {
    const after = `<xmp><!-- shown --></xmp>
<iframe><!-- fallback --></iframe>
<noembed><!-- a --></noembed><noframes><!-- b --></noframes><noscript><!-- c --></noscript>
<script>var a = "</scripts>", b = "<!-- slot -->"; // one
</script >
<!-- two -->
<plaintext><!-- the rest is text -->
`;
    expect(addedTexts("index.html", after)).toEqual(["// one", "<!-- two -->"]);
  });

  test("prettier-ignore and script and style directives are Tool directives in HTML", () => {
    const after = `<!-- prettier-ignore -->\n<div   >x</div>\n<script>\n  // eslint-disable-next-line no-console\n  console.log(1);\n</script>\n<style>/* stylelint-disable */</style>\n`;
    expect(addedTexts("index.htm", after)).toEqual([]);
  });

  test("a TSX script is read as TSX", () => {
    const after = `<script lang="tsx">const a = <b>see http://x.io</b>;</script>\n<script type="text/tsx">const b = <i>//not</i>; // real</script>\n`;
    expect(addedTexts("index.html", after)).toEqual(["// real"]);
  });
});

describe("What counts as a Comment in ignore files and environment examples", () => {
  test("an include line in a .gcloudignore is a Tool directive", () => {
    expect(addedTexts(".gcloudignore", ".git\n#!include:.gitignore\n# a note\n")).toEqual(["# a note"]);
  });

  test("ignore files have Comments only at the start of a line", () => {
    const after = "# deps\nnode_modules\n\\#literal\nfoo # not a comment\n";
    for (const path of [".gitignore", "apps/web/.dockerignore", ".prettierignore", "Dockerfile.dockerignore", ".worktreeinclude"]) {
      expect(addedTexts(path, after)).toEqual(["# deps"]);
    }
  });

  test("environment examples have Comments on their own line or after a value, but a # in a value or quotes is not one", () => {
    const after = `# Database\nDATABASE_URL=postgres://x # local\nCOLOR=#fff\nQUOTED="a # b"\nSINGLE='c # d'\nMULTI="line one\n# line two"\n`;
    for (const path of [".env.example", "apps/api/.env.local.example", ".env.sample"]) {
      expect(addedTexts(path, after)).toEqual(["# Database", "# local"]);
    }
  });
});
