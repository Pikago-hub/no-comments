import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mayHaveLanguage } from "./comments.ts";
import { isExemptPath } from "./exempt.ts";

export type ExemptReason = "migrations" | "generated output" | "vendored code";

export interface ExemptPattern {
  pattern: string;
  reason: ExemptReason;
}

const MIGRATION_VERSION = /^(?:[VUR]\d*(?:[._]\d+)*__|\d{3,}[-_.]|Migration\d{8,})/;
const MIGRATION_DIR = /^(?:migrations?|migrate)$/i;
const GENERATED_DIR = /^(?:generated|auto-?generated)$/i;
const VENDORED_DIR = /^(?:vendor|vendored|third[-_]party)$/i;

export function detectExemptions(root: string, files: string[]): ExemptPattern[] {
  const proposed = new Map<string, ExemptReason>();
  const propose = (directory: string, glob: string, reason: ExemptReason, evidence: string) => {
    if (directory && !isExemptPath(evidence, [])) proposed.set(`${directory}/${glob}`, proposed.get(`${directory}/${glob}`) ?? reason);
  };
  for (const path of files) {
    const segments = path.split("/");
    const name = segments.at(-1) ?? "";
    const parent = segments.at(-2) ?? "";
    const directory = (depth: number) => segments.slice(0, segments.length - depth).join("/");
    const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
    if (extension.toLowerCase() === "sql") {
      if (MIGRATION_VERSION.test(name) || /\.(?:up|down)\.sql$/i.test(name)) propose(directory(1), "*.sql", "migrations", path);
      else if (MIGRATION_VERSION.test(parent)) propose(directory(2), "*/*.sql", "migrations", path);
    } else if (extension && MIGRATION_DIR.test(parent) && MIGRATION_VERSION.test(name) && mayHaveLanguage(path)) {
      propose(directory(1), `*.${extension}`, "migrations", path);
    }
    if (name === "_journal.json" && parent === "meta") propose(directory(2), "*.sql", "migrations", path);
    if (name === "migration_lock.toml") propose(directory(1), "*/*.sql", "migrations", path);
    if (name === "script.py.mako") {
      const versions = [directory(1), "versions"].filter(Boolean).join("/");
      if (files.some((file) => file.startsWith(`${versions}/`))) propose(versions, "*.py", "migrations", path);
    }
    segments.slice(0, -1).forEach((segment, index) => {
      if (GENERATED_DIR.test(segment)) propose(segments.slice(0, index + 1).join("/"), "", "generated output", path);
      if (VENDORED_DIR.test(segment)) propose(segments.slice(0, index + 1).join("/"), "", "vendored code", path);
    });
  }
  const patterns = [...proposed.keys()];
  const outermost = [...proposed].filter(([pattern]) => !patterns.some((other) => other !== pattern && isExemptPath(probe(pattern), [other])));
  const found = new Map<string, ExemptReason>([...outermost, ...attributeExemptions(root, files).map(({ pattern, reason }) => [pattern, reason] as const)]);
  return [...found].map(([pattern, reason]) => ({ pattern, reason })).sort((a, b) => (a.pattern < b.pattern ? -1 : 1));
}

function probe(pattern: string): string {
  return pattern.endsWith("/") ? `${pattern}probe` : pattern.replaceAll("*", "probe");
}

function attributeExemptions(root: string, files: string[]): ExemptPattern[] {
  return files
    .filter((path) => path === ".gitattributes" || path.endsWith("/.gitattributes"))
    .flatMap((path) => {
      const base = path.slice(0, -".gitattributes".length);
      return readFileSync(join(root, path), "utf8")
        .split(/\r?\n/)
        .flatMap((line): ExemptPattern[] => {
          const [pattern = "", ...attributes] = line.trim().split(/\s+/);
          if (!pattern || /^[#"!]|^\[attr\]/.test(pattern)) return [];
          const hasAttribute = (name: string) => attributes.some((attribute) => attribute === name || attribute === `${name}=true`);
          const reason = hasAttribute("linguist-generated") ? "generated output" : hasAttribute("linguist-vendored") ? "vendored code" : null;
          return reason ? [{ pattern: scopedPattern(base, pattern), reason }] : [];
        });
    });
}

function scopedPattern(base: string, pattern: string): string {
  const relative = pattern.replace(/^\//, "");
  if (!base) return relative;
  return pattern.replace(/\/$/, "").includes("/") ? `${base}${relative}` : `${base}**/${relative}`;
}
