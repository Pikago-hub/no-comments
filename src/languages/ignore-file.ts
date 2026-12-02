import type { Language, RawComment } from "../comments.ts";
import { hashComment, lineEnd, nextLineStart } from "./scanning.ts";

export const ignoreFile: Language = {
  handles: (path) => /(?:^|\/)(?:\.[\w.-]*ignore|[\w.-]+\.dockerignore|\.worktreeinclude)$/.test(path),
  extract: ignoreFileComments,
  directives: [/^!include:\S+\s*$/],
};

function ignoreFileComments(_path: string, text: string): RawComment[] {
  const comments: RawComment[] = [];
  for (let i = 0; i < text.length; i = nextLineStart(text, i)) {
    if (text[i] !== "#") continue;
    comments.push(hashComment(text, i, lineEnd(text, i)));
  }
  return comments;
}
