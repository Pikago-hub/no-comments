import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const outfileFlagIndex = process.argv.indexOf("--outfile");
const outfile = resolve(outfileFlagIndex >= 0 ? (process.argv[outfileFlagIndex + 1] ?? "") : join(root, "dist", "no-comments.js"));

process.chdir(root);
const result = await Bun.build({
  entrypoints: [join(root, "src", "cli.ts")],
  target: "bun",
  minify: true,
  external: ["source-map-support"],
});
const [bundle] = result.outputs;
if (!result.success || !bundle) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
mkdirSync(dirname(outfile), { recursive: true });
writeFileSync(outfile, (await bundle.text()).replaceAll(root, "."));
