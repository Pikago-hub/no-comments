import { afterEach, describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { CLI_FROM_SOURCE, committedRepo, git, removeTempDirs, ROOT, tempDir, write } from "./support.ts";

afterEach(removeTempDirs);

const HEADER = (count: number) => `no-comments: these files search for Comment anchors, text found inside Comments the Sweep removed (${count}):`;
const NONE = { exitCode: 0, lines: ["no-comments: no file searches for a Comment anchor, text found inside a Comment the Sweep removed."], stderr: "" };

const ORDERS = [
  "export function load(id: string) {",
  "  return id;",
  "}",
  "",
  "// ── Save Order",
  "export function saveOrder(order: string) {",
  "  return order;",
  "}",
  "",
].join("\n");

function orderTest(anchor: string): string {
  return [
    'import { readFileSync } from "node:fs";',
    'import { expect, test } from "bun:test";',
    "",
    'const src = readFileSync("src/orders.ts", "utf8");',
    "",
    'test("saving never loads", () => {',
    `  const save = src.slice(src.indexOf(${JSON.stringify(anchor)}));`,
    '  expect(save).not.toContain("load(");',
    "});",
    "",
  ].join("\n");
}

function sweptRepo(files: Record<string, string>): string {
  const root = committedRepo({ ".no-comments.json": '{ "mode": "diff" }\n', ...files });
  const swept = Bun.spawnSync([...CLI_FROM_SOURCE, "sweep", "--write"], { cwd: root });
  if (swept.exitCode !== 0) throw new Error(swept.stdout.toString());
  return root;
}

function sweepBranch(files: Record<string, string>): string {
  const root = committedRepo({ ".no-comments.json": '{ "mode": "diff" }\n', ...files });
  git(root, "switch", "-q", "-c", "no-comments-sweep");
  const swept = Bun.spawnSync([...CLI_FROM_SOURCE, "sweep", "--write"], { cwd: root });
  if (swept.exitCode !== 0) throw new Error(swept.stdout.toString());
  git(root, "commit", "-q", "-am", "Sweep");
  return root;
}

function anchors(root: string, base = "HEAD") {
  const result = Bun.spawnSync([...CLI_FROM_SOURCE, "anchors", "--base", base], { cwd: root });
  return { exitCode: result.exitCode, lines: result.stdout.toString().trimEnd().split("\n"), stderr: result.stderr.toString() };
}

describe("finding Comment anchors", () => {
  test("lists a test that still searches for text the Sweep removed with its Comment, and the code that followed it", () => {
    const root = sweptRepo({ "src/orders.ts": ORDERS, "test/orders.test.ts": orderTest("// ── Save Order") });
    expect(anchors(root)).toEqual({
      exitCode: 1,
      lines: [
        HEADER(1),
        '  test/orders.test.ts:7 "// ── Save Order"',
        "    still there. It was only in a Comment above src/orders.ts:5: export function saveOrder(order: string) {",
        "no-comments: 1 still to re-anchor.",
      ],
      stderr: "",
    });
  });

  test("proves a re-anchored test reads the same code: its new text first occurs where the Comment was", () => {
    const root = sweepBranch({ "src/orders.ts": ORDERS, "test/orders.test.ts": orderTest("// ── Save Order") });
    write(root, { "test/orders.test.ts": orderTest("export function saveOrder(") });
    expect(anchors(root, "main")).toEqual({
      exitCode: 0,
      lines: [
        HEADER(1),
        '  test/orders.test.ts:7 "// ── Save Order" -> "export function saveOrder("',
        "    re-anchored on the code that followed the Comment: it first occurs at src/orders.ts:5, where the Comment was, so the test reads the same code.",
        "no-comments: 1 re-anchored on the code that followed its Comment.",
      ],
      stderr: "",
    });
  });

  test("says when the new text first occurs above where the Comment was, since the test may now read other code", () => {
    const root = sweepBranch({ "src/orders.ts": ORDERS, "test/orders.test.ts": orderTest("// ── Save Order") });
    write(root, { "test/orders.test.ts": orderTest("export function") });
    expect(anchors(root, "main")).toEqual({
      exitCode: 0,
      lines: [
        HEADER(1),
        '  test/orders.test.ts:7 "// ── Save Order" -> "export function"',
        "    it occurs at src/orders.ts:5, where the Comment was, but first at src/orders.ts:1. Show by hand that the test searches past that, or re-anchor on text that first occurs where the Comment was.",
        "no-comments: 1 for a human.",
      ],
      stderr: "",
    });
  });

  test("asks for a reason when the anchor left the test and nothing took its place", () => {
    const root = sweepBranch({ "src/orders.ts": ORDERS, "test/orders.test.ts": orderTest("// ── Save Order") });
    write(root, { "test/orders.test.ts": orderTest("order") });
    expect(anchors(root, "main")).toEqual({
      exitCode: 0,
      lines: [
        HEADER(1),
        '  test/orders.test.ts "// ── Save Order"',
        "    gone from the test, and no text in it now occurs where the Comment was. Show by hand that the test reads the same code, or say in the pull request why the assertion was dropped.",
        "no-comments: 1 for a human.",
      ],
      stderr: "",
    });
  });

  test("finds prose from a Comment that a test searches a named source file for, and passes over test text that is not searched for in a source", () => {
    const root = sweptRepo({
      "src/settle.ts": [
        "/**",
        " * Printing: deliberately NOT hooked here, and the Delivery Fee line stays.",
        " */",
        "export function settle(total: number) {",
        "  return `Fee: ${total}`;",
        "}",
        "",
      ].join("\n"),
      "test/settle.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        'import { settle } from "../src/settle.ts";',
        "",
        'test("settling does not print", () => {',
        '  expect(readFileSync("src/settle.ts", "utf8")).toContain("deliberately NOT hooked");',
        "});",
        "",
      ].join("\n"),
      "test/receipt.test.ts": [
        'import { expect, test } from "bun:test";',
        'import { settle } from "../src/settle.ts";',
        "",
        'test("the receipt names the fee", () => {',
        '  expect(settle(2)).toContain("Delivery Fee");',
        "});",
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual({
      exitCode: 1,
      lines: [
        HEADER(1),
        '  test/settle.test.ts:6 "deliberately NOT hooked"',
        "    still there. It was only in a Comment above src/settle.ts:1: export function settle(total: number) {",
        "no-comments: 1 still to re-anchor.",
      ],
      stderr: "",
    });
  });

  test("reads Kotlin tests: a banner Comment passed to the test's own helper, and a doc comment phrase it searches for", () => {
    const root = sweptRepo({
      "app/src/main/java/shop/OrderRepository.kt": [
        "package shop",
        "",
        "class OrderRepository {",
        "    private fun sendToKitchenLocal(id: String) {",
        "        println(id)",
        "    }",
        "",
        "    // ── Fire Now ──────────",
        "    suspend fun fireNow(id: String) {",
        "        sendToKitchenLocal(id)",
        "    }",
        "",
        "    /**",
        "     * Where every ticket stands, by id.",
        "     */",
        "    val ticketsById = mutableMapOf<String, String>()",
        "}",
        "",
      ].join("\n"),
      "app/src/test/java/shop/OrderRepositoryGuardTest.kt": [
        "package shop",
        "",
        "import java.io.File",
        "import org.junit.Assert.assertFalse",
        "import org.junit.Test",
        "",
        "class OrderRepositoryGuardTest {",
        '    private val src = File("src/main/java/shop/OrderRepository.kt").readText()',
        "",
        "    private fun between(text: String, start: String, end: String): String =",
        "        text.substring(text.indexOf(start), text.indexOf(end))",
        "",
        "    @Test",
        "    fun `sending stays local`() {",
        "        val body = between(",
        "            src,",
        '            "private fun sendToKitchenLocal(",',
        '            "// ── Fire Now",',
        "        )",
        '        assertFalse(body.contains("http"))',
        "    }",
        "",
        "    @Test",
        "    fun `tickets come last`() {",
        '        val tail = src.substringAfter("Where every ticket stands")',
        '        assertFalse("fun " in tail)',
        "    }",
        "}",
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual({
      exitCode: 1,
      lines: [
        HEADER(2),
        '  app/src/test/java/shop/OrderRepositoryGuardTest.kt:18 "// ── Fire Now"',
        "    still there. It was only in a Comment above app/src/main/java/shop/OrderRepository.kt:8: suspend fun fireNow(id: String) {",
        '  app/src/test/java/shop/OrderRepositoryGuardTest.kt:25 "Where every ticket stands"',
        "    still there. It was only in a Comment above app/src/main/java/shop/OrderRepository.kt:12: val ticketsById = mutableMapOf<String, String>()",
        "no-comments: 2 still to re-anchor.",
      ],
      stderr: "",
    });
  });

  test("reads Python tests: a banner it slices from, and a docstring phrase it looks for with in", () => {
    const root = sweptRepo({
      "tools/report.py": [
        "def build():",
        "    return 1",
        "",
        "",
        "# ── Totals",
        "def by_day():",
        '    """Totals by day, newest first."""',
        "    return 3",
        "",
      ].join("\n"),
      "tests/test_report.py": [
        "from pathlib import Path",
        "",
        'SOURCE = Path("tools/report.py").read_text()',
        "",
        "",
        "def test_totals_come_last():",
        '    assert "def build" not in SOURCE[SOURCE.index("# ── Totals"):]',
        "",
        "",
        "def test_by_day_is_documented():",
        '    assert "Totals by day" in SOURCE',
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual({
      exitCode: 1,
      lines: [
        HEADER(2),
        '  tests/test_report.py:7 "# ── Totals"',
        "    still there. It was only in a Comment above tools/report.py:5: def by_day():",
        '  tests/test_report.py:11 "Totals by day"',
        "    still there. It was only in a Comment above tools/report.py:6: return 3",
        "no-comments: 2 still to re-anchor.",
      ],
      stderr: "",
    });
  });

  test("says how many Python files it could not read when python3 is missing", () => {
    const root = sweptRepo({
      "src/orders.ts": ORDERS,
      "test/orders.test.ts": orderTest("// ── Save Order"),
      "tests/test_orders.py": 'SOURCE = open("src/orders.ts").read()\nassert "// ── Save Order" in SOURCE\n',
    });
    const bin = tempDir("no-comments-bin-");
    symlinkSync(Bun.which("git") ?? "git", join(bin, "git"));
    const result = Bun.spawnSync([process.execPath, join(ROOT, "src", "cli.ts"), "anchors", "--base", "HEAD"], { cwd: root, env: { ...process.env, PATH: bin } });
    expect(result.stdout.toString().trimEnd().split("\n")).toEqual([
      HEADER(1),
      '  test/orders.test.ts:7 "// ── Save Order"',
      "    still there. It was only in a Comment above src/orders.ts:5: export function saveOrder(order: string) {",
      "no-comments: 1 still to re-anchor.",
      "no-comments: python3 isn't installed, so 1 Python file was not read.",
    ]);
    expect(anchors(root).lines).toContain('  tests/test_orders.py:2 "// ── Save Order"');
  });

  test("reads the plain text inside a regular expression a test searches with", () => {
    const root = sweptRepo({
      "src/orders.ts": ORDERS,
      "test/orders.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        "",
        'const src = readFileSync("src/orders.ts", "utf8");',
        "",
        'test("saving never loads", () => {',
        "  expect(src.slice(src.search(/\\/\\/ ── Save Order\\s*\\n/))).not.toContain(\"load(\");",
        '  expect(src).toMatch(new RegExp("Save Order\\\\s+export"));',
        "});",
        "",
      ].join("\n"),
    });
    expect(anchors(root).lines).toEqual([
      HEADER(2),
      '  test/orders.test.ts:7 "// ── Save Order"',
      "    still there. It was only in a Comment above src/orders.ts:5: export function saveOrder(order: string) {",
      '  test/orders.test.ts:8 "Save Order"',
      "    still there. It was only in a Comment above src/orders.ts:5: export function saveOrder(order: string) {",
      "no-comments: 2 still to re-anchor.",
    ]);
  });

  test("passes over checks that the text is absent, file-name filters, and optional parts of patterns", () => {
    const source = [
      "// public api: deliberately NOT hooked, and Screen.kt files stay apart",
      "export function settle() {",
      "  return 1;",
      "}",
      "",
    ].join("\n");
    const root = sweptRepo({
      "src/settle.ts": source,
      "app/src/main/java/shop/Settle.kt": source.replace("export function settle() {", "fun settle() {").replace("  return 1;", "    println(1)"),
      "tools/settle.py": "# public api: deliberately NOT hooked\ndef settle():\n    return 1\n",
      "test/settle.test.ts": [
        'import { readFileSync, readdirSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        "",
        'const src = readFileSync("src/settle.ts", "utf8");',
        "",
        'test("absent", () => {',
        '  expect(src).not.toContain("deliberately NOT hooked");',
        '  expect(!src.includes("deliberately NOT hooked")).toBe(true);',
        '  expect(readdirSync("src").filter((name) => name.endsWith("Screen.kt"))).toEqual([]);',
        '  expect(src).toMatch(/(public api|private api)?\\s*export/);',
        '  expect(src).toMatch(/public api|export function/);',
        "});",
        "",
      ].join("\n"),
      "app/src/test/java/shop/SettleTest.kt": [
        "package shop",
        "",
        "import java.io.File",
        "import org.junit.Assert.assertFalse",
        "import org.junit.Assert.assertTrue",
        "import org.junit.Test",
        "",
        "class SettleTest {",
        '    private val src = File("src/main/java/shop/Settle.kt").readText()',
        "",
        "    @Test",
        "    fun absent() {",
        '        assertFalse(src.contains("deliberately NOT hooked"))',
        '        assertTrue(!src.contains("deliberately NOT hooked"))',
        '        assertTrue("deliberately NOT hooked" !in src)',
        '        assertTrue(Regex("""(public api )?fun""").containsMatchIn(src))',
        "    }",
        "}",
        "",
      ].join("\n"),
      "tests/test_settle.py": [
        'SOURCE = open("tools/settle.py").read()',
        "",
        "",
        "def test_absent():",
        '    assert "deliberately NOT hooked" not in SOURCE',
        '    assert not ("deliberately NOT hooked" in SOURCE)',
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("passes over globs and routes that only look like Comments or source paths", () => {
    const root = sweptRepo({
      "src/auth.ts": ["// Guards every /api/* route, and loads ./modules/*.js first.", "export function guard() {", "  return true;", "}", ""].join("\n"),
      "src/app.ts": ['import { guard } from "./auth.ts";', "", 'export const routes = { api: "/api/*", modules: "./modules/*.js", guard };', ""].join("\n"),
      "src/play/run/page.ts": ["// Opens on ?step=intro when the run starts.", "export function page() {", "  return 1;", "}", ""].join("\n"),
      "test/play.test.ts": [
        'import { expect, test } from "bun:test";',
        "",
        'const route = "/play/run";',
        "",
        'test("the run opens on the intro", () => {',
        '  expect(`${route}?step=intro`).toContain("?step=intro");',
        "});",
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("passes over test text that matches a Comment in a file the test does not name", () => {
    const root = sweptRepo({
      "src/assets.ts": ["export function prepare() {", "  // was queued next, so it is dropped", "  return 1;", "}", ""].join("\n"),
      "src/onboarding.ts": ["/**", " * Onboarding: create a password, then the opening.", " */", "export function onboarding() {", '  return "Create a password";', "}", ""].join("\n"),
      "src/opening.css": ".opening {\n  color: red;\n}\n",
      "test/onboarding.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        'import { onboarding } from "../src/onboarding.ts";',
        "",
        'const styles = readFileSync("src/opening.css", "utf8");',
        "const ACCEPTED = [`// was ${styles.length}`];",
        "",
        'test("onboarding asks for a password", () => {',
        "  expect(onboarding()).toMatch(/create a password/i);",
        "  expect(ACCEPTED).toHaveLength(1);",
        "});",
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("passes over text one test case searches for when only a different test case reads the source", () => {
    const root = sweptRepo({
      "src/fight.ts": ['/** Shows "Your Blocking wore off." when a status ends. */', "export function fight() {", "  return 1;", "}", ""].join("\n"),
      "test/fight.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { describe, expect, it } from "bun:test";',
        "",
        'const announce = () => "Your Blocking wore off.";',
        "",
        'describe("the fight", () => {',
        '  it("reads its own source", () => {',
        '    expect(readFileSync("src/fight.ts", "utf8")).toContain("export function fight");',
        "  });",
        "",
        '  it("announces when a status ends", () => {',
        '    expect(announce()).toContain("Your Blocking wore off.");',
        "  });",
        "});",
        "",
      ].join("\n"),
      "app/src/main/java/shop/Fight.kt": ["package shop", "", '/** Shows "Your Blocking wore off." when a status ends. */', "fun fight() = 1", ""].join("\n"),
      "app/src/test/java/shop/FightTest.kt": [
        "package shop",
        "",
        "import java.io.File",
        "import org.junit.Assert.assertTrue",
        "import org.junit.Test",
        "",
        "class FightTest {",
        '    private fun announce() = "Your Blocking wore off."',
        "",
        "    @Test",
        "    fun readsItsOwnSource() {",
        '        val src = File("src/main/java/shop/Fight.kt").readText()',
        '        assertTrue(src.contains("fun fight"))',
        "    }",
        "",
        "    @Test",
        "    fun announcesWhenAStatusEnds() {",
        '        assertTrue(announce().contains("Your Blocking wore off."))',
        "    }",
        "}",
        "",
      ].join("\n"),
      "tools/fight.py": ['def fight():', '    """Shows "Your Blocking wore off." when a status ends."""', "    return 1", ""].join("\n"),
      "tests/test_fight.py": [
        "def announce():",
        '    return "Your Blocking wore off."',
        "",
        "",
        "def test_reads_its_own_source():",
        '    assert "def fight" in open("tools/fight.py").read()',
        "",
        "",
        "def test_announces_when_a_status_ends():",
        '    assert "Your Blocking wore off." in announce()',
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("finds prose a test searches for through its own helper or a constant", () => {
    const root = sweptRepo({
      "src/orders.ts": ORDERS,
      "test/orders.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        "",
        'const src = readFileSync("src/orders.ts", "utf8");',
        'const SECTION = "Save Order";',
        "",
        "function after(text: string, start: string): string {",
        "  return text.slice(text.indexOf(start));",
        "}",
        "",
        'test("saving never loads", () => {',
        '  expect(after(src, "Save Order")).not.toContain("load(");',
        '  expect(src.slice(src.indexOf(SECTION))).not.toContain("load(");',
        "});",
        "",
      ].join("\n"),
      "app/src/main/java/shop/Orders.kt": ["package shop", "", "fun load(id: String) = id", "", "// ── Save Order", "fun saveOrder(order: String) = order", ""].join("\n"),
      "app/src/test/java/shop/OrdersTest.kt": [
        "package shop",
        "",
        "import java.io.File",
        "import org.junit.Assert.assertFalse",
        "import org.junit.Test",
        "",
        "class OrdersTest {",
        '    private val src = File("src/main/java/shop/Orders.kt").readText()',
        "",
        "    private fun after(text: String, start: String): String = text.substring(text.indexOf(start))",
        "",
        "    @Test",
        "    fun savingNeverLoads() {",
        '        val saving = after(src, "Save Order")',
        '        val tail = src.substringAfter(SECTION)',
        '        assertFalse("load(" in saving || "load(" in tail)',
        "    }",
        "",
        "    companion object {",
        '        private const val SECTION = "Save Order"',
        "    }",
        "}",
        "",
      ].join("\n"),
      "tools/report.py": ["def build():", "    return 1", "", "", "def by_day():", '    """Totals by day, newest first."""', "    return 3", ""].join("\n"),
      "tests/test_report.py": [
        "from pathlib import Path",
        "",
        'SOURCE = Path("tools/report.py").read_text()',
        'SECTION = "Totals by day"',
        "",
        "",
        "def after(text, start):",
        "    return text[text.index(start):]",
        "",
        "",
        "def test_totals_come_last():",
        '    assert "def build" not in after(SOURCE, "Totals by day")',
        '    assert "def build" not in SOURCE[SOURCE.index(SECTION):]',
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual({
      exitCode: 1,
      lines: [
        HEADER(3),
        '  app/src/test/java/shop/OrdersTest.kt:14,20 "Save Order"',
        "    still there. It was only in a Comment above app/src/main/java/shop/Orders.kt:5: fun saveOrder(order: String) = order",
        '  test/orders.test.ts:5,12 "Save Order"',
        "    still there. It was only in a Comment above src/orders.ts:5: export function saveOrder(order: string) {",
        '  tests/test_report.py:4,12 "Totals by day"',
        "    still there. It was only in a Comment above tools/report.py:6: return 3",
        "no-comments: 3 still to re-anchor.",
      ],
      stderr: "",
    });
  });

  test("finds text a test slices from that was first in a Comment and now first occurs further down", () => {
    const source = ORDERS.replace("// ── Save Order", "// Save Order") + '\nexport const LABEL = "Save Order";\n';
    const root = sweptRepo({ "src/orders.ts": source, "test/orders.test.ts": orderTest("Save Order") });
    expect(anchors(root)).toEqual({
      exitCode: 1,
      lines: [
        HEADER(1),
        '  test/orders.test.ts:7 "Save Order"',
        "    still there, but it now first occurs at src/orders.ts:9. It was first in a Comment above src/orders.ts:5: export function saveOrder(order: string) {",
        "no-comments: 1 still to re-anchor.",
      ],
      stderr: "",
    });
  });

  test("reports moved text only in the tests that search for it, not in a test that holds it as data", () => {
    const source = ORDERS.replace("// ── Save Order", "// Save Order") + '\nexport const LABEL = "Save Order";\n';
    const labels = [
      'import { readFileSync } from "node:fs";',
      'import { expect, test } from "bun:test";',
      'import { LABEL } from "../src/orders.ts";',
      "",
      'const src = readFileSync("src/orders.ts", "utf8");',
      "",
      'test("the label is exported", () => {',
      '  expect(src).toContain("export const LABEL");',
      '  expect(LABEL).toBe("Save Order");',
      "});",
      "",
    ].join("\n");
    const root = sweptRepo({ "src/orders.ts": source, "test/orders.test.ts": orderTest("Save Order"), "test/labels.test.ts": labels });
    expect(anchors(root).lines).toEqual([
      HEADER(1),
      '  test/orders.test.ts:7 "Save Order"',
      "    still there, but it now first occurs at src/orders.ts:9. It was first in a Comment above src/orders.ts:5: export function saveOrder(order: string) {",
      "no-comments: 1 still to re-anchor.",
    ]);
  });

  test("passes over text a test hands to its own helper when the helper builds data instead of searching", () => {
    const root = sweptRepo({
      "src/orders.ts": ORDERS.replace("// ── Save Order", "// Save Order") + '\nexport const LABEL = "Save Order";\n',
      "test/orders.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        "",
        'const src = readFileSync("src/orders.ts", "utf8");',
        "",
        "function row(kind: string) {",
        "  return { kind, total: 1 };",
        "}",
        "",
        'test("a row keeps its kind", () => {',
        '  expect(row("Save Order").kind).toBe("Save Order");',
        '  expect(src).toContain("saveOrder");',
        "});",
        "",
      ].join("\n"),
      "app/src/main/java/shop/Orders.kt": ["package shop", "", "fun load(id: String) = id", "", "// Save Order", "fun saveOrder(order: String) = order", "", 'const val LABEL = "Save Order"', ""].join("\n"),
      "app/src/test/java/shop/OrdersTest.kt": [
        "package shop",
        "",
        "import java.io.File",
        "import org.junit.Assert.assertEquals",
        "import org.junit.Test",
        "",
        "class OrdersTest {",
        '    private val src = File("src/main/java/shop/Orders.kt").readText()',
        "",
        '    private fun row(kind: String): Map<String, String> = mapOf("kind" to kind)',
        "",
        "    @Test",
        "    fun rowKeepsItsKind() {",
        '        assertEquals("Save Order", row("Save Order")["kind"])',
        '        assertEquals(true, src.contains("fun saveOrder"))',
        "    }",
        "}",
        "",
      ].join("\n"),
      "tools/report.py": ["def build():", "    return 1", "", "", "def by_day():", '    """Totals by day, newest first."""', '    return "Totals by day"', ""].join("\n"),
      "tests/test_report.py": [
        "from pathlib import Path",
        "",
        'SOURCE = Path("tools/report.py").read_text()',
        "",
        "",
        "def row(kind):",
        '    return {"kind": kind}',
        "",
        "",
        "def test_row_keeps_its_kind():",
        '    assert row("Totals by day")["kind"] == "Totals by day"',
        '    assert "def by_day" in SOURCE',
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("passes over a single word that moved, since a test looks for a word inside a region it has already found", () => {
    const root = sweptRepo({
      "src/orders.ts": ["// copy the order before saving it", "export function load(id: string) {", "  return id;", "}", "", "export function saveOrder(order: string) {", "  return copy(order);", "}", "", "function copy(order: string) {", "  return order;", "}", ""].join("\n"),
      "test/orders.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        "",
        'const src = readFileSync("src/orders.ts", "utf8");',
        "",
        'test("saving copies the order", () => {',
        '  const save = src.slice(src.indexOf("export function saveOrder"));',
        '  expect(save.indexOf("copy")).toBeGreaterThan(0);',
        "});",
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("passes over moved text when the test searches a longer pattern built around it", () => {
    const root = sweptRepo({
      "src/orders.ts": ORDERS.replace("// ── Save Order", "// Save Order") + '\nexport const LABEL = "Save Order";\n',
      "test/orders.test.ts": [
        'import { readFileSync } from "node:fs";',
        'import { expect, test } from "bun:test";',
        "",
        'const src = readFileSync("src/orders.ts", "utf8");',
        "const suffix = '\";';",
        "",
        'test("the label is a constant", () => {',
        "  expect(src.match(/LABEL = .Save Order/)).not.toBeNull();",
        "  expect(src.indexOf(`Save Order${suffix}`)).toBeGreaterThan(0);",
        '  expect(src.indexOf("Save Order" + suffix)).toBeGreaterThan(0);',
        '  expect(() => JSON.parse("{")).toThrow(/Save Order/);',
        "});",
        "",
      ].join("\n"),
      "app/src/main/java/shop/Orders.kt": ["package shop", "", "fun load(id: String) = id", "", "// Save Order", "fun saveOrder(order: String) = order", "", 'const val LABEL = "Save Order"', ""].join("\n"),
      "app/src/test/java/shop/OrdersTest.kt": [
        "package shop",
        "",
        "import java.io.File",
        "import org.junit.Assert.assertTrue",
        "import org.junit.Test",
        "",
        "class OrdersTest {",
        '    private val src = File("src/main/java/shop/Orders.kt").readText()',
        "",
        "    @Test",
        "    fun theLabelIsAConstant() {",
        '        val suffix = "\\""',
        '        assertTrue(Regex("""LABEL\\s*=\\s*.Save Order""").find(src) != null)',
        '        assertTrue(src.indexOf("Save Order$suffix") > 0)',
        "    }",
        "}",
        "",
      ].join("\n"),
      "tools/report.py": ["def build():", "    return 1", "", "", "def by_day():", '    """Totals by day, newest first."""', '    return "Totals by day"', ""].join("\n"),
      "tests/test_report.py": [
        "import re",
        "from pathlib import Path",
        "",
        'SOURCE = Path("tools/report.py").read_text()',
        "",
        "",
        "def test_the_label_is_returned():",
        "    assert re.search(r'return\\s+.Totals by day', SOURCE)",
        "    assert SOURCE.index(\"Totals by day\" + '\"') > 0",
        "",
      ].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("proves a re-anchor in the direction the test searches, so text that also occurs further down is left for a human", () => {
    const source = `${ORDERS}\nexport function saveOrderDraft(order: string) {\n  return order;\n}\n`;
    const fromEnd = (anchor: string) => orderTest(anchor).replace("src.indexOf(", "src.lastIndexOf(");
    const root = sweepBranch({ "src/orders.ts": source, "test/orders.test.ts": fromEnd("// ── Save Order") });
    write(root, { "test/orders.test.ts": fromEnd("export function saveOrder") });
    expect(anchors(root, "main").lines.slice(1, 3)).toEqual([
      '  test/orders.test.ts:7 "// ── Save Order" -> "export function saveOrder"',
      "    it occurs at src/orders.ts:5, where the Comment was, but last at src/orders.ts:9. Show by hand that the test searches past that, or re-anchor on text that last occurs where the Comment was.",
    ]);
    write(root, { "test/orders.test.ts": fromEnd("export function saveOrder(order") });
    expect(anchors(root, "main").lines.slice(1, 3)).toEqual([
      '  test/orders.test.ts:7 "// ── Save Order" -> "export function saveOrder(order"',
      "    re-anchored on the code that followed the Comment: it last occurs at src/orders.ts:5, where the Comment was, so the test reads the same code.",
    ]);
  });

  test("leaves a re-anchor for a human when the code around the Comment's place changed after the Sweep", () => {
    const splitOn = (anchor: string) => orderTest(anchor).replace("src.slice(src.indexOf(" + JSON.stringify(anchor) + "))", "src.split(" + JSON.stringify(anchor) + ")[1]");
    const root = sweepBranch({ "src/orders.ts": ORDERS, "test/orders.test.ts": splitOn("// ── Save Order") });
    write(root, { "src/orders.ts": ORDERS.replace("// ── Save Order\n", "").replaceAll("id", "ix"), "test/orders.test.ts": splitOn("export function saveOrder(") });
    expect(anchors(root, "main").lines).toEqual([
      HEADER(1),
      '  test/orders.test.ts:7 "// ── Save Order" -> "export function saveOrder("',
      "    it occurs only at src/orders.ts:5, where the Comment was, but the code around it changed after the Sweep. Show by hand that the test reads the same code.",
      "no-comments: 1 for a human.",
    ]);
  });

  test("passes over Comment-shaped text a test hands to code instead of searching a source for", () => {
    const root = sweptRepo({
      "src/todos.ts": ["// TODO: handle block comments", "export function findTodos(text: string): string[] {", '  return text.split("\\n").filter((line) => line.includes("TODO"));', "}", ""].join("\n"),
      "test/todos.test.ts": ['import { expect, test } from "bun:test";', 'import { findTodos } from "../src/todos.ts";', "", 'test("finds a TODO", () => {', '  expect(findTodos("// TODO: handle block comments")).toHaveLength(1);', "});", ""].join("\n"),
    });
    expect(anchors(root)).toEqual(NONE);
  });

  test("reads every other Python file when one is too deeply nested for Python's parser", () => {
    const root = sweptRepo({
      "tools/report.py": ["def build():", "    return 1", "", "", "# ── Totals", "def by_day():", "    return 3", ""].join("\n"),
      "tests/test_report.py": ['SOURCE = open("tools/report.py").read()', "", "", "def test_totals_come_last():", '    assert "def build" not in SOURCE[SOURCE.index("# ── Totals"):]', ""].join("\n"),
      "tests/test_deep.py": `x = ${"a+".repeat(200_000)}a\ny = ${"-".repeat(200_000)}a\n`,
    });
    expect(anchors(root).lines).toEqual([
      HEADER(1),
      '  tests/test_report.py:5 "# ── Totals"',
      "    still there. It was only in a Comment above tools/report.py:5: def by_day():",
      "no-comments: 1 still to re-anchor.",
    ]);
  });

  test("credits only text the test gained, so a composite re-anchor is left for a human", () => {
    const withFollowingCode = (anchor: string) => orderTest(anchor).replace('  expect(save).not.toContain("load(");', '  expect(save).not.toContain("load(");\n  expect(src).toContain("export function saveOrder(");');
    const root = sweepBranch({ "src/orders.ts": ORDERS, "test/orders.test.ts": withFollowingCode("// ── Save Order") });
    write(root, { "test/orders.test.ts": withFollowingCode("}\n\nexport") });
    expect(anchors(root, "main").lines.slice(1, 3)).toEqual([
      '  test/orders.test.ts "// ── Save Order"',
      "    gone from the test, and no text in it now occurs where the Comment was. Show by hand that the test reads the same code, or say in the pull request why the assertion was dropped.",
    ]);
  });
});
