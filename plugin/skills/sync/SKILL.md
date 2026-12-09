---
name: sync
description: Sync a project into TRACON Hub from captured sessions, git commits, tags, and queued UI answers. Use on unsynced-session nudges or when reconciling recent project activity with the hub.
argument-hint: "[project]"
---

Reconcile queued owner answers, captured sessions, and git history into TRACON Hub lists.

## 1. Resolve the target project

- If a `project` argument was given, use it.
- Otherwise, locate the hub directory (`TRACON_HUB`, `dir` in `${TRACON_STATE:-$HOME/.config/tracon}/hub.json`, or `~/tracon-hub`), read `projects.json`, and select the project whose `path` is the deepest match containing the current working directory.
- If no registered project matches or candidates are ambiguous, list the entries from `projects.json` and ask the user which `project` to sync (or suggest `/tracon:housekeeping` if none are registered).

## 2. Fetch inbox and open items

Call `hub_inbox` and `hub_list` for `project`.

`hub_inbox` returns `project`, `events` (captured sessions from `inbox.jsonl`), `commits` (`git log --oneline --decorate` with branch and tag decorations), `head`, and `answers` (`inbox.answers`, queued answers from the TRACON Hub UI and paired devices in `hub-answers.jsonl`).

## 3. Apply `inbox.answers` first

If `inbox.answers` is present and non-empty, apply every queued answer before reconciling commits:
- Call `hub_update` on the matching item `id`.
- Mark `done: true` with a one-line `note` recording the answer, or move the item out of `Decisions` to its next lane (`Ready`, `Needs go`, `Setup`, `Together`, etc.) with `detail` updated to reflect the decision.
- Preserve existing `after` and `profile` fields when updating an item unless intentionally changing or clearing them.

## 4. Reconcile `inbox.events` and `inbox.commits`

Compare `inbox.events` and `inbox.commits` (including tags) against open items from `hub_list`. Run read-only `git` commands (`git status`, `git show --stat`, `git log`, `git tag`) in `project.path` when commit summaries alone leave scope or completion unclear.

When reconciling session notes or handoff summaries formatted as a `FINAL` report (`status`, `commits`, `checked`, `decided`, `found`, `notes`):
- `status: done` with passing `checked` exit codes indicates completed work (mark `done: true` or move to `Review` if awaiting human merge).
- `status: partial` indicates unfinished work (keep open and update `detail` from `notes` and `found`).
- `status: blocked` indicates an owner dependency or escalation (move to `Waiting on owner` or `Needs go` with the blocker in `detail`).

Apply all list updates exclusively through `hub_update` and `hub_add` (never edit hub markdown files by hand), preserving `after` and `profile` fields when updating items:
- **Completed items:** call `hub_update` with `done: true` and a concise `note` citing the commit or tag when relevant.
- **Progressed or blocked items:** call `hub_update` to switch lanes (for example `Review` or `Waiting on owner`) and update `detail` while keeping any existing `after` or `profile` values intact.
- **New follow-up work:** call `hub_add` with `lane`, `title`, `project`, and one-line `detail` (plus `after` or `profile` when needed) for newly surfaced tasks, review items, or unfinished session work.

## 5. Checkpoint only after updates succeed

Confirm every `hub_update` and `hub_add` call succeeded. Only after all list updates succeed, call `hub_mark_synced` with `project` and `head` from `hub_inbox` (omit `head` only if the folder has no git `HEAD`). If any list update fails, leave `hub_mark_synced` uncalled so the pending events and commits stay in the next sync.

Report the project synced, answers applied, items closed/updated/added, and `head` recorded.
