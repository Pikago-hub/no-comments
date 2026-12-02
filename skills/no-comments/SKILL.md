---
name: no-comments
description: Adopt a repo into the no-comments policy, or Sweep an Adopted repo's Comments away and switch it to Absolute mode.
argument-hint: adopt | sweep
disable-model-invocation: true
---

# /no-comments

An **Adopted repo** has a `.no-comments.json` at its root. Agents add no Comments there, and the **Gate**, a GitHub Action pinned to a commit, fails any pull request that adds one. This plugin ships the CLI that does the mechanical work:

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/no-comments.js" <command>
```

Mode: `$ARGUMENTS`

- `adopt`: open the pull request that adopts this repo, then make the Gate a required check. Read `${CLAUDE_SKILL_DIR}/adopt.md` and follow it.
- `sweep`: open the pull request that removes every Comment from this Adopted repo, re-anchors the tests that searched for them, and switches it to Absolute mode. Read `${CLAUDE_SKILL_DIR}/sweep.md` and follow it.

With no mode, or one not listed, list the modes above and stop.
