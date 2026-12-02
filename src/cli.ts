import { appendFileSync } from "node:fs";

const [command, ...args] = process.argv.slice(2);

function option(name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (command === "guard") {
  try {
    const { decideEdit } = await import("./guard.ts");
    const decision = decideEdit(JSON.parse(await Bun.stdin.text()));
    if (decision.kind === "deny") {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: decision.reason,
          },
        }),
      );
    }
  } catch {}
} else if (command === "turn-start") {
  try {
    const { recordTurnStart } = await import("./end-of-turn.ts");
    recordTurnStart(JSON.parse(await Bun.stdin.text()));
  } catch {}
} else if (command === "end-of-turn") {
  try {
    const { decideTurnEnd } = await import("./end-of-turn.ts");
    const decision = decideTurnEnd(JSON.parse(await Bun.stdin.text()));
    if (decision.kind === "block") process.stdout.write(JSON.stringify({ decision: "block", reason: decision.reason }));
    if (decision.kind === "warn") process.stdout.write(JSON.stringify({ systemMessage: decision.message }));
  } catch {}
} else if (command === "gate") {
  try {
    const base = option("--base");
    if (!base) throw new Error("--base <ref> is required, for example --base origin/main");
    const { runGate } = await import("./gate.ts");
    const run = runGate(process.cwd(), base, option("--head") ?? "HEAD");
    for (const line of run.lines) console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${run.summary}\n`);
    process.exitCode = run.exitCode;
  } catch (error) {
    const { internalErrorCommand } = await import("./gate.ts");
    console.log(internalErrorCommand(messageOf(error)));
    process.exitCode = 2;
  }
} else if (command === "adopt") {
  try {
    const pin = option("--pin");
    if (!pin) throw new Error("--pin <commit sha> is required: the commit of the Gate the workflow runs");
    const { adopt } = await import("./adopt.ts");
    for (const line of adopt(process.cwd(), pin)) console.log(line);
  } catch (error) {
    process.stderr.write(`no-comments: ${messageOf(error)}\n`);
    process.exitCode = 2;
  }
} else if (command === "sweep") {
  try {
    const { sweepRepo } = await import("./sweep-repo.ts");
    const run = sweepRepo(process.cwd(), args.includes("--write"));
    for (const line of run.lines) console.log(line);
    process.exitCode = run.exitCode;
  } catch (error) {
    process.stderr.write(`no-comments: ${messageOf(error)}\n`);
    process.exitCode = 2;
  }
} else if (command === "anchors") {
  try {
    const base = option("--base");
    if (!base) throw new Error("--base <ref> is required: the commit before the Sweep, for example --base origin/main");
    const { findAnchors } = await import("./anchors.ts");
    const run = findAnchors(process.cwd(), base);
    for (const line of run.lines) console.log(line);
    process.exitCode = run.exitCode;
  } catch (error) {
    process.stderr.write(`no-comments: ${messageOf(error)}\n`);
    process.exitCode = 2;
  }
} else {
  process.stderr.write("usage: no-comments guard < claude-hook-payload.json\n       no-comments turn-start < claude-hook-payload.json\n       no-comments end-of-turn < claude-hook-payload.json\n       no-comments gate --base <ref> [--head <ref>]\n       no-comments adopt --pin <commit sha>\n       no-comments sweep [--write]\n       no-comments anchors --base <ref>\n");
  process.exitCode = 2;
}
