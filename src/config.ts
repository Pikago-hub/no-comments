export type Mode = "diff" | "absolute";

export interface RepoConfig {
  mode: Mode;
  directives: string[];
  exempt: string[];
}

export const CONFIG_FILE = ".no-comments.json";

export function parseRepoConfig(text: string): RepoConfig {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`${CONFIG_FILE} must be a JSON object`);
  const fields = raw as Record<string, unknown>;
  return {
    mode: parseMode(fields.mode),
    directives: stringList(fields.directives, "directives"),
    exempt: stringList(fields.exempt, "exempt"),
  };
}

export function withAbsoluteMode(text: string): string {
  const diffMode = /("mode"\s*:\s*)"diff"/;
  if (diffMode.test(text)) return text.replace(diffMode, '$1"absolute"');
  return `${JSON.stringify(Object.assign({ mode: "absolute" }, JSON.parse(text), { mode: "absolute" }), null, 2)}\n`;
}

function parseMode(value: unknown): Mode {
  if (value === undefined || value === "diff") return "diff";
  if (value === "absolute") return "absolute";
  throw new Error(`${CONFIG_FILE}: mode must be "diff" or "absolute"`);
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
  throw new Error(`${CONFIG_FILE}: ${field} must be a list of strings`);
}
