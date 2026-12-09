# Hub & Project Workflow Rules (Template)

Copy or adapt these sections into a hub rules file or a project's `AGENTS.md` / `CLAUDE.md`.

## Doing a task

1. **Isolate work:** Execute each hub item in its own `agent/<id>` worktree under `.claude/worktrees/<id>`. Never `git stash`, `git reset --hard`, or switch branches in shared checkouts.
2. **Check `after` dependencies first:** If an item lists `after` ids, verify each one appears in `LOG.md` before editing any file. If any dependency is missing, stop and report `waits for <id>`.
3. **Commit explicitly and inspect deletions:** Stage specific file paths (`git add <file>...`), never broad wildcards. Check staged deletions with `git diff --cached | grep '^-'` before committing.
4. **Judge gates by exit code:** Run verification scripts with `set -o pipefail` and treat non-zero exit codes as failures.
5. **Clean up processes:** Stop every background server or helper process you started by its PID before finishing. Never run `pkill -f` or pattern-matching kills.
6. **Protect secrets:** Never print tokens, passwords, or private credentials in output, logs, or commits.
7. **Keep work local:** Never push, merge, tag, or release unless the owner explicitly asks.

## Fresh reviews

- Every code or spec review must start in a brand-new agent session.
- Never continue, resume, or fork the builder session that produced the changes.

## Profiles

When an item specifies `profile <name>`, match it against this table:

| Profile | Model | Effort | Mode | Escalation |
| --- | --- | --- | --- | --- |
| `fast` | Fast / lightweight | Low | Read-write | Escalate to `standard` after 2 failed gate runs |
| `standard` | Default | Medium | Read-write | Escalate to `deep` after 2 failed gate runs |
| `deep` | High capability | High | Read-write | Stop and ask owner after 2 failed gate runs |
| `audit` | High capability | High | Read-only | Report findings only; do not edit files |

## FINAL report

Keep final task reports under ~40 lines using this structure:

```text
FINAL
status: done | partial | blocked
commits: <sha> <subject> (or none)
checked:
  - <command> -> exit <code>
decided: <key design choices or none>
found:
  - <file:line> - <finding>
notes: <branch/worktree path, hub updates made, or blocker/escalation note>
```
