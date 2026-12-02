# no-comments

Keeps AI coding agents, and everyone else, from writing code comments in repos that opt in.

A repo opts in with a `.no-comments.json` at its root. From then on:

- **The Guard** refuses any Claude Code edit that adds a Comment, and names each one so the agent can resend the edit without it.
- **The end-of-turn check** keeps an agent's turn from ending while it has added a Comment some other way, such as through a shell command or a code generator.
- **The Gate**, a GitHub Action run as a required check, fails any pull request that adds a Comment, whoever wrote it.

Repos without the file are never touched. [GLOSSARY.md](GLOSSARY.md) defines each term used here, such as Comment, Tool directive, Exempt file, Diff mode, Absolute mode, Sweep and Comment anchor.

## Install

Install the Claude Code plugin:

```bash
claude plugin install no-comments --marketplace Pikago-hub/no-comments
```

Its hooks run on [Bun](https://bun.sh), which must be on your `PATH`.

Then add the Rule to the global instructions of each agent you use, so it knows the policy before it writes code:

| Agent | File |
| --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex | `~/.codex/AGENTS.md` |
| opencode | `~/.config/opencode/AGENTS.md` |

```text
In a repo with a `.no-comments.json`, write no comments in code or config, including doc comments and docstrings. Put intent in names, types, tests or the PR description instead. Tool directives such as eslint-disable or @ts-expect-error are fine.
```

## Adopt a repo

In the repo, ask Claude Code to run:

```text
/no-comments adopt
```

It opens one pull request with:

- `.no-comments.json` in Diff mode, listing the repo's Exempt files and its own Tool directives, such as a guard test's escape hatch;
- `.github/workflows/no-comments.yml`, which runs the Gate pinned to the commit of the latest release;
- the Rule in `AGENTS.md` and in the repo's other agent instruction files, such as `CLAUDE.md`.

Once the pull request merges, run `/no-comments adopt` again to make the Gate a required check. A private repo on GitHub's free plan runs the Gate on every pull request, but GitHub lets it be required only on a paid plan or once the repo is public.

To adopt by hand, add the config and this workflow:

```yaml
name: no-comments
on:
  pull_request:
  merge_group:
permissions:
  contents: read
jobs:
  no-comments:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          fetch-depth: 0
      - uses: Pikago-hub/no-comments@<commit of a release>
```

The check to require is the `no-comments` job.

## Configure

`.no-comments.json` holds a JSON object. Every field is optional, so `{}` adopts a repo in Diff mode.

```json
{
  "mode": "diff",
  "directives": ["^\\s*raw-color-ok:"],
  "exempt": ["db/migrations/*.sql", "src/generated/"]
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `mode` | `"diff"` | `"diff"` or `"absolute"`, described below. |
| `directives` | `[]` | Regular expressions for this repo's own Tool directives, such as a guard test's escape hatch. A Comment whose text after its delimiter matches one is allowed. |
| `exempt` | `[]` | Path patterns for files nobody edits by hand, such as applied migrations and codegen output. A pattern ending in `/` names a directory, and a pattern without `/` matches at any depth. |

### Diff mode and Absolute mode

- **Diff mode** fails only the Comments a change adds, and existing Comments stay until someone removes them. Adoption starts here.
- **Absolute mode** fails every Comment in each file a change touches. Switch to it after a Sweep, so that no Comment can come back.

A Comment counts as added when its text appears more times after a change than before. Keeping or deleting a Comment is always fine. Rewording one, or moving it into another file, adds it. The Guard always works in Diff mode, so an agent can still edit a file that has old Comments.

### Always allowed

- **Tool directives** are Comments that a tool reads. They include lint and format suppressions (`eslint-disable`, `prettier-ignore`, `biome-ignore`, `# noqa`, `# shellcheck disable=…`), type-checker pragmas (`@ts-expect-error`, `# type: ignore`), file markers (shebangs, encoding and syntax lines, YAML schema lines, triple-slash references), migration markers (`--> statement-breakpoint`, goose, Liquibase) and IDE markers (`noinspection`, `suppress`). Add your own with `directives`.
- **Exempt files** are never checked:
  - files that say in their first lines that they are generated;
  - well-known generated and vendored paths, such as `node_modules`, `dist/`, `vendor/`, `third_party/`, `*.gen.*`, `*.generated.*`, `__generated__`, Gradle and Maven wrappers, and `.idea`;
  - Markdown.

  Add your own with `exempt`.

## Sweep a repo

```text
/no-comments sweep
```

This removes every Comment from an Adopted repo and changes nothing else. Each file it changes is proven: its code is the same once Comments are masked, and it parses to the same program. A file it can't prove that for is left alone and listed. Python and shell files are proven with `python3`, `bash` and `zsh`, so a file whose checker is missing is left alone too.

Some tests read source files and search for text that only a Comment held. The Sweep finds each of these tests and re-anchors it on the code that followed the Comment, with a proof that it reads the same code. The pull request switches the repo to Absolute mode.

## Languages

- TypeScript and JavaScript, read with the TypeScript parser, so JSX text, regexes and template strings never count as Comments.
- Kotlin and Gradle Kotlin scripts.
- Python, where docstrings count as Comments.
- SQL, CSS, JSON with comments, YAML, shell, Dockerfiles, properties and ignore files, environment examples, ProGuard rules, and XML and HTML.

## CLI

The hooks, the Gate and the skill all call one bundled CLI, `dist/no-comments.js`:

```text
bun dist/no-comments.js gate --base <ref> [--head <ref>]
bun dist/no-comments.js adopt --pin <commit sha>
bun dist/no-comments.js sweep [--write]
bun dist/no-comments.js anchors --base <ref>
```

## License

[MIT](LICENSE)
