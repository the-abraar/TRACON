---
name: housekeeping
description: Register the current project in TRACON Hub, configure its sync cadence, and seed initial items. Use when adding a repo to the hub, updating a project's cadence, or bootstrapping initial hub tasks from a codebase.
---

Onboard the current repository into TRACON Hub and seed its initial work items.

## 1. Ask cadence once and register the project

Determine the project root (`git rev-parse --show-toplevel` inside a git repo, otherwise the current working directory) and default project name (the folder basename).

Ask the user **once** for the project's sync cadence (and confirm the short `name` if needed):
- `manual` (default) — sync only on demand; session capture and start nudges cost zero tokens.
- `exit`, `daily`, or `weekly` — run headless `claude -p` automatically at that cadence and **spend tokens**.

Call `hub_register` with the absolute `path`, chosen `cadence`, and `name` (when overriding the folder name). Confirm `hub_register` returns the registered project `name` before continuing. If it fails because no hub is initialized yet, tell the user to run `/tracon:setup` first and stop.

## 2. Inspect the repository read-only

Inspect the repo without modifying files:
- Read `README.md` and any existing project plan or task docs if present.
- Run `git status` and `git log -n 15 --oneline`.
- Call `hub_list` with `project` set to the registered name to see existing open items and avoid duplicates.

Identify concrete open work: unfinished features, missing setup or verification steps, failing checks, or uncommitted changes.

## 3. Propose rules and seed initial items

If the project or hub does not yet define agent execution rules (`Doing a task`, `## Profiles`, fresh reviews, and `FINAL` reports), offer the starter template at `rules-template.md` (alongside this skill) as a baseline to adapt into `AGENTS.md` / `CLAUDE.md` or the hub's rules doc.

Present the candidate items grouped by lane (`OWNER_WORKS.md`: `Urgent`, `Decisions`, `Setup`, `Review`; `AGENT_WORKS.md`: `Ready`, `Needs go`, `Together`) with a short title and one-line detail each.

Once the user confirms or edits the proposals, write every accepted item exclusively through `hub_add` (never edit hub markdown files by hand) so IDs and single-line formatting stay valid. Pass `lane`, `title`, `project`, and `detail` (plus `due`, `urgent`, `after`, or `profile` where applicable), then report the items added.
