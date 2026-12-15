# TRACON vs T3 Code: what to take, and whether to fork (2026-12-15)

A conversation with Claude about https://github.com/pingdotgg/t3code. It was read through the GitHub API (README, `docs/`, the file tree), not its source code.

## Question 1: what can we take from T3 Code?

**The main difference.** T3 Code (MIT, about 100k stars, active daily) starts and runs the agents itself, through its own server and one adapter per agent (Claude Code, Codex, OpenCode, Antigravity, any Agent Client Protocol (ACP) agent). It has web, desktop, iOS and Android clients. TRACON only watches the sessions you already run in terminals, reading `~/.claude*` without changing anything. Its pitch ("approve the next step from your phone") overlaps TRACON's phone-answer feature. TRACON's edge is what T3 Code doesn't do: watching existing terminal sessions without setup, multiple accounts and their quotas, file collisions, and the hub.

**Worth taking (best first):**

1. **"Holding" should come from a real signal, not a timer.** T3 Code's rule: a session's status comes from a real protocol signal, never a timer. TRACON guesses: `packages/avalokita-engine/src/normalizer.ts` (`state()`, `HOLD_AFTER_MS`) marks a session "holding" if a tool call gets no result and no new lines for 60s, so a long build looks the same. The `shortcut:` comment there says to upgrade once the runtime gives a permission-prompt signal; TRACON's hooks now give one. Make the hook event the source and keep the timer only for agy.
2. **A token per device, with revoke.** TRACON has one shared device token (`packages/avalokita-engine/src/state.ts`, `token()`); the only way to cut off a lost phone is to rotate it, which logs out every device. T3 Code gives each device its own session, a short approval code for new devices, a revoke list, and expiry after 30 days unused. A paired phone can approve permission prompts, so this is a security gap.
3. **Clear stale notifications.** `packages/tracon-ui/public/sw.js` shows push notifications with `requireInteraction`, so a prompt answered on the Mac still shows on the phone. A "resolved" push that closes the notification with the same `tag` would fix it. Not checked: whether the engine already sends one.
4. **Smaller payloads.** T3 Code keeps raw tool output out of snapshots and streams command output only while a row is open. TRACON's `/api/flights` was 50 KB at the time; fine on a LAN, worth trimming for the phone over Tailscale.
5. **A display option for the trace view:** show all / hide successful / hide all, with approvals and errors always visible.

**Already in TRACON:** the window-title status (`useHoldingAlerts.ts`), keeping accounts from sharing state (per-profile accounts), health checks that only read, Tailscale access.

**Not worth taking:** running the agents itself (undoes TRACON's read-only design), the Effect-based server, the paid relay (T3 Connect), Electron, ACP adapters (a protocol for driving agents), git worktree/PR buttons (`/tracon:do` already does this).

**Not checked:** how T3 Code's usage screen gets Claude quota numbers; worth comparing with `parseQuotaFiles`.

## Question 2: should TRACON pivot to a fork of T3 Code?

**Recommendation: no. Keep TRACON and make it work well next to T3 Code.**

Why not fork:

- **Size and pace.** 7 apps, about 40 packages, native iOS and Android apps, a relay service, an Effect-based server, daily commits. A solo fork drifts within weeks: either you spend your time merging their changes or you stop getting them. You'd be maintaining their product, not building yours.
- **It conflicts with TRACON's core design.** T3 Code's provider rules exclude reading an agent CLI's history or credentials from the shared adapter layer. Reading `~/.claude*` history is exactly what TRACON does.
- **You'd give up the advantage.** T3 Code only sees sessions it started. TRACON sees every session already running in terminals, across all Claude profiles plus agy.
- License and branding allow a fork (MIT, rebranded forks welcome). The cost is upkeep, not legal risk.

What to do instead:

1. **Be honest about the overlap.** Approving prompts from the phone is now T3 Code's main pitch, with native apps and push. Keep TRACON's version working, but stop treating it as the headline.
2. **Lean into what only TRACON does:** quota and spend across multiple accounts, file-collision warnings, the hub and owner lists, watching existing terminal sessions without setup.
3. **Work alongside it.** T3 Code's Claude driver probably runs the real Claude CLI or SDK, so its sessions likely land in `~/.claude*/projects` where TRACON sees them (unverified). If so, the pitch becomes "drive agents with whatever you like, including T3 Code; TRACON watches the whole fleet." Check: run one T3 Code thread and see if it shows on the radar (about 15 minutes).
4. **Optional:** upstream one small, contained feature to T3 Code (for example multi-account quota) for visibility with its audience.

**The one case where forking makes sense:** you'd rather drive agents through T3 Code day to day and TRACON's watch-only parts stop mattering. Then just use T3 Code and retire TRACON; still no fork needed. Test cheaply by using T3 Code for a week first.
