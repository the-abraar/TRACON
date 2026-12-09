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

Resolve the project directory from `item.project` (via `projects.json` in the hub folder if not already in that repo).

## 2. Work in an isolated `agent/<id>` worktree

Create or reuse a dedicated branch and worktree inside the project root:
- Check `git worktree list` and `git branch --list "agent/<id>"`.
- Reuse `.claude/worktrees/<id>` if it is already checked out on `agent/<id>`.
- Otherwise run `git worktree add -b agent/<id> .claude/worktrees/<id>` (omit `-b` if branch `agent/<id>` already exists).

Perform all edits, installs, checks, and commits inside `.claude/worktrees/<id>`.

## 3. Implement, test, commit, and pass the gate

- Install missing dependencies needed to build or test in the worktree.
- Implement the work scoped to `<id>` and add or update tests covering the behavior.
- Make small, focused commits on `agent/<id>`.
- Run the repository's verification gate after your final edit:
  - Run `./scripts/check.sh` if present in the worktree.
  - Otherwise run the project's full test, typecheck, and lint suite as configured in the repository.
- Verify the gate passes completely and `git status` in `.claude/worktrees/<id>` has no uncommitted changes.

Keep all changes local on `agent/<id>`. Never push, merge, tag, release, or deploy unless explicitly instructed by the user in this session.

## 4. Update the hub

Update lists exclusively through `hub_update` and `hub_add` (never edit hub markdown files by hand):
- **Ready for human review or merge:** call `hub_update` with `id`, `lane: "Review"`, and a one-line `detail` naming branch `agent/<id>`, worktree path, and check results.
- **Blocked on owner input or action:** call `hub_update` with `id`, `lane: "Waiting on owner"`, and `detail` stating what is needed—or add a distinct owner task to `OWNER_WORKS.md` (`Urgent`, `Decisions`, `Setup`, or `Review`) via `hub_add`.
- **Finished with no owner follow-up:** call `hub_update` with `id`, `done: true`, and a concise `note`.
- **Newly uncovered follow-ups:** add them via `hub_add` with `lane`, `title`, `project`, and one-line `detail`.

Report to the user: item `id`, branch `agent/<id>`, worktree path, commits created, exact checks run and their results, and the hub updates made.
