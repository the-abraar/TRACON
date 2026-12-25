# 📡 TRACON ATC

<div align="center">

```
  ████████╗██████╗  █████╗  ██████╗ ██████╗ ███╗   ██╗     █████╗ ████████╗ ██████╗
  ╚══██╔══╝██╔══██╗██╔══██╗██╔════╝██╔═══██╗████╗  ██║    ██╔══██╗╚══██╔══╝██╔════╝
     ██║   ██████╔╝███████║██║     ██║   ██║██╔██╗ ██║    ███████║   ██║   ██║     
     ██║   ██╔══██╗██╔══██║██║     ██║   ██║██║╚██╗██║    ██╔══██║   ██║   ██║     
     ██║   ██║  ██║██║  ██║╚██████╗╚██████╔╝██║ ╚████║    ██║  ██║   ██║   ╚██████╗
     ╚═╝   ╚═╝  ╚═╝╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚═╝  ╚═══╝    ╚═╝  ╚═╝   ╚═╝    ╚═════╝
```

### **Terminal Radar Approach Control for Autonomous AI Agent Fleets**
*Powered by the **Avalokita Telemetry Engine** — The Thousand-Eyed Observer.*

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Status: Phase 2](https://img.shields.io/badge/Status-Phase_2_(engine_%2B_radar_deck)-yellow.svg)](judge.md)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-black.svg)]()

</div>

---

## ⬇️ Download (macOS, no Node or git needed)

**[Download the latest beta (beta_0.3)](https://github.com/the-abraar/TRACON/releases/tag/beta_0.3)**: pick `tracon-macos-arm64.zip` for Apple Silicon (M1 and newer) or `tracon-macos-x64.zip` for Intel Macs. It is one self-contained file with the Flight Deck inside.

With [Homebrew](https://brew.sh) (no Gatekeeper warning, picks the right chip for you):

```bash
brew install the-abraar/tap/tracon && tracon
```

Without Homebrew, in Terminal (downloads, unzips and runs it):

```bash
curl -L "https://github.com/the-abraar/TRACON/releases/download/beta_0.3/tracon-macos-$(uname -m | sed s/x86_64/x64/).zip" -o tracon.zip && unzip -o tracon.zip && ./tracon
```

Downloaded in a browser instead? The build is not notarized by Apple yet, so macOS will say it can't verify it. Use the Homebrew command above instead: it checks the zip's sha256 and needs no Gatekeeper workaround. Releases after `beta_0.1` also ship a `SHA256SUMS` file and signed build provenance; see [SECURITY.md](SECURITY.md) to verify a download by hand.

`./tracon` opens the live radar right in your terminal (↑/↓ pick a flight, Enter shows its trace, `w` opens the browser Flight Deck, `q` quits). `./tracon start` runs the browser Flight Deck instead; `./tracon status` prints a one-shot snapshot. Beta: macOS only, Windows is untested.

---

## 🧭 Overview

**TRACON ATC** (short name: **Tracon**) is an ambient developer mission control system that transforms the chaotic, invisible execution of local AI coding agents into an intuitive, real-time radar control room.

Modern developers no longer run a single AI chat session. They operate **swarms**:
- Multiple Claude Code profiles (`claude-a` on a personal $20 Pro plan, `claude-b` on a $100 Team account, `claude-c` on pay-as-you-go API keys).
- Autonomous Google Antigravity (`agy`) swarms orchestrating parallel background subagents, sandbox tasks, and security reviewers.
- Multiple terminal tabs executing tool calls, file writes, and code inspections simultaneously.

Without radar, you are flying blind in unmonitored airspace. Agents sit idle for hours trapped in unseen confirmation prompts (`[y/n]`), file write collisions go unnoticed until git merge conflicts erupt, and token budgets burn invisibly.

**Tracon sweeps your laptop's airspace in real time, bringing tactical clarity and philosophical calm to agent orchestration.**

---

## 👁️ The Avalokita Telemetry Engine

At the core of Tracon sits the **Avalokita Engine**, named after *Avalokiteśvara* (Sanskrit: अवलोकित, *"The Thousand-Eyed Observer"* who watches across all realms simultaneously with unwavering attention).

```
                      ┌──────────────────────────────────────┐
                      │       AVALOKITA TELEMETRY ENGINE     │
                      │     "The Thousand-Eyed Observer"     │
                      └──────────────────┬───────────────────┘
                                         │
        ┌────────────────────────────────┼────────────────────────────────┐
        ▼                                ▼                                ▼
  [ Eye 001..099 ]                 [ Eye 100..199 ]                 [ Eye 200..999 ]
 Claude Multi-Profile             Antigravity (`agy`)               System Process
   Directory Watcher                Brain Transcripts                 Radar & Locks
 (~/.claude*, custom dirs)        (~/.gemini/antigravity-cli)       (PIDs, FSEvents)
```

The Avalokita Engine is a small read-only background process that:
1. **Watches**: Tails every Claude Code profile's session transcripts (`~/.claude*/projects/**/*.jsonl`), Claude Code's live-session pid files, and Antigravity brain transcripts, through FSEvents plus a 2-second poll. It never writes to those directories and needs no changes to your CLI tools.
2. **Normalizes**: Converts Claude Code and Antigravity events into one `FlightPacket` per session (schema in PLAN.md section 3.3).
3. **Broadcasts**: Pushes the whole airspace as `{"flights": FlightPacket[], "accounts": Account[], "decisions": Decision[], "away": {...}, "hub": HubSnapshot}` over `ws://127.0.0.1:4040/ws` whenever it changes, and serves the same snapshot at `GET /api/flights` (plus `GET /api/hub` for the hub snapshot alone).
4. **Traces**: Keeps a bounded execution DAG per flight (the last 40 turns, up to 100 tool calls each) and serves it on demand at `GET /api/trace?flight=<callsign>` as `{"nodes": TraceNode[]}` (schema in `packages/avalokita-engine/src/types.ts`).
5. **Holds decisions** (opt-in, `tracon hooks install`): Claude Code's command hooks (`tracon hook`) send each question, plan approval and permission prompt to the engine, which holds it until a paired device answers or the terminal takes it back. See [Partner App](#-partner-app-answer-from-anywhere).

---

## 🛫 Aviation Metaphor & Core Concepts

Tracon maps the chaos of multi-agent development directly to airport radar operations:

| Aviation Concept | Agent Equivalent in Tracon |
| :--- | :--- |
| **Aircraft (Flight)** | An active agent CLI session (e.g. `Flight CL-A`, `Flight CL-B`, `Flight AGY-01`). |
| **Transponder / Squawk Code** | The identity tag distinguishing accounts (e.g. `SQ-20` for Pro, `SQ-100` for Team, `SQ-MAX` for Max). |
| **Drones / Escort Craft** | Subagents spawned by a parent agent (e.g. an `agy` `research` subagent). |
| **Holding Pattern** ⚠️ | An agent blocked waiting for human input, approval, or bash confirmation (`y/n`). |
| **Fuel Gauge / Burn Rate** | Token usage velocity and pacing toward hourly/daily rate-limit exhaustion. |
| **Bingo Fuel Warning** 🚨 | Quota alert when an account approaches rate-limit ceiling (not built yet; today a card offers a handover past a set quota percentage). |
| **TCAS / Collision Alert** ⚡ | Warning triggered when two independent agents attempt to modify the same file or worktree. |
| **Touchdown / Landed** ✅ | The agent finished its turn and is idle. TRACON doesn't check whether the work succeeded. |

---

## 🎛️ Dual-Interface Experience (planned)

Built today: the fleet radar (one live card per session), the per-flight Execution DAG with latency and token badges, Holding Pattern alerts (chime plus system notification), TCAS file-collision warnings, a quota gauge fed by a status-line usage mirror (`TRACON_QUOTA`), the Partner App and the Hub tab. The File Attention Heatmap, Branch Cost diffs, the Ops Lounge and Bingo Fuel forecasting below are not built yet (see [judge.md](judge.md)).

Tracon features a dual-mode presentation layer suited for both deep technical analysis and ambient side-monitor awareness:

### Mode 1: The Vector Radar ("War Room")
*Inspired by high-tech air traffic control displays and Agent Flow.*
- **Live Flight Screen**: Real-time vector radar showing active agent nodes, subagent branches, and data flows.
- **Execution DAG**: Interactive pan/zoom tree tracing exact sequences of prompts, tool calls, and outputs.
- **Branch Cost Trees**: Click into any flight path to see exact duration, token cost, and tool payload diffs.
- **File Attention Heatmap**: 2D tree map of your workspace showing which files are being swept or modified by which agent.

### Mode 2: The Ops Lounge ("Pixel Office")
*Inspired by Pixel Agents and retro simulation games.*
- **Ambient Pixel Art**: A 16-bit retro flight operations room designed to sit on a side display.
- **Desk per Account**: `claude-a`, `claude-b`, and `agy` have dedicated radar consoles and distinctive character sprites.
- **Dynamic Action Sprites**: Characters type frantically during code generation, study charts during file search, and pace nervously during long tests.
- **Speech Bubbles & Audio Chimes**: Instant visual and acoustic cues the moment an aircraft enters a *Holding Pattern* (waiting for your input).

---

## 🏗️ Technical Architecture

Target architecture. Built today: scanner, tailer, normalizer, WebSocket/REST server, the fleet cards, the execution DAG, the holding alerter, the TCAS collision detector (`collision.ts`), the quota reader (`quota.ts`), and the TRACON Hub view and plugin integration. Not built: burn-rate forecasting and the Ops Lounge. Layout: `packages/avalokita-engine` (engine), `packages/tracon-ui` (Flight Deck, also the installable partner app), `packages/tracon-cli` (`tracon [tui] | setup | start | status | doctor | weekly | away | pair | hooks | secret | service | hub | mcp`), `plugin/` (Claude Code marketplace plugin).

```mermaid
flowchart TD
    subgraph Airspace ["Local Airspace (Your Mac)"]
        CA["claude-a (Personal $20/mo)<br>CLAUDE_CONFIG_DIR=~/.claude-a"]
        CB["claude-b (Team $100/mo)<br>CLAUDE_CONFIG_DIR=~/.claude-b"]
        CC["claude-c (API Tokens)<br>ANTHROPIC_API_KEY=..."]
        AGY["Antigravity CLI (agy)<br>~/.gemini/antigravity-cli/brain/"]
    end

    subgraph AvalokitaEngine ["Avalokita Telemetry Engine (Daemon)"]
        Scanner["Multi-Directory Scanner<br>(Glob ~/.claude*, agy brain)"]
        FSEvents["OS Event Tailer (fsevents)<br>(Zero-CPU JSONL Streaming)"]
        Collision["TCAS Collision Detector<br>(Cross-Session File Lock Monitor)"]
        Fuel["Fuel / Quota Calculator<br>(Token Velocity & Limit Pacing)"]
        Norm["Unified Telemetry Normalizer<br>(Standardized FlightPackets)"]
    end

    subgraph ServerLayer ["Tracon Server"]
        WS["WebSocket Server (:4040/ws)"]
        API["REST / State API (:4040/api)"]
    end

    subgraph VisualDeck ["Tracon Flight Deck (UI)"]
        RadarUI["📡 Vector Radar View<br>(DAG Execution Graph & Heatmaps)"]
        OfficeUI["🎮 Ops Lounge View<br>(Pixel Art Office & Subagent Sprites)"]
        Alerter["🔔 Smart ATC Alerter<br>(macOS Notifications & Audio Chimes)"]
    end

    CA --> Scanner
    CB --> Scanner
    CC --> Scanner
    AGY --> Scanner

    CA -.-> FSEvents
    CB -.-> FSEvents
    AGY -.-> FSEvents

    Scanner --> Collision
    FSEvents --> Norm
    Collision --> Norm
    Fuel --> Norm

    Norm --> WS
    Norm --> API

    WS --> RadarUI
    WS --> OfficeUI
    WS --> Alerter
```

---

## ⚡ Quick Start

Needs Node.js 23.6 or newer (the engine is TypeScript run by Node's type stripping). Not published to npm. The Homebrew formula above installs `beta_0.3` (`pair`, `hooks`, `away`, `doctor`, `service`, `weekly`, `setup`, `hub`, and `mcp`); to run or develop from source instead:

```bash
npm ci
npm start                                      # builds the UI, starts the engine on 127.0.0.1:4040, opens the Flight Deck
node packages/tracon-cli/bin/tracon.js         # terminal Flight Deck (TUI); reuses a running engine, else starts one
node packages/tracon-cli/bin/tracon.js status [--json]  # terminal or JSON snapshot from a running engine
node packages/tracon-cli/bin/tracon.js away on|off|auto  # who answers held prompts (see Partner App)
scripts/build-binary.sh                        # standalone macOS binaries + SHA256SUMS into release/ (needs bun)
scripts/check.sh                               # typecheck, read-only guard, tests, UI build (--fast: skip tests and build)
```

`npm start` keeps running in the foreground; stop it with Ctrl-C. `tracon start` opens the browser with `open` on macOS and `xdg-open` on Linux; `--no-open` skips it.

**`tracon` on PATH**: `cd packages/tracon-cli && npm link` puts a `tracon` command (a symlink to this checkout) in npm's global bin, so `tracon status` works from any directory. `npm unlink -g tracon-cli` removes it.

**`tracon weekly [--days 7] [--log path/to/LOG.md] [--skip DIR]...`** prints a markdown report of the last N days of Claude sessions across every `~/.claude*` profile, per git repo (agent worktrees count as their repo): sessions, active time (gaps over 5 min count as idle), tool calls and files edited; the `agent/*` branches created in the window and every worktree left in `<repo>/.claude/worktrees/`, each with whether its branch is merged into the default branch (by ancestry, so squash merges show as unmerged). With `--log`, it lists branches the log never names and repos with edits but no log entry in the window. `--skip` leaves paths out (and runs no git there). It only reads, and prints no prompt text or tool input.

**`tracon doctor`** prints one `ok` / `warn` / `FAIL` line per check and exits 1 if anything failed (`warn` lines are optional, and so is phone access until you pair a device): both launchd agents (`com.blackbird.tracon` and `com.blackbird.tracon.sync`) and whether the engine plist's `TRACON_*` variables match your shell, the engine on both ports, its checkout against `origin/main` (as of your last `git fetch`), the TRACON hooks and `tracon@tracon` plugin status in every profile (old HTTP hooks, or a hook pointing at a path that no longer exists, fail), every other hook script (settings and enabled plugins) and MCP server command each profile runs (a missing one warns), the local secret, pairing, push subscriptions, the configured hub folder, Tailscale and its `serve` mapping, each profile's usage mirror age, and `TRACON_TIERS`. It only reads, and prints no secret, token or push endpoint.

**[TRACON Hub](#-hub-owner--agent-work-lists)**: a shared, plain-markdown work hub (`OWNER_WORKS.md`, `AGENT_WORKS.md`, `LOG.md`) wired into Claude Code via `tracon setup` and the `tracon@tracon` plugin (hooks, stdio MCP server, and `/tracon:*` skills) and surfaced in the Flight Deck's **HUB** tab. See [Hub (Owner & Agent Work Lists)](#-hub-owner--agent-work-lists) below for setup, lanes, commands, cadence costs, and privacy.

**Start at login** (macOS launchd; restarts the engine if it dies, and schedules periodic hub syncs). Run `npm run build -w tracon-ui` once (from source) so the engine has a Flight Deck to serve, then:

```bash
tracon service install     # writes and loads com.blackbird.tracon.plist (KeepAlive, RunAtLoad) and com.blackbird.tracon.sync.plist (StartInterval=300s, RunAtLoad=false); re-run after moving the checkout or node
tracon service status      # status and logs for both agents: ~/Library/Logs/tracon.log and ~/Library/Logs/tracon-sync.log
launchctl kickstart -k gui/$(id -u)/com.blackbird.tracon   # restart the engine after pulling new code
tracon service uninstall   # stop and remove both LaunchAgent plists
```

`tracon service install --dry-run` prints both plists and the `launchctl` commands without running them. The `TRACON_*` variables set in the installing shell (`TRACON_PORT`, `TRACON_REMOTE_PORT`, `TRACON_STATE`, `TRACON_HUB`, ...) go into both plists' `EnvironmentVariables` (the sync plist also keeps `PATH` and `CLAUDE_CONFIG_DIR`), so set them before you install. Stop a hand-started engine first, or the launchd one can't bind the port: it logs `port 4040 is in use by another process (lsof -iTCP:4040)`, exits, and launchd retries every 10 s until the port is free.

### Using the Flight Deck

- **Fleet bar**: flights on the radar, how many are airborne or holding, and the total burn rate.
- **Flight cards**: one per session active in the last 30 minutes (or with a live pid): callsign, squawk (plan), state, the tool in flight, subagents, burn rate and token totals. A holding flight pulses amber: a question or plan is waiting, or the hooks (`tracon hooks install`, see [Partner App](#-partner-app-answer-from-anywhere)) reported a permission prompt nobody has answered. Without the hooks, a Claude permission prompt doesn't show as holding. A permission you allow at the terminal reads as holding until that call finishes. Antigravity has no hook, so there a tool call silent for 60 s counts as holding, long builds included.
- **VIEW DAG**: opens that flight's execution DAG above the cards. Each turn is a column (turns chain left to right); its tool calls hang below in order, parallel calls fan out from the same parent, and Claude subagents hang off the `Agent`/`Task` call that spawned them. Badges show latency (or `running`) and tokens per turn and subagent. Pan, zoom and the minimap reach older turns; hover a node for its full path or command. The DAG refreshes whenever the engine sends a new packet for that flight.
- **Holding alerts** (left rail, Settings menu): off by default. Switch it on once to allow the chime and notifications (the browser asks for notification permission). From then on, a flight that enters holding plays a two-tone chime and shows a system notification, at most once per flight every 2 minutes. The tab title always shows the holding count, e.g. `(1) HOLDING · TRACON ATC`. Alerts need the Flight Deck tab open (it can be in the background); after a reload, the chime starts working again on your first click on the page.

Optional environment variables:
- `TRACON_TIERS="BIZ=team_100,WORK=api_usage"`: the plan behind each Claude profile (suffix of `~/.claude-<suffix>`; `""` is `~/.claude`): `pro_20`, `team_100`, `max`, `api_usage` or `gemini`. Unlisted profiles show as `pro_20`; `tracon doctor` flags a value that isn't one of these (the engine ignores it).
- `TRACON_QUOTA="HAT=/path/usage-hat.md"`: a usage mirror per profile, in the format `~/.claude-hat/statusline-usage.py` writes. The card's QUOTA gauge shows its 5-hour percentage until that window resets, and the deck's left accounts rail lists every profile with its 5-hour and weekly percentages and reset times; profiles without a mirror stay `n/a`. TRACON only reads the file.

**The deck's left rail** has two menus. The main screen stays minimal: the header is the logo, the engine pill and four stats.
- **Accounts**: every Claude profile (`~/.claude-*`) and Antigravity account (`~/.agy-*` homes, plus `~/.gemini`) with its quota (Claude only; agy has no quota source) and tokens in the window. **Add account** creates `~/.claude-NAME` or `~/.agy-NAME` and appends the alias to `~/.zshrc` (backed up first), as you would by hand; run the alias once to log in. **REMOVE** on a card removes the alias and hides the account but keeps the folder (login, history, memory); the dialog also shows copyable backup and delete commands, or deletes the folder after you type the account name. Accounts change only from the Mac's own listener, never through a paired device. The writes live in `packages/tracon-cli/src/accounts.js`; hidden accounts are listed in `~/.config/tracon/accounts.json`.
- **Settings**: Holding alerts, Phone push, Light theme, Handover offer (with the quota percentage it starts from, default 95%), who answers held prompts (AUTO / AWAY / AT DESK) with the live away status, and phone pairing help. Deck-only choices are kept in this browser's `localStorage`.

**Handover**: when a session's 5-hour quota passes the threshold, its card offers "OUT OF TOKENS? HAND OVER". It copies a markdown brief (working directory, state and tool in flight, recent turns, transcript path, the Claude memory folder and its `MEMORY.md` index) to paste into a new session or another agent. The same text is `GET /api/handover?flight=<callsign>`. It needs a quota reading, so only profiles with a `TRACON_QUOTA` mirror get the button.
- `TRACON_WINDOW_MIN=30`: how long after its last transcript line a session stays on the radar.
- `TRACON_PORT=4040` (also read by `tracon status`), and `CLAUDE_CONFIG_DIR` (also scanned).
- `TRACON_REMOTE_PORT=4041`: the listener `tailscale serve` publishes to paired devices. It answers only requests whose `Host` is loopback or a `*.ts.net` name; `TRACON_REMOTE_HOST=deck.example,other.example` replaces the `*.ts.net` rule if you put another front end before it. `TRACON_STATE=~/.config/tracon`: the paired devices (`devices.json`, token hashes only), the local secret, web-push keys, subscribed devices, hidden accounts (`accounts.json`), hub pointer (`hub.json`), queued hub answers (`hub-answers.jsonl`), periodic sync lock (`hub-sync.lock`), settings backups and the hooks' socket `engine.sock`. Set it before `tracon hooks install` or `tracon setup`, which pin a non-default one. Keep the path short: on macOS `<TRACON_STATE>/engine.sock` must stay under 104 bytes, or the engine won't start. Set `TRACON_HUB` to override the hub directory stored in `<TRACON_STATE>/hub.json`.

For UI work, `npm run dev:ui` serves the deck through Vite and proxies to a running engine.

### CLI output & exit codes

`tracon status --json` and `tracon hub list --json` print structured JSON to stdout for scripts and agents (`--json` errors go to stderr as `{"error": "...", "code": N}`). Every `tracon` subcommand uses a fixed exit code:

| Exit code | Meaning |
|---|---|
| `0` | Ok |
| `1` | Other error |
| `2` | Usage error (unknown command, bad flags, or invalid arguments) |
| `3` | Not found (no hub configured, missing folder, or unknown item) |
| `4` | Wrong state (engine not running, non-interactive terminal, or prerequisite missing) |
| `5` | Refused by a rule (deny rule or policy refusal) |

### Example Terminal Status Output (`tracon status`, illustrative values)

```
TRACON ATC | FLIGHTS: 3 | HOLDING: 1
SQUAWK   CALLSIGN         RUNTIME      STATE           CURRENT TOOL               TOKENS (BURN/MIN)
SQ-100   CL-BIZ-CF5A      claude-code  TOOL_EXECUTING  Bash                       60.6k (11.8k)
SQ-20    CL-GRR-0F3E      claude-code  HOLDING         Edit                       36.2k (407)
SQ-AGY   AGY-37AC         antigravity  LANDED          -                          89.2k (0)
HOLDING: CL-GRR-0F3E in /Users/you/project is waiting on you.
```

---

## 📱 Partner App (answer from anywhere)

Leave long sessions running on the Mac at home, and answer them from your phone, a work laptop or any browser. The Flight Deck installs as an app (PWA) on iOS, Android, Windows, Linux and macOS, lists every held decision across all Claude profiles, and sends what you pick back to the waiting session, which carries on.

**What can be answered**: `AskUserQuestion` (options, multi-select and your own "Other" text), plan approval (`ExitPlanMode`: approve, or reject with feedback) and tool permission prompts (allow, or deny with a reason). A permission card shows the command or file, where a `Grep` or `Glob` searches, every other input field as `key: value`, and a red "Runs outside the sandbox" line for a Bash call with `dangerouslyDisableSandbox`; `tracon status` shows the search path and the sandbox flag too, and strips terminal control characters from anything an agent wrote. Antigravity sessions still show as holding but can only be answered at the Mac.

**Who answers: away mode.** Questions and plans block the terminal while the engine holds them, so they are held only while you are *away*:
- `AUTO` (default): away after 3 minutes without keyboard or mouse input on the Mac. Touch the Mac and every held question or plan goes back to its terminal dialog.
- `AWAY` / `AT DESK`: pin it (`tracon away on|off|auto`, or the "Who answers prompts" group in the left rail's Settings menu).

Permission prompts are listed whether you are away or not (except those a rule you wrote in `<TRACON_STATE>/rules.json` denies or leaves to the terminal): Claude Code shows its own dialog at the same time, and whichever answers first wins. Each one is pushed to your devices only while you are away. If the engine is not running, every prompt behaves exactly as without TRACON. If it is running but stops answering (stopped with Ctrl-Z, a debugger, a wedged process), `tracon hook` gives up 15 s after the engine's last byte (it sends a space every 5 s while it holds a prompt) and the terminal dialog appears.

**Setup** (once):
1. Install [Tailscale](https://tailscale.com/download) on the Mac and on each device, signed in to the same tailnet. Nothing is exposed to the internet.
2. `tracon start` (keep it running; keep the Mac awake, e.g. with [Caffeinate-my-mac](https://github.com/the-abraar/Caffeinate-my-mac)).
3. `tracon hooks install`: adds two command hooks (`tracon hook pre-tool-use` and `tracon hook permission-request`, with the absolute path of this `tracon`) to every profile's `settings.json` (backups go to `~/.config/tracon/backups`), and rotates the local secret. New sessions use them; `tracon hooks uninstall` removes exactly those two. **Installed hooks before 2026-11? Run `tracon hooks install` again** (and re-run it after moving the checkout or node): the old HTTP hooks to `127.0.0.1:4040/hook/*` get a 404 now, so every prompt stays at the terminal until you do. Installing removes the old ones.
4. `tracon pair`: prints the `tailscale serve` line to run once, then a link and QR code for one device. Run it again for each other device; `--name "work laptop"` labels it in `tracon devices list`. Open the link:
   - **iPhone/iPad**: Safari > Share > Add to Home Screen, then open TRACON from the Home Screen and paste the link into its pair form: the Home Screen app has its own storage, so opening the link in Safari doesn't pair it. Copy the link from the terminal, not from Safari, which drops the token from the address. Then turn on Phone push in the Settings menu (web push on iOS works only from the Home Screen app).
   - **Android, Windows, Linux, macOS**: open the link in Chrome or Edge, Install app, then turn on Phone push in the Settings menu.

**Security**: the hooks are served only on a Unix socket, `~/.config/tracon/engine.sock`, in a directory only your user can open (mode 0700); neither TCP port serves `/hook/*`, so a program that grabs port 4040 first gets no prompts and no secret. `tracon away` also talks to the engine over that socket, never TCP; with no engine on it, it says so and exits 4. Every hook call and every state-changing request to the local port (answers, away mode, push sign-up) must carry a random local secret kept in `~/.config/tracon/secret` (mode 0600): `tracon hook` and the CLI read that file, and the Flight Deck gets it in the page the engine serves, so a website or a stray script can't approve a prompt with a blind POST. No secret is written into `settings.json`. `tracon secret rotate` makes a new one (so does every `tracon hooks install`); reload open Flight Deck pages afterwards. The live socket (`/ws`) needs the secret too, sent as a WebSocket subprotocol, so a page served by another local server (a dev server, a notebook) can't read your sessions, and the deck's page is served with `Cache-Control: no-store`. It does not stop a program running as your own user, which can read that file or load the deck. The remote port (`127.0.0.1:4041`, published by `tailscale serve` with HTTPS on your tailnet only) needs a device token from `tracon pair` on every request (the deck sends it as a header, and as a subprotocol on the socket, never in a URL). Each `tracon pair` makes a new token for one device and stores only its SHA-256 hash in `~/.config/tracon/devices.json`, so a link can't be shown twice. Anyone with a pairing link can approve commands on your Mac: keep it private. Lost a phone or a link? `tracon devices list`, then `tracon devices revoke <id>`: its token is refused at once, its open socket is cut within about 2 seconds and its pushes stop, while the other devices stay paired. `tracon pair --rotate` signs out every device and stops all pushes (a device you pair again gets pushes again once it opens the app). Web pushes are encrypted end to end, but they show on lock screens, so they carry only the callsign and one short line: the first line of a question or of a plan, or the tool's name for a permission prompt (never the command or tool input), plus `(outside sandbox)` when the call asks to skip the sandbox and the path a `Read`, `Grep` or `Glob` would read.

**Paired before each device had its own token?** Those devices shared one token and stay paired: the first start of the new engine replaces the `token` file with its hash, listed as `shared` in `tracon devices list`. To give each its own token, restart the engine and run `tracon pair` once per device, then:

1. In a browser, or an app installed from Chrome or Edge, open the device's new link. It replaces the old token.
2. For an iPhone or iPad Home Screen app, keep the new link for step 4. The app shows its pair form only once its old token is refused.
3. `tracon devices revoke shared`. This also stops pushes to every device that hasn't sent its new token yet, and to the deck on the Mac until you next open it.
4. Open TRACON from the Home Screen and paste the link into the pair form. Its pushes start again after that. If you lost the link, run `tracon pair` again.

Going back to an older engine after that first start unpairs every device.

Who can do what (the trust model):

| Who | Can read your sessions and held prompts? | Can answer a prompt? |
|---|---|---|
| A paired device (phone, tablet, laptop on your tailnet) | Yes, with its own device token | Yes: that is the point. `tracon devices revoke <id>` cuts off one device, `tracon pair --rotate` every device |
| A website you visit | No: Host and Origin checks, no CORS, and the deck can't be framed | No |
| Another user account on the Mac | Yes: `127.0.0.1` is shared by every account on the Mac, though the secret file and `settings.json` are mode 0600 | Yes, through the deck. TRACON assumes a Mac with one user |
| A program running as your own user (another agent's shell, an install script) | Yes | Yes: it can read the secret like you can. TRACON trusts your user account, as Claude Code's own `settings.json` does |

The local secret lives in two places: `~/.config/tracon/secret` and the deck page served on `127.0.0.1:4040`. Hooks installed before 2026-11 wrote it into each profile's `settings.json` (and so into the settings backups in `~/.config/tracon/backups`), readable by other users: run `tracon hooks install` again. It removes the secret from `settings.json`, makes the file 0600 and rotates the secret, so the copies in old backups stop working.

---

## 🗂️ Hub (Owner & Agent Work Lists)

**TRACON Hub** is a plain-markdown git folder that you and your Claude Code agents share across repositories, wired up by the `tracon@tracon` Claude Code plugin and surfaced in the Flight Deck's **HUB** tab.

### Install

- **Homebrew + one-step setup (macOS):**
  ```bash
  brew install the-abraar/tap/tracon && tracon setup
  ```
- **From source:**
  ```bash
  npm ci && npm run build -w tracon-ui
  node packages/tracon-cli/bin/tracon.js setup [--dry-run]
  ```
- **Plugin only:** it needs the `tracon` command, so run `brew install the-abraar/tap/tracon` first, then inside Claude Code:
  ```text
  /plugin install tracon --marketplace the-abraar/TRACON
  ```

`tracon setup` discovers every Claude Code profile under `~/.claude`, `~/.claude-*`, and `CLAUDE_CONFIG_DIR` that has a `projects/` directory and configures:
1. **Plugin (`tracon@tracon`):** backs up any existing `settings.json` to `<TRACON_STATE>/backups` (default `~/.config/tracon/backups`), adds the marketplace (`TRACON_MARKETPLACE`, else the local checkout when `.claude-plugin/marketplace.json` is present, else `the-abraar/TRACON`), and installs `tracon@tracon` (`--scope user -y`, pinning `tracon_bin` plus `tracon_entry` / `tracon_state` when needed) so hooks and MCP tools run without depending on interactive shell `PATH`.
2. **Held-prompt hooks:** rotates `<TRACON_STATE>/secret` and installs `PreToolUse` and `PermissionRequest` command hooks into each profile's `settings.json` (with pre-change backups).
3. **macOS LaunchAgents:** installs and loads both `com.blackbird.tracon` (engine daemon) and `com.blackbird.tracon.sync` (periodic due hub sync).

After installing, run `/tracon:setup` in Claude Code to initialize your hub folder (default `~/tracon-hub`), then run `tracon doctor`: no line should say `FAIL`. `warn` lines are optional; without a paired phone, the pairing, push and Tailscale lines only warn.

### Lanes & markdown format

Your hub lives in a plain-markdown git repository (default `~/tracon-hub`, recorded in `<TRACON_STATE>/hub.json` and overridable with `TRACON_HUB`):

- `OWNER_WORKS.md` — human-only actions in four lanes: `Urgent`, `Decisions`, `Setup`, `Review`.
- `AGENT_WORKS.md` — agent work in four lanes: `Ready`, `Needs go`, `Together`, `Waiting on owner`.
- `LOG.md` — done items grouped under `## YYYY-MM-DD` headings, newest day first.
- `projects.json` — registered project directories, sync cadences, and `lastSync` / `lastHead` checkpoints.
- `inbox.jsonl` — lightweight session-exit metadata captured for registered projects.
- `messages.jsonl` — agent-to-agent messages, append-only, written on the first `hub_post`.

Each open item is one markdown line under a `## <Lane>` heading:

```markdown
- [ ] `fix-checkout-vat` **Fix VAT rounding on checkout** (billing-site, due 2026-12-20, urgent): invoice total differs by 1 cent
```

General syntax: ``- [ ] `id` **Title** (project, due YYYY-MM-DD, urgent): detail`` (`project`, `due YYYY-MM-DD`, `urgent`, and `: detail` are optional).

In the Flight Deck and Partner App, switch to the **HUB** tab in the header bar (badged with the count of urgent items and unanswered decisions):
- **Projects strip:** shows each registered project's cadence, pending captured-session count, and last sync time.
- **Urgent view:** aggregates open items in the `Urgent` lane, items flagged `urgent`, or items due within 3 days (including overdue items).
- **Decisions view:** merges live held Claude Code prompts (`LIVE · HELD PROMPT`, answered via `POST /api/answer`) with queued markdown decisions from `OWNER_WORKS.md`'s `Decisions` lane (`QUEUED · FROM FILE`).
- **Queued UI answers (`GET /api/hub`, `POST /api/hub/answer`):** the Avalokita Engine only reads the hub folder (`GET /api/hub` and the `hub` field in `/api/flights` and `/ws`). Answering a `Decisions` item in the local Flight Deck or a paired Tailscale device sends `POST /api/hub/answer` and appends `{id, answer, time, device}` to `~/.config/tracon/hub-answers.jsonl` (`0600`) without writing to your markdown files; `/tracon:sync` reads queued answers via `hub_inbox` and applies them on the next sync.

### Commands

**Claude Code plugin commands:**
- `/tracon:setup` — initialize or connect the hub folder (`tracon hub init`), explain lanes and cadences, and verify with `tracon doctor`.
- `/tracon:housekeeping` — register the current repo (`hub_register`), ask sync cadence once (`manual` default), inspect read-only, and seed initial items via `hub_add`.
- `/tracon:sync [project]` — apply queued UI answers first, reconcile captured sessions and git commits/tags into the hub lists via `hub_update` and `hub_add`, then checkpoint with `hub_mark_synced`.
- `/tracon:do [id]` — execute an item (highest-priority `Ready` item when `id` is omitted) in an isolated `.claude/worktrees/<id>` worktree on branch `agent/<id>`, run `./scripts/check.sh` or the repo's test/lint suite, commit locally (never pushes or merges), and update the hub (`Review`, `Waiting on owner`, or `done: true`).

**CLI commands:**
- `tracon setup [--dry-run]` — install the `tracon@tracon` plugin, held-prompt hooks, and macOS LaunchAgents across discovered profiles.
- `tracon hub init [DIR]` — initialize a hub folder (default `~/tracon-hub`) and store its path in `<TRACON_STATE>/hub.json`.
- `tracon hub register [DIR] [--cadence manual|exit|daily|weekly] [--name N]` — register a project folder (default current directory) and set its sync cadence.
- `tracon hub list [--json]` — print open items grouped by lane (or JSON with `--json`).
- `tracon hub sync --due [--dry-run]` — run headless `/tracon:sync` for registered projects whose cadence is due.
- `tracon mcp` — serve hub tools (`hub_list`, `hub_add`, `hub_update`, `hub_register`, `hub_inbox`, `hub_mark_synced`, `hub_post`, `hub_wait`) over stdio JSON-RPC for the plugin.
- `tracon service install|status|uninstall [--dry-run]` — install, inspect, or remove `com.blackbird.tracon` and `com.blackbird.tracon.sync` on macOS.
- `tracon doctor` — run read-only diagnostics across LaunchAgents, engine listeners, checkout, hooks, plugin install, secrets, pairing, push, hub folder, Tailscale, usage mirrors, and tiers.

### Cadence & token cost

Each registered project uses one of four sync cadences: `manual` (default), `exit`, `daily`, or `weekly`.

- **Zero-token hooks:** `SessionEnd` capture (`tracon hub capture`) and `SessionStart` nudges (`tracon hub nudge`) run locally in Node/shell and cost **0 tokens** (no model call).
- **Automatic cadences (`exit`, `daily`, `weekly`) spend your tokens:** on macOS, `com.blackbird.tracon.sync` runs `tracon hub sync --due` every 5 minutes (`300` seconds). When a project is due (`exit` with unsynced `inbox.jsonl` events, or `daily` / `weekly` after 24 hours / 7 days with pending events, commits since `lastHead`, or queued UI answers), `tracon hub sync --due` acquires `~/.config/tracon/hub-sync.lock` (under `<TRACON_STATE>`) and launches headless Claude Code:
  ```text
  claude -p "/tracon:sync <project>" --no-session-persistence --tools Bash --permission-mode dontAsk --allowedTools ... --disallowedTools ...
  ```
  Headless sync is restricted via `--tools Bash --permission-mode dontAsk --allowedTools` and `--disallowedTools` to TRACON's MCP tools (`mcp__plugin_tracon_tracon__*`, without `hub_post` and `hub_wait`) and read-only `git` commands (`status`, `log`, `show`, `diff`, `tag`, `branch`, `rev-parse`, while blocking `commit`, `push`, `-c`, `--output`, `--ext-diff`, `--no-index`, `--git-dir`, and `--work-tree`), with `TRACON_HUB_SYNCING=1` set so the sync's own `SessionEnd` does not re-dirty `inbox.jsonl`. Because it launches `claude -p`, each automatic sync **spends your tokens**; keep `manual` when you only want `/tracon:sync` on demand.

### Privacy

- **What `tracon hub capture` (`SessionEnd`) records:** `{time, project, session, cwd, branch, head}` appended to `inbox.jsonl`, **only** when `cwd` is inside a project registered in `projects.json`.
- **What capture never records:** prompt text, assistant replies, thinking traces, tool inputs or outputs, file contents, or any activity in unregistered repositories.
- **What `hub_post` stores:** `{id, time, from, text}`, exactly as the agent wrote it, in plain text in the hub's `messages.jsonl` (`0600`). Add that file to the hub's `.gitignore` if you push the hub anywhere.

---

## 🗺️ Project Roadmap

- [x] **Phase 0: Research & Synthesis** — Benchmark against existing visualizers (`agent-flow`, `pixel-agents`, `aiwatch`, `Session-Character-Visualizer`, `mcpmarket`).
- [x] **Phase 1: Avalokita Engine MVP**
  - [x] Multi-account directory scanner (`~/.claude*`, `CLAUDE_CONFIG_DIR`).
  - [x] Antigravity brain transcript reader (`~/.gemini/antigravity-cli/brain/`).
  - [x] Unified WebSocket telemetry server (`ws://127.0.0.1:4040/ws`).
- [x] **Phase 2: The Tactical Radar Deck (Web UI)**
  - [x] Live session cards with account badges and burn meters (the quota gauge needs a `TRACON_QUOTA` usage mirror, else it shows `n/a`).
  - [x] Interactive execution DAG using `@xyflow/react` (turns, tools, subagents; latency and token badges).
  - [x] Instant Holding Pattern alerts (WebAudio chime + browser notification, which macOS shows in Notification Center).
- [ ] **Phase 3: The Ops Lounge (Pixel Office)**
  - [ ] PixiJS-powered 16-bit retro radar room.
  - [ ] Real-time character animations matching active tools (reading, writing, shell).
  - [ ] Subagents orbiting parent flight consoles.
- [x] **Partner App**: installable PWA that answers held questions, plan approvals and permission prompts from any device over Tailscale, with web push.
- [ ] **Phase 4: Advanced Airspace Safety**
  - [x] TCAS file conflict detector: two sessions writing the same file within 5 minutes get a red card and a `TCAS:` line in `tracon status` (a subagent's writes count as its parent's).
  - [ ] Rate-limit trajectory predictions for $20 Pro vs $100 Team accounts.

---

## 🙏 Inspirations & Acknowledgments

A respectful nod of appreciation to the pioneering tools and creators who explored early agent visualization:
- **[Agent Flow](https://github.com/patoles/agent-flow)** by `@patoles`
- **[Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents)** by `@pablodelucca`
- **[aiwatch / Subagent Viewer](https://github.com/nyanko3141592/subagent-viewer)** by `@nyanko3141592`
- **[Session Character Visualizer](https://github.com/Caffa/Session-Character-Visualizer)** by `@Caffa`
- **[Visualizing Subagents](https://mcpmarket.com/tools/skills/visualizing-subagents)** by `@WarrenZhu050413`

> [!NOTE]
> **Independent Implementation Note**: None of the code from the above projects was copied or used in TRACON. TRACON and the Avalokita Engine were architected and implemented from the ground up after personally using these tools and finding that none of them met the needs of modern multi-account, multi-runtime workflows (juggling multiple concurrent Claude profiles like `claude-a`, `claude-b`, and `claude-c` alongside Google Antigravity swarms). Their innovative ideas served as an inspiring spark for what was missing in the ecosystem.

---

## 📜 Philosophy

> *"To watch without interfering is the beginning of wisdom. To guide without controlling is the art of flight control."*

TRACON ATC merges the precision and safety-critical discipline of aerospace engineering with the ancient, unblinking mindfulness of Avalokiteśvara. It exists so developers can orchestrate massive fleets of autonomous agents with absolute confidence, joy, and peace of mind.

---

## 📄 License

Apache License 2.0 © 2026 TRACON ATC Contributors. See [LICENSE](LICENSE).
