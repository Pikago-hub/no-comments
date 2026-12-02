import type { Language, RawComment } from "../comments.ts";

export const properties: Language = {
  handles: (path) => /\.properties$/i.test(path),
  extract: propertiesComments,
  directives: [/^\s*suppress inspection "[A-Z]\w*"( for (whole )?file)?\s*$/],
};

function propertiesComments(_path: string, text: string): RawComment[] {
  const comments: RawComment[] = [];
  let continuing = false;
  let start = 0;
  for (const line of text.split("\n")) {
    const marker: RegExpExecArray | null = continuing ? null : /^[ \t\f]*[#!]/.exec(line);
    if (marker) {
      const pos = start + marker[0].length - 1;
      comments.push({ pos, end: start + line.length, kind: "line", body: line.slice(marker[0].length) });
    }
    continuing = !marker && /(^|[^\\])(\\\\)*\\\r?$/.test(line);
    start += line.length + 1;
  }
  return comments;
}
