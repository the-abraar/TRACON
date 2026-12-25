# TRACON Claude Code Plugin

TRACON connects your Claude Code sessions to a shared, plain-markdown owner/agent work hub (`OWNER_WORKS.md`, `AGENT_WORKS.md`, `LOG.md`) without adding friction to normal terminal work.

## Install

The plugin needs the `tracon` command, so install that first:

```
brew install the-abraar/tap/tracon
```

Then, in Claude Code:

```
/plugin install tracon --marketplace the-abraar/TRACON
```

Or run `tracon setup` from the CLI to install the plugin, held-prompt hooks, and background service across all Claude Code profiles.

## What this plugin includes

- **Lifecycle hooks (`hooks/hooks.json`):** `SessionStart` surfaces unsynced session counts for registered repositories (`/tracon:sync` nudge), and `SessionEnd` captures lightweight session metadata into `inbox.jsonl` (without storing prompt text).
- **MCP server (`.mcp.json`):** Exposes the `tracon` hub tools (`hub_list`, `hub_add`, `hub_update`, `hub_register`, `hub_inbox`, `hub_mark_synced`, `hub_post`, `hub_wait`) over stdio via `scripts/tracon-run`.
- **Skills:**
  - `/tracon:setup` — initialize or connect the hub folder (`tracon hub init`), explain lanes and cadences, and verify with `tracon doctor`.
  - `/tracon:housekeeping` — register the current repo (`hub_register`), ask sync cadence once (`manual` default), inspect read-only, and seed initial items via `hub_add`.
  - `/tracon:sync` — fold captured sessions and recent commits into the hub lists.
  - `/tracon:do` — pick up and execute agent-ready items from `AGENT_WORKS.md`.
