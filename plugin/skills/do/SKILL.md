---
name: do
description: Execute a TRACON Hub item in an isolated agent/<id> worktree, pass repo checks, commit locally, and update the hub. Use when asked to work on a hub item by id or pick up tasks from Ready.
argument-hint: "<id>"
---

Execute a TRACON Hub item in a dedicated worktree branch and record the outcome in the hub.

## 1. Look up the item and confirm scope

- If `<id>` is given, call `hub_list` and find the matching open item. Stop and report if no open item has that `id`.
- If `<id>` is omitted, call `hub_list` with `lane: "Ready"` (filtered by the current project when inside a registered repo). Pick the highest-priority item (`urgent`, then earliest `due`), or ask the user to choose if priorities tie or `Ready` is empty.
- Check the item's lane before touching code:
  - `Ready`: proceed.
  - `Needs go`, `Waiting on owner`, or any owner lane: present the item and get explicit owner update or confirmation before executing it.
  - `Together`: confirm which part the agent executes and what the owner will finish.
- **Check `after` dependencies:** If `item.after` is present, read `LOG.md` in the hub folder and verify every listed dependency id is already logged. If any dependency id is missing from `LOG.md`, refuse to touch code and report `waits for <id>`.
- **Apply `profile` settings:** If `item.profile` is set, look for a `## Profiles` table in the project's `AGENTS.md` / `CLAUDE.md` or the hub's rules file. Follow the matching profile's model, effort, read-only constraint, and retry/escalation limit:
  - If the profile is read-only, inspect and report findings without editing files or committing.
  - If the verification gate fails `N` times (as specified by the profile's escalation limit, or 3 by default), stop retrying on the same model and record an escalation note in the item instead of repeating failed runs.

Resolve the project directory from `item.project` (via `projects.json` in the hub folder if not already in that repo).

## 2. Work in an isolated `agent/<id>` worktree

Create or reuse a dedicated branch and worktree inside the project root:
- Check `git worktree list` and `git branch --list "agent/<id>"`.
- Reuse `.claude/worktrees/<id>` if it is already checked out on `agent/<id>`.
- Otherwise run `git worktree add -b agent/<id> .claude/worktrees/<id>` (omit `-b` if branch `agent/<id>` already exists).

Perform all edits, installs, checks, and commits inside `.claude/worktrees/<id>`.

## 3. Session rules, implementation, and verification gate

Follow these rules throughout the session:
- **Explicit file staging:** Commit by explicit file paths (`git add <file>...`). Never blindly stage unrelated files.
- **Check deletions before committing:** Inspect staged deletions with `git diff --cached | grep '^-'` before committing to verify no unintended removals.
- **Never disrupt shared checkouts:** Never run `git stash`, `git reset --hard`, or switch branches in shared checkouts; keep all work in `.claude/worktrees/<id>`.
- **Never pattern-kill processes:** Never use `pkill -f` or broad pattern-matching kills. Track the PID of any background process or server you start and stop only those PIDs before finishing.
- **Judge gates by exit code:** Run verification commands with `set -o pipefail` when piping output, and judge pass/fail strictly by the command's exit code.
- **Keep secrets out of output:** Never print secrets, API keys, or tokens in stdout, logs, commits, or hub updates.
- **Fresh reviews only:** Any code or spec review must run in a brand-new agent session—never continue, resume, or fork the builder session that authored the changes.

Implementation steps:
- Install missing dependencies needed to build or test in the worktree.
- Implement the work scoped to `<id>` and add or update tests covering the behavior.
- Make small, focused commits on `agent/<id>`.
- Run the repository's verification gate after your final edit:
  - Run `./scripts/check.sh` if present in the worktree.
  - Otherwise run the project's full test, typecheck, and lint suite as configured in the repository.
- Verify the gate passes completely and `git status` in `.claude/worktrees/<id>` has no uncommitted changes.

Keep all changes local on `agent/<id>`. Never push, merge, tag, release, or deploy unless explicitly instructed by the user in this session.

## 4. Update the hub and return a `FINAL` report

Update lists exclusively through `hub_update` and `hub_add` (never edit hub markdown files by hand), preserving existing `after` and `profile` fields unless intentionally cleared:
- **Ready for human review or merge:** call `hub_update` with `id`, `lane: "Review"`, and a one-line `detail` naming branch `agent/<id>`, worktree path, and check results.
- **Blocked on owner input or escalation:** call `hub_update` with `id`, `lane: "Waiting on owner"`, and `detail` stating what is needed or why gate retries escalated—or add a distinct owner task to `OWNER_WORKS.md` (`Urgent`, `Decisions`, `Setup`, or `Review`) via `hub_add`.
- **Finished with no owner follow-up:** call `hub_update` with `id`, `done: true`, and a concise `note`.
- **Newly uncovered follow-ups:** add them via `hub_add` with `lane`, `title`, `project`, and one-line `detail` (plus `after` or `profile` if applicable).

End with a `FINAL` report (~40 lines max):

```text
FINAL
status: done | partial | blocked
commits: <sha> <subject> (or none)
checked:
  - <command> -> exit <code>
decided: <key choices or none>
found:
  - <file:line> - <note>
notes: <branch/worktree, hub updates made, or escalation/blocker details>
```
