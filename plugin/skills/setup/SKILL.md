---
name: setup
description: Initialize the TRACON Hub folder, explain lanes and sync cadences, and verify the installation with tracon doctor.
disable-model-invocation: true
---

Set up TRACON Hub and verify the local TRACON installation.

## 0. Check that the `tracon` command exists

Run `command -v tracon`. If it prints nothing, stop here: tell the user to install the CLI with `brew install the-abraar/tap/tracon` (or, from a source checkout, `npm link` in `packages/tracon-cli`), then run `/tracon:setup` again.

## 1. Choose and initialize the hub folder

Ask the user where the hub folder should live (default `~/tracon-hub`). Resolve any leading `~` to the user's home directory, then run:

```sh
tracon hub init <dir>
```

Confirm the command reports the hub path and created (or preserved) `OWNER_WORKS.md`, `AGENT_WORKS.md`, `LOG.md`, `projects.json`, and the git repository.

## 2. Explain lanes and cadences

Summarize the hub layout and sync model for the user:

- `OWNER_WORKS.md` — human-only actions in four lanes: `Urgent`, `Decisions`, `Setup`, `Review`.
- `AGENT_WORKS.md` — agent work in four lanes: `Ready`, `Needs go` (awaiting confirmation), `Together` (agent starts, human finishes), `Waiting on owner`.
- `LOG.md` — completed items, newest day first.
- **Sync cadence:** `manual` is the default. Session capture (`SessionEnd` hook) and start nudges (`SessionStart` hook) cost zero tokens; automatic cadences (`exit`, `daily`, `weekly`) launch headless `claude -p` sessions and spend tokens.

## 3. Verify with `tracon doctor`

Run `tracon doctor` (prints `ok`, `warn`, and `FAIL` lines; exits 1 if any check fails) and inspect every line.

- Report every `FAIL` and `warn` line verbatim with its suggested fix. Lines marked `optional` (phone access) are not problems.
- Tell the user the next step: run `/tracon:housekeeping` inside any project folder they want to track.
