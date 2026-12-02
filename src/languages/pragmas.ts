const SHELLCHECK_KEY = "(?:disable|enable|source|source-path|shell|external-sources)";

export const SHELLCHECK_DIRECTIVE = new RegExp(String.raw`^\s*shellcheck\s+${SHELLCHECK_KEY}=\S+(?:\s+${SHELLCHECK_KEY}=\S+)*\s*$`);

export const PRETTIER_IGNORE = /^\s*prettier-ignore\s*$/;

export const BIOME_IGNORE = /^\s*biome-ignore(?:-all|-start|-end)?\s+\S+:/;

export const PINNED_VERSION = /^\s*(?:tag=)?v?\d+(?:\.\d+){0,3}(?:[-+][\w.-]+)?\s*$/;

export const SOURCE_MAPPING_URL = /^\s*[#@]\s*sourceMappingURL=\S+\s*$/;
