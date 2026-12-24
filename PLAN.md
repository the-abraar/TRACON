# 📡 TRACON ATC: Master Implementation Plan & Engineering Spec

## 1. Project Identity & Philosophy

- **Product Name**: **TRACON ATC** (Short: **Tracon**)
- **Sub-Brand / Core Daemon**: **Avalokita Engine** (*The Thousand-Eyed Observer*)
- **Core Value Proposition**: Universal air traffic control for local AI coding agent fleets across multiple Claude accounts (`claude-a`, `claude-b`, `claude-c`), Antigravity (`agy`), and parallel terminal sessions.

---

## 2. System Architecture & Components

```
+----------------------------------------------------------------------------------------------------+
|                                      TRACON ATC ARCHITECTURE                                       |
+----------------------------------------------------------------------------------------------------+
                                                  │
          ┌───────────────────────────────────────┼────────────────────────────────────────┐
          ▼                                       ▼                                        ▼
+───────────────────────────────────+   +───────────────────────────────────+   +───────────────────────────────────+
|     AVALOKITA ENGINE (DAEMON)     |   |      TRACON FLIGHT DECK (UI)      |   |       TRACON HUB & PLUGIN         |
+───────────────────────────────────+   +───────────────────────────────────+   +───────────────────────────────────+
| 1. Airspace Scanner:              |   | 1. Radar & Hub View Switcher:     |   | 1. Plain-Markdown Hub Folder:     |
|    - Watches ~/.claude*           |   |    - Vector Radar (DAG & cards)   |   |    - OWNER_WORKS.md / AGENT_WORKS |
|    - Watches ~/.gemini/antigravity|   |    - HubView (Urgent, Decisions,  |   |    - LOG.md, projects.json,       |
|    - Detects active PIDs / TTYs   |   |      Owner/Agent lanes, Projects) |   |      inbox.jsonl                  |
| 2. File & Hub Tailer (fsevents):  |   |    - FleetBar badge & counts      |   | 2. Claude Code Plugin (plugin/):  |
|    - Streams JSONL transcripts    |   | 2. Decision & Answer Flows:       |   |    - SessionStart nudge /         |
|    - Watches hub dir read-only    |   |    - Held prompts (/api/answer)   |   |      SessionEnd capture hooks     |
|    - hub.ts -> HubSnapshot        |   |    - Queued hub decisions         |   |    - .mcp.json (`tracon mcp`)     |
| 3. Normalizer, Collision & State: |   |      (POST /api/hub/answer)       |   |    - /tracon:{setup,housekeeping, |
|    - Maps to FlightPackets        |   | 3. Smart ATC Alerter:             |   |      sync,do} skills              |
|    - Cross-agent file lock check  |   |    - Holding pattern notifications|   | 3. CLI Writers (tracon-cli/src/): |
|    - state.ts writes ~/.config/   |   |    - Audio transponder chime      |   |    - hub.js, mcp.js, setup.js,    |
|      tracon/{...,hub.json,        |   |                                   |   |      service.js, hooks.js         |
|      hub-answers.jsonl}           |   |                                   |   |    - launchd engine & due sync    |
+───────────────────────────────────+   +───────────────────────────────────+   +───────────────────────────────────+
                 │                                       ▲                                        │
                 └────── WebSocket (:4040/:4041) ────────┴────────── read-only watch + ───────────┘
                         & REST (/api/flights, /api/hub,             POST /api/hub/answer ->
                         /api/hub/answer)                            hub-answers.jsonl -> hub_inbox
```

- **Read/write separation for TRACON Hub:**
  - **CLI, MCP, and plugin (`packages/tracon-cli/src/{hub,messages,mcp,setup,service}.js`, `plugin/`):** perform all hub mutations (`OWNER_WORKS.md`, `AGENT_WORKS.md`, `LOG.md`, `projects.json`, `inbox.jsonl`, `messages.jsonl`), expose the stdio MCP tools (`hub_list`, `hub_add`, `hub_update`, `hub_register`, `hub_inbox`, `hub_mark_synced`, `hub_post`, `hub_wait`), run headless `claude -p "/tracon:sync <project>"` guarded by `<state>/hub-sync.lock`, configure profiles via `tracon setup` (with pre-change `settings.json` backups), and manage macOS LaunchAgents (`com.blackbird.tracon`, `com.blackbird.tracon.sync`).
  - **Engine (`packages/avalokita-engine/src/{hub,state,server}.ts`):** `hub.ts` and `watchHubDir` read the hub folder strictly read-only to produce `HubSnapshot` (`GET /api/hub` and `Snapshot.hub`). Only `state.ts` writes, limited to `~/.config/tracon/` (`hub.json` and appending queued owner answers from `POST /api/hub/answer` into `hub-answers.jsonl`).
  - **Flight Deck & Partner App (`packages/tracon-ui/src/`):** `FleetBar.tsx` switches between `RADAR` and `HUB` (with an attention badge from `hubLanes.ts`), while `components/hub/HubView.tsx` renders registered projects, dynamic `Urgent` items, merged live + queued `Decisions`, and the remaining owner/agent lanes.

### One writer per file

Every TRACON-written file has **exactly one** designated writer module in `packages/*/src` and `packages/*/bin` (enforced by `one-writer` in `scripts/check.sh`). Event, answer and message logs (`inbox.jsonl`, `messages.jsonl`, `hub-answers.jsonl`, `rule-answers.jsonl`) are **append-only**, except that `rule-answers.jsonl` (a display log) is cut back to its newest 200 lines once it passes 500; current state is folded from them on read rather than mutated in place.

| File(s) | Designated writer module | Notes |
|---|---|---|
| `<TRACON_STATE>/{devices.json,token,secret,vapid.json,subscriptions.json,accounts.json,hub.json,hub-answers.jsonl,rule-answers.jsonl,rules.json,engine.sock}` | `packages/avalokita-engine/src/state.ts` | Sole engine writer (`engine-read-only`); `hub-answers.jsonl` and `rule-answers.jsonl` are append-only; `rules.json` is hand-edited by the owner and read through `State` |
| `<TRACON_HUB>/{OWNER_WORKS.md,AGENT_WORKS.md,LOG.md,projects.json,inbox.jsonl}` & `<TRACON_STATE>/hub-sync.lock` | `packages/tracon-cli/src/hub.js` | Markdown & JSON written atomically via `.tmp` + rename; `inbox.jsonl` is append-only; sync lock uses `wx` |
| `<TRACON_HUB>/messages.jsonl` | `packages/tracon-cli/src/messages.js` | Agent-to-agent channel (`hub_post`, `hub_wait`), append-only; readers keep a byte-offset cursor, so moving the file aside starts them over |
| `<profile>/settings.json` (plus `<TRACON_STATE>/backups/*-settings-*.json`) | `packages/tracon-cli/src/hooks.js` | Installs/uninstalls TRACON hooks with pre-change backups (`setup.js` only copies `settings.json` into `backups/` before plugin install) |
| `~/.claude-*`, `~/.agy-*`, `~/.zshrc` (plus `<TRACON_STATE>/backups/zshrc-*`) | `packages/tracon-cli/src/accounts.js` | Creates/removes account dirs and `~/.zshrc` aliases with pre-change backups |
| `~/Library/LaunchAgents/{com.blackbird.tracon.plist,com.blackbird.tracon.sync.plist}` | `packages/tracon-cli/src/service.js` | Writes and unloads macOS LaunchAgent plists |

---

## 3. Data Ingestion: The Avalokita Telemetry Engine

### 3.1 Multi-Account Claude Ingestion
- **Target Directories**:
  - `~/.claude/projects/`
  - `~/.claude-*/projects/` (e.g., `~/.claude-a`, `~/.claude-b`, `~/.claude-c`)
  - Any path provided via `CLAUDE_CONFIG_DIR`
- **File Types**: `*.jsonl` transcript files.
- **Key Fields Parsed**:
  - Session ID, project root directory, model name.
  - User messages, assistant thinking turns, tool invocations (`ToolUse`), tool results (`ToolResult`).
  - Waiting-for-user state (`input_request`, permission confirmations).

### 3.2 Antigravity (`agy`) Ingestion
- **Target Directory**: `~/.gemini/antigravity-cli/brain/<conversation-id>/`
- **Files Parsed**:
  - `transcript.jsonl` (compact event stream) & `transcript_full.jsonl` (full payloads).
  - Background task status in `.system_generated/tasks/task-*.log`.
  - Subagent declarations and invocations (`invoke_subagent`, `define_subagent`).
- **Telemetry Mapping**:
  - Main Agent -> Primary Flight.
  - Subagent (`research`, `firestore-rules-author`, etc.) -> Escort / Sub-flight.
  - Background task -> Automated sortie.

### 3.3 Normalized Event Schema (`FlightPacket`)

```typescript
export interface FlightPacket {
  id: string;                      // Unique event UUID
  timestamp: string;               // ISO 8601
  flightCallsign: string;          // e.g. "CL-A", "CL-B", "AGY-01"
  accountTier: "pro_20" | "team_100" | "max" | "api_usage" | "gemini";
  runtime: "claude-code" | "antigravity" | "opencode";
  pid?: number;                    // Terminal process ID
  cwd: string;                     // Working repository path
  flightState: 
    | "preflight"                  // Initializing / prompt entered
    | "cruising"                   // Actively thinking / streaming
    | "tool_executing"             // File read/write, bash running
    | "holding"                    // WAITING FOR HUMAN INPUT / APPROVAL
    | "landed"                     // Task completed
    | "aborted";                   // Exited / failed
  activeTool?: {
    name: string;
    action: "read" | "write" | "bash" | "subagent" | "other";
    targetFile?: string;
    details?: string;
  };
  subagents: {
    id: string;
    role: string;
    state: string;
  }[];
  fuelMetrics: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    burnRatePerMin: number;
    quotaPercentage?: number;
    costUsd?: number;              // at API prices, cache included; absent when no model price is known
  };
  uses?: Record<string, number>;   // calls per skill / agent type / MCP server: "skill:x", "agent:Explore", "mcp:caveman"
  collisionWarning?: {
    conflictingFlight: string;
    sharedFile: string;
  };
}
```

---

## 4. Dual-View UI Specification

### View A: The Vector Radar ("War Room")
- **Tech Stack**: `@xyflow/react` (React Flow) + TailwindCSS + Lucide Icons.
- **Visuals**: Dark tactical theme, radar sweeps, flight vectors.
- **Core Modules**:
  1. **Airspace Overview**: Visual cards of all active flights with transponder squawks (`SQ-20`, `SQ-100`, `SQ-AGY`).
  2. **Live Execution DAG**: Interactive nodes representing turns, tools, and subagents with branch latency and token cost badges.
  3. **File Attention Heatmap**: Tree visualizer of the repository showing read/write intensity across all agents.
  4. **Collision Monitor (TCAS)**: Highlights in amber/red when two independent sessions touch the same file within a 5-minute window.

### View B: The Ops Lounge ("Pixel Office")
- **Tech Stack**: PixiJS hardware-accelerated 2D canvas.
- **Visuals**: 16-bit retro flight operations room.
- **Core Modules**:
  1. **Radar Consoles**: Each active flight sits at a designated retro workstation with their account badge above them.
  2. **Character State Machine**:
     - *Cruising/Thinking*: Pacing, looking at flight maps.
     - *Writing/Editing*: Typing furiously with neon particle effects.
     - *Running Shell*: Console screen glowing.
     - *Holding (Wait State)*: Pulsing exclamation speech bubble over character's head + alarm bell.
  3. **Subagent Drones**: Mini orbital characters hovering around the main desk when `invoke_subagent` is triggered.

---

## 5. Implementation Milestones

```mermaid
gantt
    title TRACON ATC Roadmap
    dateFormat  YYYY-MM-DD
    section Phase 1: Avalokita Engine
    Directory Scanner (~/.claude*, agy)       :p1_1, 2026-10-16, 2d
    fsevents Tailer & JSONL Parser            :p1_2, after p1_1, 2d
    WebSocket Server & Normalizer             :p1_3, after p1_2, 2d
    section Phase 2: Vector Radar Deck
    Fleet Bar & Quota Gauges                  :p2_1, after p1_3, 2d
    Interactive DAG (React Flow)              :p2_2, after p2_1, 3d
    Smart Alerter (Audio & macOS Notification):p2_3, after p2_2, 1d
    section Phase 3: Ops Lounge (Pixel)
    PixiJS Tile Engine & Sprites              :p3_1, after p2_3, 4d
    State Animation Mappings                  :p3_2, after p3_1, 3d
    section Phase 4: Airspace Safety
    TCAS File Collision Radar                 :p4_1, after p3_2, 2d
    Rate-Limit Burn Rate Forecasting          :p4_2, after p4_1, 2d
```

---

## 6. Directory Scaffolding Plan

Actual workspace layout (including shipped Phase 1–4 engine, UI, CLI, and TRACON Hub plugin):

```
TRACON/
├── .claude-plugin/
│   └── marketplace.json           # Claude Code marketplace manifest (`tracon`)
├── README.md                      # Official TRACON documentation
├── PLAN.md                        # Master engineering spec & architecture
├── AGENTS.md                      # Repo working rules & invariants
├── findings.md                    # Research benchmark & synthesis
├── package.json                   # Root workspace manifest
├── plugin/                        # Claude Code plugin (`tracon@tracon`)
│   ├── .claude-plugin/plugin.json # Plugin metadata & userConfig (`tracon_bin`, `tracon_entry`, `tracon_state`)
│   ├── .mcp.json                  # Stdio MCP registration (`tracon mcp`)
│   ├── README.md
│   ├── hooks/hooks.json           # SessionStart (`hub nudge`) & SessionEnd (`hub capture`)
│   ├── scripts/tracon-run         # Fail-open wrapper resolving tracon binary/state
│   └── skills/                    # `/tracon:{setup,housekeeping,sync,do}` SKILL.md workflows
│       ├── setup/SKILL.md
│       ├── housekeeping/SKILL.md
│       ├── sync/SKILL.md
│       └── do/SKILL.md
├── packages/
│   ├── avalokita-engine/          # Core Telemetry Ingestion Daemon (read-only except state.ts)
│   │   ├── src/
│   │   │   ├── scanners/          # Multi-Claude (`claude.ts`) & Agy (`agy.ts`) discoverers
│   │   │   ├── tailers/tailer.ts  # Incremental byte tailer + FSEvents dir/hub watchers
│   │   │   ├── parsers/           # Claude & Antigravity JSONL parsers
│   │   │   ├── airspace.ts        # Scan + tail + normalize + trace/handover orchestration
│   │   │   ├── away.ts            # Auto-away HID idle checks
│   │   │   ├── collision.ts       # File conflict detector (TCAS)
│   │   │   ├── decisions.ts       # Held-prompt broker
│   │   │   ├── hub.ts             # Read-only hub parser, snapshot builder & answer filter
│   │   │   ├── normalizer.ts      # Unified FlightPacket creator
│   │   │   ├── prices.ts          # Token API pricing table
│   │   │   ├── push.ts            # Web Push VAPID sender
│   │   │   ├── quota.ts           # TRACON_QUOTA usage-mirror reader
│   │   │   ├── server.ts          # Local (:4040), remote (:4041), and Unix socket server
│   │   │   ├── state.ts           # Sole engine writer (~/.config/tracon/*)
│   │   │   └── types.ts           # Shared FlightPacket, Snapshot, Decision & Hub types
│   │   └── package.json
│   ├── tracon-ui/                 # Frontend Web Deck & Partner App PWA
│   │   ├── src/
│   │   │   ├── components/
│   │   │   │   ├── alerts/        # Holding pattern notifications & chime
│   │   │   │   ├── decisions/     # Live held-prompt decision cards
│   │   │   │   ├── fleet/         # FlightCard, FleetBar (RADAR/HUB), AccountsRail, SettingsPanel
│   │   │   │   ├── hub/           # HubView.tsx & hubLanes.ts (Urgent, Decisions, lanes, projects)
│   │   │   │   └── radar/         # Vector Radar DAG views
│   │   │   ├── lib/               # Remote auth, push, accounts, settings & theme helpers
│   │   │   ├── App.tsx
│   │   │   └── main.tsx
│   │   └── package.json
│   └── tracon-cli/                # Global CLI runner (`tracon`)
│       ├── bin/tracon.js          # Subcommand dispatcher
│       ├── src/
│       │   ├── accounts.js        # ~/.claude-*/~/.agy-* & ~/.zshrc alias writer
│       │   ├── doctor.js          # Read-only health checks (services, hooks, plugin, hub, tailscale)
│       │   ├── hooks.js           # Held-prompt hook installer + Unix socket client
│       │   ├── hub.js             # Hub init, register, list, capture, nudge & syncDue
│       │   ├── mcp.js             # Stdio JSON-RPC MCP server (`tracon mcp`)
│       │   ├── open.js            # Cross-platform browser launcher
│       │   ├── service.js         # macOS launchd plists (engine + periodic hub sync)
│       │   ├── setup.js           # One-step profile plugin, hook & LaunchAgent setup
│       │   ├── tui.js             # Terminal Flight Deck
│       │   ├── view.js            # `tracon status` table formatter
│       │   └── weekly.js          # Weekly multi-profile git/session report
│       └── package.json
├── scripts/                       # `check.sh`, `build-binary.sh`, `demo-home.mjs`
└── mac/                           # Native macOS menu bar app & WidgetKit extension
```

---

## 7. Decisions (MVP build, 2026-10-16)

Choices the plan left open, and where findings.md or the real data on this machine overrode it.

**Status (2026-10-16):** built and verified: Phase 1 (p1_1 to p1_3) and Phase 2 (p2_1 Fleet Bar & Quota Gauges, p2_2 Interactive DAG, p2_3 Smart Alerter). p4_1 TCAS is built too (`collision.ts`, 2026-10-16): writes only, a subagent's writes fold into its parent, warnings clear 5 minutes after the last shared write. Not built: Phase 3 (p3_1, p3_2 Ops Lounge), p4_2 burn-rate forecasting, and the File Attention Heatmap from section 4 (no milestone in section 5).

| Topic | Decision | Why |
|---|---|---|
| Engine runtime | Node.js TypeScript run directly by Node's type stripping (Node >= 23.6), no build step | findings.md allows Node or Go; this needs no compiler output and keeps `.ts` files as in section 6 |
| File watching | `fs.watch(recursive)` (FSEvents on macOS) plus a 2 s poll | No chokidar dependency. The poll finds new profiles and moves time-based states (holding, leaving the window) |
| Claude transcript path | `<profile>/projects/<project>/<sessionId>.jsonl`; subagents in `<sessionId>/subagents/agent-*.jsonl` (+ `.meta.json` for the role) | findings.md's `transcript*.jsonl` glob does not match Claude Code's real file names |
| agy transcript path | `brain/<conv>/.system_generated/logs/transcript.jsonl`, falling back to the documented `brain/<conv>/transcript.jsonl` | That is where the installed `agy` writes it. `transcript_full.jsonl` is not read (the compact one has every field used) |
| PID / live state | Claude Code's `<profile>/sessions/<pid>.json` (fields `pid`, `sessionId`, `status` only; `*.key` files are never opened). Dead pid = `aborted`, `idle` = `landed`, `busy` after the turn = `cruising` | The only live process signal on disk; no `ps` scraping |
| Holding detection | `AskUserQuestion`/`ExitPlanMode` pending, a live status containing wait/input/permission, a permission prompt reported by the hooks and not answered yet, an agy `WAIT*` status, or (agy only) a tool call with no result and no new transcript line for 60 s | Transcripts have no "awaiting approval" entry, so Claude permission prompts need `tracon hooks install`. agy has no hook, so a long agy build also shows as holding after 60 s |
| Fuel | input = `input_tokens + cache_creation_input_tokens`; cache reads excluded; one API response counted once (keyed by message id); burn = tokens in the last 5 min / 5 | Cache reads re-count the whole context every turn and would swamp the gauge |
| Cost | `costUsd` per flight and per account: every token at API prices (`src/prices.ts`), cache reads at their read price and cache writes at 1.25x (5 min) or 2x (1 h) input, fast mode 2x; an unknown model adds nothing | Unlike fuel, cache reads are billed, so cost counts them. On a subscription plan it is what the tokens are worth, not what you pay |
| `accountTier` | `TRACON_TIERS="BIZ=team_100,WORK=api_usage"` (profile suffix, `""` = `~/.claude`); unlisted Claude profiles are `pro_20`, agy is `gemini` | Plan tiers are not recorded anywhere on disk |
| `quotaPercentage` | From `TRACON_QUOTA` usage mirrors (5-hour window); unset otherwise, and the gauge shows `n/a` | Transcripts carry no quota; only a status line sees `rate_limits` |
| Callsign | `CL-<PROFILE>-<first 4 of session id>` (`CL-BIZ-CF5A`), `CL-<id4>` for `~/.claude`, `AGY-<id4>` | Unique per session, still short |
| Airspace | Sessions with a transcript line in the last 30 min (`TRACON_WINDOW_MIN`) or a live pid | Hundreds of old transcripts exist |
| Wire format | Every WebSocket message (and `GET /api/flights`) is `{"flights": FlightPacket[]}`, the whole airspace, sent on change. A packet keeps its `id` until its content changes | Clients learn when a flight leaves; reconnects need no replay |
| Server | One process on `127.0.0.1:4040`: `/ws`, `/api/flights`, and the built UI. Socket refuses non-localhost `Origin` | Any web page could otherwise read session paths and commands |
| Orchestration | `src/airspace.ts` (scan + tail + normalize, no network) sits between the modules of section 6 and `server.ts` | Testable end to end without sockets |
| Lint | `tsc --noEmit` on both packages (strict) is the lint step; no ESLint | No extra toolchain for a two-package repo |
| DAG data (p2_2) | Not in `FlightPacket`. Each `Flight` keeps a `TraceNode` list (types.ts): turn, tool and subagent nodes with start/end and tokens, served on demand at `GET /api/trace?flight=<callsign>`. Last 40 turns, up to 100 tool calls per turn; `Agent`/`Task` calls are never trimmed | Broadcasting every flight's history on each change would grow the socket traffic; the deck asks only for the flight it shows |
| DAG shape | A turn starts at a user prompt (or at agent work after a finished turn). Tools in one message fan out from the same parent; the next message hangs off the last of them. Turn tokens use the same per-response de-duplication as fuel | Mirrors how Claude Code and agy actually batch tool calls |
| Subagent edges | A Claude subagent attaches to the latest `Agent`/`Task` call before its first line, within that turn; else to the turn | Transcripts give no direct link; on this machine 377 of 379 subagents matched a spawning call |
| Durations | A node's end is clamped to its start | Some transcripts append lines stamped earlier than the line before |
| DAG layout | One column per turn, children stacked below; no layout library (no dagre/elk). Opens zoomed on the six most recent nodes | Turn sequence is linear, so a column layout is enough |
| Alerter (p2_3) | In the Flight Deck: WebAudio two-tone chime plus the browser `Notification` API (macOS Notification Center). Opt-in via the Holding alerts switch in the Settings menu (stored in `localStorage`), once per flight per 2 min, tab title shows the holding count | Audio and notifications both need a user gesture or permission in the browser; the engine stays a read-only observer with no `osascript` |

## 8. Partner App (built 2026-10-17)

A cross-platform partner app that lists held decisions and answers them from anywhere, so a long session at home keeps going while you are out. Chosen with the owner: build it in TRACON (one inbox for every profile) rather than per-session Remote Control, reach the Mac over Tailscale, and make the client the Flight Deck as an installable PWA.

**Spike (Claude Code 2.1.302, interactive sessions in a scratch project with project-level HTTP hooks):**

| Check | Result |
|---|---|
| AskUserQuestion answered by PreToolUse `allow` + `updatedInput.answers` | Works; multi-select as `"Cheese, Olives"`, shown as "User answered Claude's questions" |
| ExitPlanMode via PreToolUse | `allow` + `updatedInput` approves ("User approved Claude's plan"); `deny` + reason rejects, Claude revises and re-presents |
| PermissionRequest `allow` / `deny` | Works ("Allowed by PermissionRequest hook"); input has no `tool_use_id` |
| PermissionRequest for AskUserQuestion | Does not fire (only PreToolUse) |
| Does the terminal wait for the hook? | PreToolUse: yes, no dialog until the hook replies. PermissionRequest: **no**, the dialog shows at once and whichever answers first wins |
| Terminal answers first | Claude does **not** close the hook request; it stays open until the hook replies |
| Session killed | The hook request closes |
| Empty 200 reply, or engine down | The normal terminal dialog appears |
| `timeout: 3600` | Accepted |
| `claude -p` | No AskUserQuestion tool, so headless sessions have nothing to answer |

| Topic | Decision | Why |
|---|---|---|
| Mechanism | Two command hooks per profile (`tracon hooks install`): PreToolUse `AskUserQuestion\|ExitPlanMode` and PermissionRequest `*`, both running `<absolute tracon> hook <event>`, timeout 3600 s. `tracon hook` POSTs the hook body to the engine's Unix socket (1 s connect limit) and prints the reply; it gives up 15 s after the engine's last byte, and the engine sends a space every 5 s while it holds a prompt. Every failure = exit 0, no output (2026-11; HTTP hooks to `127.0.0.1:4040` before) | Engine down, stopped or wedged = normal prompt within 15 s, never an hour; no port another program can squat; no secret in `settings.json` |
| Away mode | Questions and plans are held only while away (`auto` = 3 min HID idle via `ioreg`, or pinned on/off). Becoming present releases them with an empty reply, so the terminal asks | They block the terminal while held; you must never be stuck at the desk |
| Permission holds | Always held (they race the terminal dialog). Released when the transcript shows the matching call (name + input) waiting and then no longer waiting; swept right after holding and on every poll | Claude does not cancel the hook when you answer at the terminal; the transcript is the only signal |
| Hold limit | Engine replies empty at 3500 s | Ahead of the 3600 s hook timeout, so the terminal always gets the prompt back |
| Listeners | `:4040` local (UI, API including `GET /api/hub` and `POST /api/hub/answer`; POSTs with a foreign Origin refused, and POSTs without the local secret since 2026-10-19). `:4041` remote (UI, API including `GET /api/hub` and `POST /api/hub/answer`, socket behind the device token), published by `tailscale serve`. Hub JSON responses set `cache-control: no-store`. `<state>/engine.sock` (dir 0700): `/hook/*` and `POST /api/away` (for `tracon away`, so the CLI never sends the secret over TCP); hooks never on a TCP port. A port already taken ends the engine with `port <p> is in use by another process` and exit 1; a live engine on the socket blocks a second one | A tailnet device must never be able to forge a hook reply; CSRF from websites on the Mac; a program squatting the port must not receive prompts; paired devices can read the hub and queue decision answers safely |
| Tokens | 32 random bytes per device, made by `tracon pair`; `~/.config/tracon/devices.json` keeps only id, name, SHA-256 hash and date, compared in constant time. `tracon devices revoke <id>` ends one device: HTTP at once, its live socket at the next refresh (2 s poll at most) and before any snapshot is sent, its push subscriptions (tagged with the device id) with it. `tracon pair --rotate` ends all. The old shared `token` file becomes the `shared` entry when the engine has started, never from `pair`: an older engine still running needs the file | A lost phone must not mean pairing everything again; a phone forgets its token on a 401, so the migration must not cause one |
| Local secret (2026-10-19) | 32 random bytes in `~/.config/tracon/secret` (0600), made on the engine's first start; every POST to `/hook/*` and local `/api/*` needs it in `x-tracon-secret`, compared in constant time. `tracon hook` and the CLI read the file, the deck gets it in a `<meta>` of the page served on the local port only. Rotated by `tracon secret rotate` and every `tracon hooks install` (2026-11; until then the hooks carried it in `settings.json`) | Any program on the Mac could otherwise approve a prompt or forge one with a blind POST; a program running as the user can still read the file |
| Engine writes | `state.ts` only, only `~/.config/tracon/{devices.json,token,secret,vapid.json,subscriptions.json,accounts.json,hub.json,hub-answers.jsonl}` and the socket `engine.sock` (made by the listener, a stale one removed by `State.freeSocket`); `check.sh`'s read-only guard exempts just that file | Still never writes `~/.claude*`, `~/.gemini`, or the hub folder (`hub.ts` is read-only); profile settings (`hooks.js`, `setup.js`) and `~/.zshrc` aliases (`accounts.js`) write with backups, and hub files (`hub.js`) write atomically via `.tmp` + rename |
| Push | `web-push` (VAPID + aes128gcm); new holds pushed only while away; 404/410 subscriptions dropped. Body: callsign plus one short line (first line of a question or plan, or the tool name for a permission) | Payload encrypted end to end through Apple/Google push |
| Client | Flight Deck + manifest + push-only service worker (no offline cache); pairing via `#pair=<token>` saved to localStorage | One codebase for iOS, Android, web, Linux, Windows, macOS |
| Wire format | Snapshot is now `{flights, accounts, decisions, away, hub}` (also `GET /api/hub` for `hub` alone); a flight with a held decision is `holding` for certain | Answered-elsewhere, released decisions, and updated hub items/queued answers sync across every device on the next message |
| TRACON Hub (`hub` / plugin) | Engine stays strictly read-only on the hub folder (`hub.ts` + `watchHubDir`); `POST /api/hub/answer` validates open `Decisions` items and appends `{id, answer, time, device}` to `~/.config/tracon/hub-answers.jsonl` (409 on duplicate). All hub writes (`OWNER_WORKS.md`, `AGENT_WORKS.md`, `LOG.md`, `projects.json`, `inbox.jsonl`), `<state>/hub-sync.lock`, LaunchAgents (`com.blackbird.tracon`, `com.blackbird.tracon.sync`), and `settings.json` edits (with `<state>/backups` pre-change backups) live in `tracon-cli` (`hub.js`, `mcp.js`, `setup.js`, `service.js`, `hooks.js`) and `plugin/` | Keeps the engine's read-only boundary (`check.sh`) intact, avoids concurrent markdown writes between the daemon and `/tracon:sync`, and keeps `tracon setup` reversible via backups |
| Not built | Answering agy prompts (view only), "always allow" rules, sending a new prompt to an idle session, store-packaged apps | agy approval format unverified; no hook can inject a prompt |
