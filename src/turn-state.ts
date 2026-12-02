import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FileSnapshot {
  hash: string;
  content?: string;
}

export interface TurnState {
  root: string;
  files: Record<string, FileSnapshot>;
  lastBlock?: string;
}

export function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function readTurnState(sessionId: string): TurnState | null {
  const path = statePath(sessionId);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as TurnState) : null;
}

export function writeTurnState(sessionId: string, state: TurnState): void {
  const path = statePath(sessionId);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(state));
}

function statePath(sessionId: string): string {
  return join(tmpdir(), "no-comments", `${sessionId.replace(/[^\w.-]/g, "_")}.json`);
}
