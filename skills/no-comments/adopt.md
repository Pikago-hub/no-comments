# Adopt

One pull request puts three things on the default branch, and then the Gate becomes a required check there:

- `.no-comments.json` in **Diff mode**: only Comments a change adds fail, and existing ones stay until a Sweep. Its `exempt` list names the repo's **Exempt files**: generated output, vendored code and applied migrations. Its `directives` list names the repo's own **Tool directives**: Comments its tests or tools read.
- `.github/workflows/no-comments.yml`, which runs the Gate pinned to the commit of a release of `Pikago-hub/no-comments`.
- The **Rule** line in `AGENTS.md`, which Codex and other agents read, and in each other agent instruction file the repo has, such as `CLAUDE.md`. `AGENTS.md` is created when it is missing.

The CLI writes only what is missing, so every step is safe to repeat.

## 1. Check the ground

`gh auth status` must pass and `origin` must be a GitHub repo. Without both, stop and say adopt needs them. Fetch, then note the repo and its default branch:

```bash
gh repo view --json nameWithOwner,defaultBranchRef --jq '.nameWithOwner + " " + .defaultBranchRef.name'
```

If `git cat-file -e origin/<default>:.no-comments.json` succeeds, the repo is already Adopted: go to step 6.

## 2. Branch

Start a branch from the up-to-date default branch wherever this repo's instructions say pull request branches live, since some want a separate workspace or worktree. Otherwise run `git switch -c no-comments-adopt origin/<default>`.

## 3. Run adopt

From the repo root, find the latest release of `Pikago-hub/no-comments`:

```bash
gh release view -R Pikago-hub/no-comments --json tagName --jq .tagName
```

If it has no release, stop and say so: the Gate is pinned only to a release. Otherwise run adopt with that release's commit:

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/no-comments.js" adopt --pin "$(gh api repos/Pikago-hub/no-comments/commits/<tag> --jq .sha)"
```

It prints each file it wrote and each exemption it detected, with the reason.

## 4. Review the exemptions and directives

The detector proposes the migration files themselves, such as `db/migrations/*.sql`, found through their tooling's files and versioned names. It proposes whole generated and vendored directories, found by their names and by `linguist-generated` or `linguist-vendored` in `.gitattributes`. Make the list exact:

- Every pattern covers only files nobody edits by hand. When a directory mixes in hand-written files, narrow its pattern; when it names hand-written code, such as a `vendor/` route in a marketplace app, drop it.
- Every generator output in the repo is covered. Read the generator configs (GraphQL codegen, OpenAPI clients, Prisma `output`, protobuf, and scripts that sync code in from elsewhere). Add what they write that the detector missed.

Some files are exempt already: those that say in their first lines that they are generated, and the defaults, such as `node_modules`, `dist/`, a root `vendor/`, `*.gen.*` and Markdown. Edit `exempt` in `.no-comments.json` directly. A directory pattern ends in `/`, and a pattern without `/` matches at any depth.

Then declare the repo's own Tool directives, such as the escape hatch a guard test honours: `// raw-color-ok: <reason>` on a line the test would otherwise reject. Diff mode fails each new one that `directives` doesn't match, which blocks the very line the test asks for. Search the tests and tooling for string literals that open with a comment delimiter:

```bash
git grep -n -E "[\"'\`](//|#|/\*|--[[:space:]])[[:space:]]*[A-Za-z@][A-Za-z0-9_-]*:" -- '*test*' '*Test*' '*spec*' scripts tools
```

For each Comment that a test or tool reads, add a regular expression for its text after the delimiter to `directives`, such as `"^\\s*raw-color-ok:"`.

Done when every pattern is justified, every generator output you found is covered, and every Comment the repo's tests or tools read matches a directive.

## 5. Open the pull request

Commit exactly the files adopt wrote, push, and open a pull request against the default branch. The body states:

- that the repo starts in Diff mode, so added Comments fail and existing ones stay;
- the commit the Gate is pinned to;
- each exemption, with its reason;
- each directive, with the test or tool that reads it;
- that the Gate becomes a required check once this merges.

Wait for the checks: `no-comments` must pass. Then ask the user to merge it, or merge it yourself if they asked you to, and go on to step 6 once it has merged.

If the session ends with it still open, finish with its link. Say that running `/no-comments adopt` again after it merges makes the Gate required.

## 6. Make the Gate required

Do this only once the Gate's workflow is on the default branch. A required check that can never run leaves every open pull request waiting on it. After a fetch, this names the workflow, or nothing while it is missing:

```bash
git grep -l 'Pikago-hub/no-comments@' origin/<default> -- .github/workflows
```

The check to require is the job in that workflow that runs the Gate: `no-comments` in the workflow adopt writes. Use that job's name as `context` below. See whether it is required already, and whether you are an admin:

```bash
gh api repos/<owner/repo>/rules/branches/<default> --jq '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context]'
gh api repos/<owner/repo>/branches/<default>/protection/required_status_checks --jq .contexts
gh api repos/<owner/repo> --jq .permissions.admin
```

A 404 from the second command means the branch has no classic protection. If either list holds the check, say it is required and go to step 7.

With admin rights, add a ruleset. `15368` is the GitHub Actions app, so only the workflow can satisfy the check:

```bash
gh api -X POST repos/<owner/repo>/rulesets --input - <<'JSON'
{"name":"no-comments","target":"branch","enforcement":"active",
 "conditions":{"ref_name":{"include":["~DEFAULT_BRANCH"],"exclude":[]}},
 "rules":[{"type":"required_status_checks","parameters":{"strict_required_status_checks_policy":false,
   "required_status_checks":[{"context":"no-comments","integration_id":15368}]}}]}
JSON
```

Without admin rights, give the user the manual step: an admin opens Settings → Rules → Rulesets and adds a branch ruleset. It targets the default branch and requires the `no-comments` status check from GitHub Actions.

A private repo on a free plan answers "Upgrade to GitHub Pro or make this repository public", and its Rulesets page carries the same paywall. Say so: the Gate runs on every pull request, but it can be required only after the owner upgrades the plan or makes the repo public.

Open pull requests report the new check only after their workflows run again. Tell the user that happens once the default branch is merged into them, or when they get a new push.

## 7. Report

Report the pull request link, the exemptions and the directives. Then say whether the Gate is now required; if not, give the manual step that remains.
