# TRACON Claude Code Plugin

TRACON connects your Claude Code sessions to a shared, plain-markdown owner/agent work hub (`OWNER_WORKS.md`, `AGENT_WORKS.md`, `LOG.md`) without adding friction to normal terminal work.

## Install

```
/plugin install tracon --marketplace the-abraar/TRACON
```

Or run `tracon setup` from the CLI to install the plugin, held-prompt hooks, and background service across all Claude Code profiles.

## What this plugin includes

- **Lifecycle hooks (`hooks/hooks.json`):** `SessionStart` surfaces unsynced session counts for registered repositories (`/tracon:sync` nudge), and `SessionEnd` captures lightweight session metadata into `inbox.jsonl` (without storing prompt text).
- **MCP server (`.mcp.json`):** Exposes the `tracon` hub tools (`hub_list`, `hub_add`, `hub_update`, `hub_register`, `hub_inbox`, `hub_mark_synced`, `hub_post`, `hub_wait`) over stdio via `scripts/tracon-run`.
- **Skills:**
  - `/tracon:setup` — initialize or connect your hub folder and register projects.
  - `/tracon:housekeeping` — review open owner/agent work and clean up stale items.
  - `/tracon:sync` — fold captured sessions and recent commits into the hub lists.
  - `/tracon:do` — pick up and execute agent-ready items from `AGENT_WORKS.md`.
