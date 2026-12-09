# Claude Code Plugin Verification Notes (Phase 2 Pre-Check)

Verified against current official Claude Code documentation (`code.claude.com/docs/en/plugins`, `plugins-reference`, `plugin-marketplaces`, `permissions`) and tested locally against Claude Code `2.1.340` using an isolated `CLAUDE_CONFIG_DIR` in a temporary directory.

## 1. Marketplace & Plugin CLI + `CLAUDE_CONFIG_DIR`

- **Add marketplace:** `claude plugin marketplace add <source>`
  - `<source>` accepts a GitHub `owner/repo` (e.g. `the-abraar/TRACON`), a git/HTTPS URL, or a local directory path containing `.claude-plugin/marketplace.json`.
  - `--scope <user|project|local>` defaults to `user`.
  - Relative `source` entries in `.claude-plugin/marketplace.json` (e.g. `"./plugin"`) resolve from the marketplace root directory.
  - Re-running on an already-added marketplace exits `0` ("already on disk").
- **Install plugin:** `claude plugin install <plugin>@<marketplace>` (or `<plugin> --marketplace <source>`)
  - `-s, --scope <user|project|local>` defaults to `user`.
  - `-y, --yes` skips confirmation prompts in non-interactive runs if the marketplace declares an install command or `headersHelper`.
  - Re-running when already installed exits `0`.
- **Target a profile:** Setting `CLAUDE_CONFIG_DIR=<profile-dir>` scopes `marketplace add`, `install`, `uninstall`, and `list` to that profile's `settings.json`, `plugins/known_marketplaces.json`, `plugins/installed_plugins.json`, and `plugins/cache/`.
- **Uninstall caveat for `settings.json`:** `claude plugin uninstall tracon@tracon` and `claude plugin marketplace remove tracon` update `settings.json`, leaving empty `"enabledPlugins": {}` and `"extraKnownMarketplaces": {}` objects rather than deleting those keys. A backup/restore or explicit key cleanup is needed if `settings.json` must remain byte-identical to pre-install state when those keys did not exist beforehand.

## 2. `hooks/hooks.json` (`SessionStart` and `SessionEnd`)

- **Confirmed:** A plugin auto-discovers `hooks/hooks.json` at the plugin root and supports both `SessionStart` and `SessionEnd` lifecycle events.
- **Schema:**
  ```json
  {
    "hooks": {
      "SessionStart": [{ "hooks": [{ "type": "command", "command": "..." }] }],
      "SessionEnd": [{ "hooks": [{ "type": "command", "command": "..." }] }]
    }
  }
  ```
- **Observed execution (`claude -p --plugin-dir ...`):** `SessionStart` ran at session startup and its stdout was recorded by the harness; `SessionEnd` ran on exit and received JSON on stdin (`{ session_id, transcript_path, cwd, hook_event_name, reason }`).
- **PATH limitation:** `claude plugin install` copies the plugin into `<profile>/plugins/cache/...` (or loads in-place from a local directory). Static `hooks/hooks.json` cannot assume `tracon` is on the default non-interactive `PATH` (e.g. `/opt/homebrew/bin` or a repo checkout). Use `${CLAUDE_PLUGIN_ROOT}` to invoke a wrapper script or resolve/pin the absolute `tracon` executable path (and `TRACON_STATE` if set) during setup.

## 3. `.mcp.json` in a Plugin

- **Confirmed:** Placing `.mcp.json` at the plugin root auto-registers the MCP server when the plugin is enabled.
- **Schema:** Both wrapped (`{"mcpServers": {"tracon": {"command": "...", "args": ["mcp"]}}}`) and top-level server maps exist in official examples; `claude plugin validate` and live startup connected cleanly with the `{"mcpServers": { "tracon": ... }}` wrapper.
- **Important tool-naming rule (affects Phase 4 `--allowedTools`):**
  - Claude Code registers a plugin MCP server named `tracon` inside plugin `tracon` as `plugin:tracon:tracon`.
  - Its tools are exposed as `mcp__plugin_tracon_tracon__<tool_name>` (e.g. `mcp__plugin_tracon_tracon__hub_list`, `mcp__plugin_tracon_tracon__hub_inbox`, etc.), **not** `mcp__tracon__<tool_name>`.
  - Headless Phase 4 (`claude -p ... --allowedTools`) must allow `mcp__plugin_tracon_tracon__*` (or the six explicit tool names) alongside read-only `Bash(git ...)` patterns (e.g. `Bash(git log *)`, `Bash(git status *)`, `Bash(git diff *)`, `Bash(git show *)`, `Bash(git tag *)`, `Bash(git rev-parse *)`).

## 4. Plugin Skill Slash-Command Names — Capability Missing as Specified

- **Not confirmed:** Plugin skills do **not** appear as `/tracon-setup`, `/tracon-housekeeping`, `/tracon-sync`, `/tracon-do`.
- **Actual behavior in Claude Code `2.1.340`:** All plugin-bundled skills (`skills/<name>/SKILL.md`) and commands (`commands/<name>.md`) are unconditionally namespaced by the plugin name from `.claude-plugin/plugin.json`: `/<plugin-name>:<skill-name>`.
  - Verified with `claude plugin validate` (`skills: tracon:tracon-setup`, `commands: tracon:tracon-cmd`) and `claude -p --output-format stream-json` init payload (`"slash_commands": [..., "tracon:tracon-setup", ...]`, `"skills": [..., "tracon:tracon-setup", ...]`). Un-namespaced `"tracon-setup"` is not registered.
  - Only standalone skills installed outside plugins (in `<CLAUDE_CONFIG_DIR>/skills/<name>/SKILL.md` or `.claude/skills/<name>/SKILL.md`) appear without a namespace prefix (`/tracon-setup`).

### Options for the owner

1. **Plugin-only with clean namespaced skills (recommended):** Keep everything in the plugin, name the skills `setup`, `housekeeping`, `sync`, `do` so commands are `/tracon:setup`, `/tracon:housekeeping`, `/tracon:sync`, `/tracon:do`. Update the string references in `packages/tracon-cli/src/hub.js` (`nudge`), `packages/tracon-cli/bin/tracon.js` (`mcp` error), `tracon setup`, and Phase 4 (`claude -p`).
2. **Plugin-only keeping `tracon-*` skill folder names:** Keep `skills/tracon-setup`, etc., and document/use `/tracon:tracon-setup`, `/tracon:tracon-housekeeping`, `/tracon:tracon-sync`, `/tracon:tracon-do` (with the same CLI string updates).
3. **Hybrid install to keep exact `/tracon-setup` names:** Ship hooks and `.mcp.json` in the plugin, and have `tracon setup` install (copy or symlink) the four skill directories into each profile's `<profile>/skills/` folder so they appear as un-namespaced `/tracon-setup`, `/tracon-housekeeping`, `/tracon-sync`, `/tracon-do` (and remove them on uninstall).

**Decision:** Option 1 was chosen (`/tracon:setup`, `/tracon:housekeeping`, `/tracon:sync`, `/tracon:do`).
