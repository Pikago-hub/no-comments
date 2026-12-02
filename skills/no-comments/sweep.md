# Sweep

A **Sweep** removes every Comment from an Adopted repo and changes nothing else. One pull request carries it, in two layers:

1. **The Sweep engine's output**, the first commit: every Comment `sweep --write` could remove, with `.no-comments.json` switched to **Absolute mode**.
2. **Hand-made commits** after it: re-anchored tests, fixed fallout, and what the engine left for a human.

The engine proves every file it changes: the code is the same once Comments are masked, and it parses to the same program. It leaves alone any file it can't prove that for. What it can't see is code elsewhere that searched for a Comment's text. The hand-made commits cover that.

The Gate takes its mode from the base of a pull request, so it checks this one in Diff mode, and a Sweep only removes. Once it merges, the Gate fails any change to a file that still holds a Comment.

## 1. Check the ground

`gh auth status` must pass, `origin` must be a GitHub repo, and the working tree must be clean. Fetch, then note the repo and its default branch:

```bash
gh repo view --json nameWithOwner,defaultBranchRef --jq '.nameWithOwner + " " + .defaultBranchRef.name'
```

A Sweep needs an Adopted repo: `git cat-file -e origin/<default>:.no-comments.json` must succeed. If it fails, stop and say to run `/no-comments adopt` first and merge its pull request.

## 2. Branch

Start a branch from the up-to-date default branch wherever this repo's instructions say pull request branches live, since some want a separate workspace or worktree. Otherwise run `git switch -c no-comments-sweep origin/<default>`.

## 3. Write, and find what reads Comments

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/no-comments.js" sweep --write
bun "${CLAUDE_PLUGIN_ROOT}/dist/no-comments.js" anchors --base HEAD
```

`sweep --write` reports how many Comments it removed, the Tool directives it kept by kind and the Exempt files by pattern, each with a file it found them in, the files that say they are generated, what needs a human, and what failed verification. It exits 1 when a file failed verification; carry on, since step 6 covers that list and the one before it. Keep the final report for the pull request.

`anchors` lists each **Comment anchor**: text that a test or tool searches the source for and found inside a Comment the Sweep removed. Each entry names the file that searches, the text, and the code that followed the Comment. If it says python3 isn't installed, install it and run `anchors` again, since it reads Python tests through python3.

Some Comments are read by this repo's own tooling, which makes them Tool directives:

- an anchor whose searching file is a tool, not a test: a build script, a codegen step, a custom lint rule;
- an escape hatch a guard test honours, such as `// raw-color-ok: <reason>` on a line the test would otherwise reject. Run the tests once now to surface these: a guard test fails on each line whose escape hatch the Sweep removed.

For each one, discard the Sweep with `git checkout -- .`, add a regular expression that matches the Comment's body to `directives` in `.no-comments.json`, and run both commands again.

Done when every anchor left is in a test, and no test fails for a lost escape hatch.

## 4. Commit the engine's output

```bash
git add -A && git commit -m "Remove every Comment"
```

This commit holds the engine's output and `.no-comments.json`, and nothing else. The engine verified every other file in it, so reviewers need to read only `.no-comments.json`: the switch to Absolute mode and any directive patterns from step 3.

## 5. Re-anchor the tests

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/no-comments.js" anchors --base origin/<default>
```

Each entry ends with what it needs. For each one still there, read what the search is for:

- **Locating code**: the test slices, splits or starts from the text to reach a region, as with `indexOf`, `substringAfter` or a `between` helper. Re-anchor it on the code that followed the Comment, which the entry quotes.
- **Requiring the Comment**: the assertion checks that documentation exists. Drop that assertion, and keep the test's behavioural checks.
- **Reading other text**: the test searches something other than the source the entry names, such as a fixture or its own output. Leave it, and give the reason in the pull request.

Run `anchors` again after each change. An entry is settled when it reads `re-anchored on the code that followed the Comment`, which is the proof, or when its reason is ready for the pull request: a re-anchor shown by hand, a dropped assertion, or a test that reads other text.

Commit the test changes on their own. Done when every entry is settled.

## 6. Fix the fallout

Find this repo's verification commands in its CI workflows, its `package.json` scripts or build files, and its agent instruction files (`AGENTS.md`, `CLAUDE.md`). Run every one: typecheck, lint, format check, tests and builds. Fix what the Sweep caused, one kind of fix per commit:

- A lint rule that accepted an empty block for the Comment inside it, such as ESLint's `no-empty` on `catch {}`: turn on the option that allows the empty form (`allowEmptyCatch: true`).
- A formatter that rewraps lines a trailing Comment held apart: run it on the swept files only.
- A lint rule that demands Comments, such as required JSDoc or docstrings: turn it off.
- An instruction file that asks for Comments: reword it to match the Rule.
- What the Sweep report says needs a human or failed verification: remove each Comment by hand where the code allows, restructuring the code around it if needed. Add a pattern to `exempt` for files nobody edits by hand, such as large generated HTML. List the rest in the pull request with the reason.

A failure that also happens on `origin/<default>` predates the Sweep: report it and leave it.

Then run `anchors --base origin/<default>` once more, since a fallout fix can move the code a re-anchored test reads, and settle any entry it changed. Keep this final run for the pull request.

Done when every command passes or each failure is shown to predate the Sweep, and every entry in the final `anchors` run is settled.

## 7. Open the pull request

Push and open a pull request against the default branch. The body states:

- how many Comments were removed from how many files, and that the first commit is the engine's verified output while the later commits are hand-made;
- the Tool directives kept, by kind, each with the tool that reads it;
- the Exempt files by pattern, and the generated files, each with why nobody edits it by hand;
- each entry of the final `anchors` run: a re-anchored test with its proof line, and otherwise the reason it is settled;
- what was left for a human, and what was done about it;
- each verification command and its result;
- that `.no-comments.json` is now in Absolute mode, so once this merges the Gate fails any change to a file that still holds a Comment.

Wait for the checks: `no-comments` must pass. Then ask the user to merge it, or merge it yourself if they asked you to.

## 8. Report

Report the pull request link, the Comments removed, the Tool directives kept, the tests re-anchored and the assertions dropped, and anything left for a human.
