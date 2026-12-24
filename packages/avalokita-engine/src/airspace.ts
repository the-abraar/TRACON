import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { COLLISION_WINDOW_MS, findCollisions, type FileWrite } from "./collision.ts";
import { Flight, type LiveInfo } from "./normalizer.ts";
import { enrichAccounts, parseQuotaFiles, readQuota, readUsage } from "./quota.ts";
import { parseAgyLine } from "./parsers/agy.ts";
import { parseClaudeLine } from "./parsers/claude.ts";
import { agyHomes, agyTasks, agyTranscripts } from "./scanners/agy.ts";
import { claudeCallsign, claudeLiveSessions, claudeProfiles, claudeTranscripts, subagentRole, type Transcript } from "./scanners/claude.ts";
import { Tailer } from "./tailers/tailer.ts";
import type { Account, AccountTier, FlightPacket, ParsedEvent, TraceNode } from "./types.ts";

/** JSON with object keys sorted, so equal inputs compare equal whatever their key order. */
const canon = (v: unknown) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

export const TIERS = new Set<AccountTier>(["pro_20", "team_100", "max", "api_usage", "gemini"]);

/** TRACON_TIERS="BIZ=team_100,WORK=api_usage" maps a profile suffix to its plan; "" is ~/.claude. Unlisted profiles are pro_20. */
export function parseTiers(spec = ""): Map<string, AccountTier> {
  const m = new Map<string, AccountTier>();
  for (const pair of spec.split(",")) {
    const [k, v] = pair.split("=").map((s) => s.trim());
    if (v && TIERS.has(v as AccountTier)) m.set((k ?? "").toUpperCase(), v as AccountTier);
  }
  return m;
}

interface Tracked {
  t: Transcript;
  flight: Flight;
  parse: (line: string) => ParsedEvent | null;
  role: string;
  live?: LiveInfo;
  conv?: string;
  /** Claude profile suffix, for TRACON_QUOTA */
  profile?: string;
  /** Antigravity account suffix ("" for ~/.gemini) and the brain folder its conversations live in */
  agy?: string;
  brain?: string;
}

/** Scans every runtime's transcripts, tails the recent ones and turns each session into a FlightPacket. */
export class Airspace {
  private tracked = new Map<string, Tracked>();
  private warned = new Set<string>(); // transcripts that already logged a bad line
  private tailer = new Tailer();
  private prev = new Map<string, FlightPacket>();
  /** callsign -> transcript path, for trace lookups */
  private paths = new Map<string, string>();
  private home: string;
  private windowMs: number;
  private tiers: Map<string, AccountTier>;
  private quotaFiles: Map<string, string>;
  private env: NodeJS.ProcessEnv;
  /** accounts the user removed from the deck: "claude:GRR", "agy:SSH" */
  private hidden = new Set<string>();

  constructor(opts: { home: string; windowMs: number; tiers?: string; quota?: string; env?: NodeJS.ProcessEnv }) {
    this.home = opts.home;
    this.env = opts.env ?? process.env;
    this.windowMs = opts.windowMs;
    this.tiers = parseTiers(opts.tiers);
    this.quotaFiles = parseQuotaFiles(opts.quota);
  }

  /** Directories worth an fs.watch. */
  roots(): string[] {
    return [...claudeProfiles(this.home, this.env).flatMap((p) => [join(p.dir, "projects"), join(p.dir, "sessions")]), ...agyHomes(this.home).map((h) => h.brain)];
  }

  /** Stops showing these accounts ("claude:GRR", "agy:SSH") and forgets their sessions; nothing on disk is touched. */
  setHidden(keys: Iterable<string>): void {
    this.hidden = new Set(keys);
    for (const [path, e] of this.tracked) if (this.hidden.has(this.keyOf(e))) this.tracked.delete(path);
  }

  private keyOf = (e: Tracked) => (e.agy === undefined ? `claude:${e.profile ?? ""}` : `agy:${e.agy}`);
  private profiles = () => claudeProfiles(this.home, this.env).filter((p) => !this.hidden.has(`claude:${p.name}`));
  private agyAccounts = () => agyHomes(this.home).filter((h) => !this.hidden.has(`agy:${h.name}`) && (h.name !== "" || existsSync(h.brain)));

  /** `held`: callsigns whose hook reported a prompt nobody has answered; they are holding for certain unless the process died. */
  tick(now = Date.now(), held: ReadonlySet<string> = new Set()): FlightPacket[] {
    for (const p of this.profiles()) {
      const live = claudeLiveSessions(p.dir);
      const tier = this.tiers.get(p.name) ?? "pro_20";
      for (const t of claudeTranscripts(p.dir)) {
        const callsign = claudeCallsign(p.name, t.sessionId);
        this.consider(t, now, t.parentPath ? undefined : live.get(t.sessionId), () => ({
          t,
          flight: new Flight({ callsign, runtime: "claude-code", tier }),
          parse: (line) => parseClaudeLine(line, !!t.parentPath),
          role: t.parentPath ? subagentRole(t.path) : "main",
          profile: p.name,
        }));
      }
    }
    for (const h of this.agyAccounts()) {
      for (const t of agyTranscripts(h.brain)) {
        this.consider(t, now, undefined, () => ({
          t,
          flight: new Flight({ callsign: `AGY-${h.name ? h.name + "-" : ""}${t.sessionId.slice(0, 4).toUpperCase()}`, runtime: "antigravity", tier: "gemini" }),
          parse: parseAgyLine,
          role: "main",
          conv: t.sessionId,
          agy: h.name,
          brain: h.brain,
        }));
      }
    }

    // TCAS: a subagent's writes count as its parent's, then any file two flights wrote in the window is flagged
    const writes: FileWrite[] = [];
    for (const [path, e] of this.tracked) {
      const owner = this.tracked.get(e.t.parentPath ?? path) ?? e;
      for (const w of e.flight.writes(now - COLLISION_WINDOW_MS)) writes.push({ callsign: owner.flight.meta.callsign, ...w });
    }
    const collisions = findCollisions(writes, now);
    const quota = new Map<string, number | undefined>(); // one read per usage file per tick

    const packets: FlightPacket[] = [];
    for (const [path, e] of this.tracked) {
      if (e.t.parentPath || !this.inWindow(e, now)) continue;
      const subagents = e.conv && e.brain
        ? agyTasks(e.brain, e.conv, now)
        : [...this.tracked.values()]
            .filter((c) => c.t.parentPath === path && this.inWindow(c, now))
            .map((c) => ({ id: c.t.sessionId, role: c.role, state: c.flight.state(now) }));
      let p = e.flight.packet(now, e.live, subagents);
      const collision = collisions.get(p.flightCallsign);
      if (collision) p = { ...p, collisionWarning: collision };
      const quotaFile = e.profile === undefined ? undefined : this.quotaFiles.get(e.profile);
      if (quotaFile !== undefined) {
        if (!quota.has(quotaFile)) quota.set(quotaFile, readQuota(quotaFile, now));
        const pct = quota.get(quotaFile);
        if (pct !== undefined) p = { ...p, fuelMetrics: { ...p.fuelMetrics, quotaPercentage: pct } };
      }
      if (held.has(p.flightCallsign) && p.flightState !== "aborted") p = { ...p, flightState: "holding" };
      const old = this.prev.get(p.flightCallsign);
      if (old && JSON.stringify({ ...old, id: "" }) === JSON.stringify({ ...p, id: "" })) p = old; // unchanged: keep its event id
      this.prev.set(p.flightCallsign, p);
      this.paths.set(p.flightCallsign, path);
      packets.push(p);
    }
    return packets.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  /**
   * Every Claude profile with its plan, its tokens in the window and, when TRACON_QUOTA maps a mirror for it, its 5-hour and
   * weekly quota; then every Antigravity account (no quota source), unless the user removed it.
   */
  accounts(now = Date.now()): Account[] {
    const used = (own: (e: Tracked) => boolean) => {
      let tokens = 0, cost: number | undefined;
      for (const e of this.tracked.values()) {
        if (!own(e) || !this.inWindow(e, now)) continue;
        tokens += e.flight.totalTokens;
        const c = e.flight.totalCost;
        if (c !== undefined) cost = (cost ?? 0) + c;
      }
      return { tokens, ...(cost === undefined ? {} : { costUsd: cost }) };
    };
    const claude = this.profiles().map((p): Account => {
      const file = this.quotaFiles.get(p.name);
      return { profile: p.name, tier: this.tiers.get(p.name) ?? "pro_20", ...used((e) => e.profile === p.name), ...(file === undefined ? {} : readUsage(file, now)) };
    });
    const agy = this.agyAccounts().map((h): Account => ({ profile: h.name, kind: "agy", tier: "gemini", ...used((e) => e.agy === h.name) }));
    return enrichAccounts([...claude, ...agy], now);
  }

  /** The callsign of the Claude session that owns a transcript (a hook body gives its transcript_path and session_id). */
  callsignFor(transcriptPath: string, sessionId: string): string {
    const p = claudeProfiles(this.home, this.env).find((p) => transcriptPath.startsWith(p.dir + sep));
    return claudeCallsign(p?.name ?? "", sessionId);
  }

  /** Whether a tool call with this name and input is still waiting for its result in a session or its subagents. */
  waiting(transcriptPath: string, tool: string, input: Record<string, unknown>): boolean {
    const want = canon(input);
    for (const [path, e] of this.tracked) {
      if (path !== transcriptPath && e.t.parentPath !== transcriptPath) continue;
      for (const call of e.flight.pending.values()) if (call.name === tool && canon(call.input) === want) return true;
    }
    return false;
  }

  /**
   * Whether a session's turn ended after `since`, so a prompt it showed then is over. Not while a subagent runs: the prompt
   * may be the subagent's, and a background one outlives the turn.
   * shortcut: a subagent killed mid-call reads as running until it leaves the window; upgrade if the hook body names the asker.
   */
  turnEnded(transcriptPath: string, since: number): boolean {
    const main = this.tracked.get(transcriptPath);
    if (!main?.flight.turns.some((t) => t.node.end !== undefined && t.node.end > since)) return false;
    return ![...this.tracked.values()].some((c) => c.t.parentPath === transcriptPath && this.inWindow(c, since) && c.flight.state(since) !== "landed");
  }

  /** Execution DAG for one flight: its turns and tools, plus Claude subagents hung off the call that spawned them. */
  trace(callsign: string, now = Date.now()): TraceNode[] | undefined {
    const path = this.paths.get(callsign);
    const e = path === undefined ? undefined : this.tracked.get(path);
    if (!e) return undefined;
    const nodes = e.flight.trace();
    for (const c of this.tracked.values()) {
      if (c.t.parentPath !== path || !c.flight.firstTs) continue;
      // shortcut: subagents are matched to the latest Agent/Task call before their first line, not by id; upgrade if a transcript links them
      const before = nodes.filter((n) => n.start <= c.flight.firstTs);
      const turn = before.findLast((n) => n.kind === "turn");
      if (!turn) continue; // spawned in a turn trimmed from the DAG
      const spawn = before.findLast((n) => n.turn === turn.id && n.action === "subagent") ?? turn;
      const state = c.flight.state(now);
      nodes.push({
        id: `sub-${c.t.sessionId}`,
        kind: "subagent",
        label: c.role,
        turn: turn.id,
        parent: spawn.id,
        start: c.flight.firstTs,
        ...(state === "landed" || state === "aborted" ? { end: c.flight.lastTs } : {}),
        tokens: c.flight.totalTokens,
      });
    }
    return nodes;
  }

  /**
   * A markdown brief another agent can continue from: what the flight was doing (recent turns, the tool in flight, subagents),
   * where its transcript is, and its Claude memory folder with the MEMORY.md index. Prompts are the redacted summaries the DAG holds.
   * shortcut: the memory folder is the transcript's sibling `memory/`, which is where Claude Code keeps it; other runtimes get none.
   */
  handover(callsign: string, now = Date.now()): string | undefined {
    const path = this.paths.get(callsign);
    const p = this.prev.get(callsign);
    const nodes = this.trace(callsign, now);
    if (!path || !p || !nodes) return undefined;
    const memDir = join(dirname(path), "memory");
    let index = "";
    try {
      index = readFileSync(join(memDir, "MEMORY.md"), "utf8").slice(0, 4000);
    } catch {}
    const turns = nodes.filter((n) => n.kind === "turn").slice(-5);
    const lines = [
      `# Handover from ${callsign}`,
      `The ${p.runtime} session ${callsign} ran out of tokens (quota ${p.fuelMetrics.quotaPercentage ?? "unknown"}%). Continue its work; check \`git status\` first, since it may have stopped mid-edit.`,
      "",
      `- Working directory: ${p.cwd}`,
      `- State when handed over: ${p.flightState}${p.activeTool ? `, running ${p.activeTool.name} ${p.activeTool.targetFile ?? p.activeTool.details ?? ""}`.trimEnd() : ""}`,
      `- Full transcript (read-only, JSONL): ${path}`,
      ...(p.subagents.length ? [`- Subagents: ${p.subagents.map((s) => `${s.role} (${s.state})`).join(", ")}`] : []),
      "",
      "## Recent turns, oldest first",
      ...turns.flatMap((t) => {
        const tools = nodes.filter((n) => n.kind === "tool" && n.turn === t.id).slice(-8).map((n) => `${n.label}${n.detail ? ` ${n.detail}` : ""}`);
        return [`- ${t.detail || t.label}`, ...tools.map((x) => `  - ${x}`)];
      }),
      "",
      "## Memory",
      `Folder: ${memDir}`,
      index ? `Index (MEMORY.md):\n\n${index}` : "No MEMORY.md there.",
    ];
    return lines.join("\n");
  }

  private inWindow(e: Tracked, now: number): boolean {
    return now - e.flight.lastTs <= this.windowMs || e.live?.alive === true;
  }

  private consider(t: Transcript, now: number, live: LiveInfo | undefined, make: () => Tracked): void {
    let e = this.tracked.get(t.path);
    if (!e) {
      let mtime: number;
      try {
        mtime = statSync(t.path).mtimeMs;
      } catch {
        return;
      }
      if (now - mtime > this.windowMs && !live?.alive) return;
      e = make();
      this.tracked.set(t.path, e);
    }
    e.live = live;
    for (const line of this.tailer.read(t.path)) {
      try {
        const ev = e.parse(line);
        if (ev) e.flight.apply(ev);
      } catch (err) {
        // one malformed line must not take the engine down; skip it and log once per transcript
        if (!this.warned.has(t.path)) console.error(`tracon: skipped a bad line in ${t.path}:`, err);
        this.warned.add(t.path);
      }
    }
  }
}
