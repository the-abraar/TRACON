import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { LiveInfo } from "../normalizer.ts";

export interface ClaudeProfile {
  /** "" for ~/.claude, else the suffix: ~/.claude-biz -> "BIZ" */
  name: string;
  dir: string;
}

const ls = (d: string): string[] => {
  try {
    return readdirSync(d);
  } catch {
    return [];
  }
};

/** ~/.claude, every ~/.claude-*, and $CLAUDE_CONFIG_DIR, if they hold a projects/ dir. */
export function claudeProfiles(home: string, env: NodeJS.ProcessEnv = process.env): ClaudeProfile[] {
  const dirs = ls(home)
    .filter((n) => /^\.claude(-[\w.-]+)?$/.test(n))
    .map((n) => join(home, n));
  if (env.CLAUDE_CONFIG_DIR) dirs.push(env.CLAUDE_CONFIG_DIR);
  return [...new Set(dirs)]
    .filter((d) => existsSync(join(d, "projects")))
    .map((dir) => ({ dir, name: basename(dir).replace(/^\.?claude-?/, "").toUpperCase() }));
}

/** CL-<PROFILE>-<first 4 of session id>, or CL-<id4> for ~/.claude */
export const claudeCallsign = (profile: string, sessionId: string) => `CL-${profile ? profile + "-" : ""}${sessionId.slice(0, 4).toUpperCase()}`;

export interface Transcript {
  path: string;
  sessionId: string;
  /** set for subagent transcripts: <project>/<sessionId>/subagents/agent-*.jsonl */
  parentPath?: string;
}

/** Session transcripts and their subagent transcripts under <profile>/projects/. */
export function claudeTranscripts(profileDir: string): Transcript[] {
  const out: Transcript[] = [];
  const projects = join(profileDir, "projects");
  for (const proj of ls(projects)) {
    const pdir = join(projects, proj);
    for (const f of ls(pdir)) {
      if (!f.endsWith(".jsonl")) continue;
      const sessionId = f.slice(0, -6);
      const path = join(pdir, f);
      out.push({ path, sessionId });
      const subs = join(pdir, sessionId, "subagents");
      for (const s of ls(subs)) if (s.endsWith(".jsonl")) out.push({ path: join(subs, s), sessionId: s.slice(0, -6), parentPath: path });
    }
  }
  return out;
}

/** Subagent role from agent-*.meta.json (agentType only). */
export function subagentRole(transcriptPath: string): string {
  try {
    return String(JSON.parse(readFileSync(transcriptPath.replace(/\.jsonl$/, ".meta.json"), "utf8")).agentType ?? "subagent");
  } catch {
    return "subagent";
  }
}

export interface ProcessMeta {
  startedAt?: unknown;
  procStart?: unknown;
}

export interface ProcessProbe {
  kill0?: (pid: number) => void;
  ps?: (pid: number) => string | undefined;
}

const CLAUDE_STARTED_TOLERANCE_MS = 120_000;
// Linux: Node 24 names its main thread, so `ps -o comm=` prints "MainThread" for a node process
const CLAUDE_COMMANDS = new Set(["claude", "node", "MainThread"]);

const defaultProbe: Required<ProcessProbe> = {
  kill0: (pid) => {
    process.kill(pid, 0);
  },
  ps: (pid) => {
    try {
      return execFileSync("ps", ["-p", String(pid), "-o", "lstart=,comm="], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2000,
        env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, // UTC: Claude Code writes procStart in UTC
      });
    } catch {
      return undefined;
    }
  },
};

function parsePsOutput(raw: string | undefined): { lstart: string; comm: string } | undefined {
  if (!raw) return undefined;
  const line = raw.trim().split("\n")[0];
  const m = /^\s*(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+?)\s*$/.exec(line ?? "");
  if (!m) return undefined;
  return { lstart: m[1]!.replace(/\s+/g, " "), comm: basename(m[2]!.trim()) };
}

function parseTimestamp(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return NaN;
    return /^\d+$/.test(s) ? Number(s) : Date.parse(s);
  }
  return NaN;
}

/**
 * Verifies that `pid` is still a live Claude/Node process matching optional `procStart` / `startedAt` metadata.
 * `EPERM` is not treated as alive, and reused PIDs whose start time does not match are rejected.
 */
export function isClaudeProcessAlive(pid: number, meta?: ProcessMeta, probe?: ProcessProbe): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const kill0 = probe?.kill0 ?? defaultProbe.kill0;
  const ps = probe?.ps ?? defaultProbe.ps;
  try {
    kill0(pid);
  } catch {
    return false;
  }
  const info = parsePsOutput(ps(pid));
  if (!info || !CLAUDE_COMMANDS.has(info.comm)) return false;

  const procStart = typeof meta?.procStart === "string" ? meta.procStart.trim().replace(/\s+/g, " ") : "";
  if (procStart) return info.lstart === procStart;

  const startedMs = parseTimestamp(meta?.startedAt);
  if (Number.isFinite(startedMs)) {
    const procMs = Date.parse(`${info.lstart} GMT`); // ps runs with TZ=UTC
    return Number.isFinite(procMs) && Math.abs(procMs - startedMs) <= CLAUDE_STARTED_TOLERANCE_MS;
  }
  return true;
}

/**
 * Claude Code keeps <profile>/sessions/<pid>.json for running sessions. Only pid, sessionId, status and optional
 * start metadata are read; the sibling *.key files and socket paths are never touched.
 */
export function claudeLiveSessions(profileDir: string, probe?: ProcessProbe): Map<string, LiveInfo> {
  const live = new Map<string, LiveInfo>();
  const dir = join(profileDir, "sessions");
  for (const f of ls(dir)) {
    if (!/^\d+\.json$/.test(f)) continue;
    try {
      const { pid, sessionId, status, startedAt, procStart } = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (typeof sessionId === "string" && typeof pid === "number") {
        live.set(sessionId, { pid, alive: isClaudeProcessAlive(pid, { startedAt, procStart }, probe), status: String(status ?? "") });
      }
    } catch {
      /* half-written; next tick */
    }
  }
  return live;
}
