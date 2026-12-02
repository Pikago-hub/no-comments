# no-comments

Keeps AI coding agents, and everyone else, from writing code comments in repos that opt in. The policy is enforced at edit time, at the end of each agent turn, and at the pull request.

## Language

### What is checked

**Comment**:
A human-readable note in source or configuration, including doc comments and docstrings.
_Avoid_: note, annotation, doc

**Tool directive**:
A comment that a tool parses and acts on, such as a lint suppression, a type-checker pragma, a shebang or a migration marker. Always allowed.
_Avoid_: pragma comment, magic comment, suppression comment

**Exempt file**:
A file the policy ignores: generated, vendored, an applied migration, or documentation.
_Avoid_: ignored file, excluded file, allowlisted file

**Adding a comment**:
Writing Comment text that the file did not already contain, including rewording an existing Comment or moving one into another file.
_Avoid_: introducing, inserting

### Enforcement

**Adopted repo**:
A repository that has opted into the policy.
_Avoid_: enabled repo, onboarded repo, enrolled repo

**Rule**:
The instruction telling agents to write no Comments.
_Avoid_: guideline, policy text

**Guard**:
The agent-time check that refuses an edit Adding a comment.
_Avoid_: hook, blocker, linter

**End-of-turn check**:
The agent-time check, run when an agent's turn ends, that blocks the turn while it has added a Comment the Guard did not see.
_Avoid_: stop hook, turn guard

**Gate**:
The pull-request check that fails when a change is Adding a comment.
_Avoid_: CI check, lint job

**Diff mode**:
The Gate rejects only Comments a change adds.
_Avoid_: incremental mode

**Absolute mode**:
The Gate rejects every Comment in the repo.
_Avoid_: strict mode, zero mode

### Cleanup

**Sweep**:
Removing every Comment from an Adopted repo while changing nothing else, after which the repo runs in Absolute mode.
_Avoid_: strip, purge, cleanup

**Comment anchor**:
Text that a test or tool searches the source for and finds inside a Comment. A Sweep removes it, so the search fails or quietly lands on other code until the test is re-anchored on the code that followed the Comment.
_Avoid_: comment marker, region marker
