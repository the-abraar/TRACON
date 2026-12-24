// The hub's writes: the lists, LOG.md, projects.json, inbox.jsonl and scheduled syncs. The format and every read are in
// the engine's hub.ts (the engine itself never writes). Used by `tracon hub ...`, SessionEnd/SessionStart hooks and `tracon mcp`.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  addLogEntry, CADENCES, FILES, filterOpenAnswers, formatItem, ID, insertInLane, LANES, laneFile, parseHubAnswers, parseList, pendingEvents, projectFor, readHub, readProjects,
} from "../../avalokita-engine/src/hub.ts";

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
// shortcut: write-then-rename stops torn files, not lost updates from two writers at once; add a lock file if that bites
const save = (p, text) => (writeFileSync(`${p}.tmp`, text), renameSync(`${p}.tmp`, p));
const day = (now = new Date()) => now.toISOString().slice(0, 10);
const say = (stream, line) => (typeof stream === "function" ? stream(line) : stream.write(`${line}\n`));

const defaultGit = (repo, ...args) => {
  try {
    return execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
  } catch {
    return undefined;
  }
};

const TEMPLATES = {
  "OWNER_WORKS.md": `# Owner works\n\nOnly what needs you: a decision, an account, money, a device or a person. Agents add items here and never tick them.\n\n${LANES.owner.map((l) => `## ${l}\n`).join("\n")}`,
  "AGENT_WORKS.md": `# Agent works\n\nWhat agents can do. "Needs go" waits for your word; "Together" is started by an agent and finished by you.\n\n${LANES.agent.map((l) => `## ${l}\n`).join("\n")}`,
  "LOG.md": "# Log\n\nDone items, newest first.\n",
  "projects.json": `${JSON.stringify({ projects: [] }, null, 2)}\n`,
};

/** Makes the hub folder and its files (existing files are left alone), and a git repo unless there is one. */
export function initHub(dir, git) {
  mkdirSync(dir, { recursive: true });
  const made = Object.entries(TEMPLATES).filter(([name]) => !existsSync(join(dir, name)));
  for (const [name, text] of made) writeFileSync(join(dir, name), text);
  if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "*.tmp\n");
  if (!existsSync(join(dir, ".git"))) git(dir, "init", "-q");
  return made.map(([name]) => name);
}

const LOG_ITEM = /^- (?:\[(?: |x|X)\] )?`([^`]+)` \*\*/;
export const logIds = (dir) =>
  read(join(dir, "LOG.md"))
    .split("\n")
    .flatMap((l) => {
      const m = LOG_ITEM.exec(l.trimEnd());
      return m ? [m[1]] : [];
    });
const allIds = (dir) => new Set([...readHub(dir).items.map((i) => i.id), ...logIds(dir)]);

function parseAfter(raw) {
  if (raw === undefined) return undefined;
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const ids = list.map((s) => String(s).trim()).filter(Boolean);
  for (const x of ids) {
    if (!ID.test(x)) throw new Error(`invalid after id "${x}"`);
  }
  return ids;
}

function parseProfile(raw) {
  if (raw === undefined) return undefined;
  const s = String(raw).replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (/[(),]/.test(s)) throw new Error(`invalid profile "${raw}"`);
  return s;
}

/** A short id from the title, unique in the hub. */
export function newId(title, taken) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").split("-").slice(0, 4).join("-").slice(0, 40) || "item";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Adds an item to a lane; returns it as written. */
export function addItem(dir, { lane, title, id, project, due, urgent = false, after, profile, detail }) {
  const where = laneFile(String(lane ?? ""));
  if (!where) throw new Error(`unknown lane "${lane}"; lanes: ${[...LANES.owner, ...LANES.agent].join(", ")}`);
  if (!String(title ?? "").trim()) throw new Error("title is required");
  const taken = allIds(dir);
  if (id !== undefined && (!ID.test(id) || taken.has(id))) throw new Error(`id "${id}" is invalid or already used`);
  const afterList = parseAfter(after);
  const cleanProfile = parseProfile(profile);
  const item = {
    id: id ?? newId(title, taken),
    title,
    done: false,
    project,
    due,
    urgent: Boolean(urgent),
    ...(afterList?.length ? { after: afterList } : {}),
    ...(cleanProfile ? { profile: cleanProfile } : {}),
    detail,
  };
  const file = join(dir, FILES[where.file]);
  save(file, insertInLane(read(file), where.lane, formatItem(item)));
  return { ...item, ...where };
}

/** Changes an item: moves lane, edits fields, or with done=true takes it off its list and logs it. */
export function updateItem(dir, id, patch, now = new Date()) {
  for (const f of ["owner", "agent"]) {
    const file = join(dir, FILES[f]);
    const md = read(file);
    const hit = parseList(md, f).find((i) => i.id === id);
    if (!hit) continue;
    const lines = md.split("\n");
    lines.splice(hit.line, 1);
    const rest = lines.join("\n");
    const fields = ["title", "done", "project", "due", "urgent", "detail"];
    const item = { ...hit, ...Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && fields.includes(k))) };
    if (patch.after !== undefined) {
      const afterList = parseAfter(patch.after);
      if (afterList.length) item.after = afterList;
      else delete item.after;
    }
    if (patch.profile !== undefined) {
      const cleanProfile = parseProfile(patch.profile);
      if (cleanProfile) item.profile = cleanProfile;
      else delete item.profile;
    }
    if (patch.done) {
      save(file, rest);
      const log = join(dir, "LOG.md");
      const note = patch.note ? `: ${patch.note}` : item.detail ? `: ${item.detail}` : "";
      save(log, addLogEntry(read(log) || TEMPLATES["LOG.md"], day(now), formatItem({ ...item, detail: undefined }).replace(/^- \[x\] /, "- ") + note.replace(/\s+/g, " ")));
      return { ...item, logged: true };
    }
    const where = patch.lane ? laneFile(patch.lane) : { file: f, lane: hit.lane };
    if (!where) throw new Error(`unknown lane "${patch.lane}"`);
    if (where.file === f) save(file, insertInLane(rest, where.lane, formatItem(item)));
    else {
      const other = join(dir, FILES[where.file]);
      save(other, insertInLane(read(other) || TEMPLATES[FILES[where.file]], where.lane, formatItem(item)));
      save(file, rest);
    }
    return { ...item, ...where };
  }
  throw new Error(`no item "${id}"`);
}

const saveProjects = (dir, projects) => save(join(dir, "projects.json"), `${JSON.stringify({ projects }, null, 2)}\n`);

/** Registers a project folder (or changes its cadence); names stay unique. */
export function register(dir, path, { name, cadence = "manual" } = {}) {
  const abs = resolve(path);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`not a folder: ${abs}`);
  if (!CADENCES.includes(cadence)) throw new Error(`cadence must be one of ${CADENCES.join(", ")}`);
  const projects = readProjects(dir);
  const old = projects.find((p) => p.path === abs);
  if (old) Object.assign(old, { cadence }, name ? { name } : {});
  else {
    let n = name ?? basename(abs);
    for (let i = 2; projects.some((p) => p.name === n); i++) n = `${name ?? basename(abs)}-${i}`;
    projects.push({ name: n, path: abs, cadence });
  }
  saveProjects(dir, projects);
  return old ?? projects.at(-1);
}

/** Records the sync of a project: events up to now are no longer pending. */
export function markSynced(dir, name, head, now = new Date()) {
  const projects = readProjects(dir);
  const p = projects.find((x) => x.name === name);
  if (!p) throw new Error(`no project "${name}"`);
  Object.assign(p, { lastSync: now.toISOString() }, head ? { lastHead: head } : {});
  saveProjects(dir, projects);
  return p;
}

/** SessionEnd: one line in inbox.jsonl if the session ran in a registered project. No prompt text is kept. */
export function capture(dir, hook, git, now = new Date()) {
  const cwd = typeof hook.cwd === "string" ? resolve(hook.cwd) : undefined;
  const p = cwd && projectFor(readProjects(dir), cwd);
  if (!p) return undefined;
  const event = {
    time: now.toISOString(),
    project: p.name,
    session: typeof hook.session_id === "string" ? hook.session_id : undefined,
    cwd,
    branch: git(cwd, "rev-parse", "--abbrev-ref", "HEAD")?.trim(),
    head: git(cwd, "rev-parse", "HEAD")?.trim(),
  };
  appendFileSync(join(dir, "inbox.jsonl"), `${JSON.stringify(event)}\n`);
  return event;
}

/** SessionStart: one line of context when the session's project has unsynced sessions, else nothing. */
export function nudge(dir, cwd) {
  const p = projectFor(readProjects(dir), resolve(cwd));
  const n = p ? pendingEvents(dir, p).length : 0;
  return n ? `TRACON hub: ${n} session${n > 1 ? "s" : ""} in ${p.name} not synced into the hub at ${dir}. Run /tracon:sync when convenient.` : "";
}

/** What a sync needs: the project's captured sessions, the commits since its last sync (tags show in --decorate), and queued UI answers. */
export function inbox(dir, name, git, stateDir) {
  const p = readProjects(dir).find((x) => x.name === name);
  if (!p) throw new Error(`no project "${name}"`);
  const range = p.lastHead ? [`${p.lastHead}..HEAD`] : ["-20"];
  const answers = stateDir
    ? filterOpenAnswers(readHub(dir).items, parseHubAnswers(read(join(stateDir, "hub-answers.jsonl"))), name)
    : [];
  return {
    project: p,
    events: pendingEvents(dir, p),
    commits: (git(p.path, "log", "--oneline", "--decorate", ...range) ?? "").trim().split("\n").filter(Boolean),
    head: git(p.path, "rev-parse", "HEAD")?.trim(),
    answers,
  };
}

const INTERVAL_MS = { daily: 86_400_000, weekly: 7 * 86_400_000 };
const STALE_LOCK_MS = 2000;
const STALE_REAP_MS = 5000;
export const MAX_LOCK_AGE_MS = 30 * 60_000;
export const DEFAULT_SYNC_TIMEOUT_MS = 10 * 60_000;

/** Tools allowed during headless `/tracon:sync`: TRACON hub MCP tools plus read-only git inspection. */
export const SYNC_ALLOWED_TOOLS = [
  "mcp__plugin_tracon_tracon__*",
  "Bash(git status)",
  "Bash(git status *)",
  "Bash(git log)",
  "Bash(git log *)",
  "Bash(git show)",
  "Bash(git show *)",
  "Bash(git diff)",
  "Bash(git diff *)",
  "Bash(git tag)",
  "Bash(git tag -l *)",
  "Bash(git tag --list *)",
  "Bash(git branch)",
  "Bash(git branch --list *)",
  "Bash(git branch --show-current)",
  "Bash(git rev-parse *)",
];

/** Write/exec git flags and arbitrary file reads explicitly denied even under `--allowedTools` globs. */
export const SYNC_DISALLOWED_TOOLS = [
  "Bash(git *--output*)",
  "Bash(git *--ext-diff*)",
  "Bash(git *--no-index*)",
  "Bash(git *-c *)",
  "Bash(git *--git-dir*)",
  "Bash(git *--work-tree*)",
  "Bash(git *commit*)",
  "Bash(git *push*)",
  // an unattended sync neither waits on nor takes in other agents' messages
  "mcp__plugin_tracon_tracon__hub_post",
  "mcp__plugin_tracon_tracon__hub_wait",
];

/** Exact `claude` CLI arguments for a headless, non-persisted `/tracon:sync` run. */
export const claudeSyncArgs = (projectName) => [
  "-p",
  `/tracon:sync ${projectName}`,
  "--no-session-persistence",
  "--tools",
  "Bash",
  "--permission-mode",
  "dontAsk",
  "--allowedTools",
  ...SYNC_ALLOWED_TOOLS,
  "--disallowedTools",
  ...SYNC_DISALLOWED_TOOLS,
];

/** Whether a registered project has a due scheduled sync under its cadence (`exit`, `daily`, `weekly`). */
export function isDue(hubDir, project, git = defaultGit, stateDir, now = new Date()) {
  if (!project?.path || !existsSync(project.path)) return false;
  if (project.cadence === "exit") return pendingEvents(hubDir, project).length > 0;
  const intervalMs = INTERVAL_MS[project.cadence];
  if (!intervalMs) return false;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const lastMs = project.lastSync ? Date.parse(project.lastSync) : NaN;
  if (Number.isFinite(lastMs) && nowMs - lastMs < intervalMs) return false;
  const box = inbox(hubDir, project.name, git, stateDir);
  return box.events.length > 0 || box.commits.length > 0 || box.answers.length > 0;
}

// Linux: Node 24 names its main thread, so `ps -o comm=` prints "MainThread" for a node process
const SYNC_COMMANDS = new Set(["node", "tracon", "MainThread"]);
const SYNC_PID_TOLERANCE_MS = 5000;

const defaultSyncProbe = {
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

function parseSyncPsOutput(raw) {
  if (!raw) return undefined;
  const line = raw.trim().split("\n")[0];
  const m = /^\s*(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+?)\s*$/.exec(line ?? "");
  if (!m) return undefined;
  return { lstart: m[1].replace(/\s+/g, " "), comm: basename(m[2].trim()) };
}

/** Verifies that `pid` is still a live `node`/`tracon` process not started >5 s after `startedAt`. */
export const defaultIsAlive = (pid, startedAt, probe = defaultSyncProbe) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const kill0 = probe?.kill0 ?? defaultSyncProbe.kill0;
  const ps = probe?.ps ?? defaultSyncProbe.ps;
  try {
    kill0(pid);
  } catch {
    return false;
  }
  const info = parseSyncPsOutput(ps(pid));
  if (!info || !SYNC_COMMANDS.has(info.comm)) return false;
  if (startedAt !== undefined && startedAt !== null) {
    const startedMs = typeof startedAt === "number" ? startedAt : Date.parse(String(startedAt));
    const procMs = Date.parse(`${info.lstart} GMT`); // ps runs with TZ=UTC
    if (Number.isFinite(startedMs) && (!Number.isFinite(procMs) || procMs - startedMs > SYNC_PID_TOLERANCE_MS)) return false;
  }
  return true;
};

/**
 * Acquires an exclusive sync lock file via `wx`, clearing stale locks left by dead PIDs, aged locks (> `maxAgeMs`),
 * or truncated files (> 2s old) behind an exclusive `.reap` guard. `release()` verifies payload ownership before removing.
 */
export function acquireSyncLock(lockPath, { now = new Date(), isAlive = defaultIsAlive, maxAgeMs = MAX_LOCK_AGE_MS } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const payload = `${JSON.stringify({ pid: process.pid, token: randomUUID(), startedAt: now.toISOString() })}\n`;
  const writeLock = () => {
    const fd = openSync(lockPath, "wx", 0o600);
    try {
      writeFileSync(fd, payload);
    } finally {
      closeSync(fd);
    }
    return {
      release: () => {
        try {
          if (readFileSync(lockPath, "utf8") === payload) rmSync(lockPath, { force: true });
        } catch (e) {
          if (e?.code !== "ENOENT") throw e;
        }
      },
    };
  };
  const isStale = () => {
    let raw;
    try {
      raw = readFileSync(lockPath, "utf8");
    } catch (e) {
      return e?.code === "ENOENT";
    }
    try {
      const data = JSON.parse(raw);
      if (Number.isInteger(data?.pid) && data.pid > 0) {
        if (!isAlive(data.pid, data.startedAt)) return true;
        const startedMs = Date.parse(data.startedAt);
        return Number.isFinite(startedMs) && nowMs - startedMs >= maxAgeMs;
      }
    } catch {
      /* guard against racing a newly created file before its JSON payload is flushed */
    }
    try {
      return Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS;
    } catch (e) {
      return e?.code === "ENOENT";
    }
  };
  const acquireReapGuard = () => {
    const reapPath = `${lockPath}.reap`;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(reapPath, "wx", 0o600);
        closeSync(fd);
        return () => rmSync(reapPath, { force: true });
      } catch (e) {
        if (e?.code !== "EEXIST") throw e;
        try {
          if (attempt === 0 && Date.now() - statSync(reapPath).mtimeMs > STALE_REAP_MS) {
            rmSync(reapPath, { force: true });
            continue;
          }
        } catch (e2) {
          if (e2?.code === "ENOENT") continue;
        }
        return undefined;
      }
    }
    return undefined;
  };
  try {
    return writeLock();
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
    if (!isStale()) return undefined;
    const releaseReap = acquireReapGuard();
    if (!releaseReap) return undefined;
    try {
      if (!isStale()) return undefined;
      rmSync(lockPath, { force: true });
      try {
        return writeLock();
      } catch (e2) {
        if (e2?.code === "EEXIST") return undefined;
        throw e2;
      }
    } finally {
      releaseReap();
    }
  }
}

function claudeError(claudeFn, args, opts) {
  let res;
  try {
    res = claudeFn(args, opts);
  } catch (e) {
    return e?.code === "ENOENT" ? "claude CLI not found on PATH" : e?.stderr?.trim() || e?.message || String(e);
  }
  if (!res || typeof res !== "object") return undefined;
  if (res.error) {
    if (res.error.code === "ENOENT") return "claude CLI not found on PATH";
    if (res.error.code === "ETIMEDOUT") return `claude timed out after ${opts.timeoutMs} ms`;
    return res.error.message || String(res.error);
  }
  if ("status" in res && res.status !== 0) {
    const detail = [res.stderr?.trim(), res.stdout?.trim()].filter(Boolean).join(": ");
    return `claude exited ${res.status ?? res.signal ?? "non-zero"}${detail ? `: ${detail}` : ""}`;
  }
  return undefined;
}

/** Runs headless `/tracon:sync` for every project whose cadence is due, guarded by `hub-sync.lock`. */
export function syncDue({
  hubDir,
  stateDir,
  git = defaultGit,
  claude,
  claudeBin = "claude",
  env = process.env,
  dryRun = false,
  now = new Date(),
  timeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
  maxAgeMs = MAX_LOCK_AGE_MS,
  stdout = process.stdout,
  stderr = process.stderr,
  isAlive,
} = {}) {
  if (!hubDir || !existsSync(hubDir)) return { synced: [], skipped: [], locked: false, errors: [] };
  const lockPath = stateDir ? join(stateDir, "hub-sync.lock") : undefined;
  const lock = !dryRun && lockPath ? acquireSyncLock(lockPath, { now, isAlive, maxAgeMs }) : { release: () => {} };
  if (!lock) {
    say(stderr, `hub sync skipped: lock held (${lockPath})`);
    return { synced: [], skipped: [], locked: true, errors: [] };
  }

  const runClaude = claude ?? ((args, opts) => spawnSync(claudeBin, args, { cwd: opts.cwd, env: opts.env, encoding: "utf8", timeout: opts.timeoutMs, stdio: ["ignore", "pipe", "pipe"] }));
  const synced = [], skipped = [], errors = [];
  try {
    for (const p of readProjects(hubDir)) {
      if (!isDue(hubDir, p, git, stateDir, now)) {
        skipped.push(p.name);
        continue;
      }
      const args = claudeSyncArgs(p.name);
      if (dryRun) {
        const shown = args.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(" ");
        say(stdout, `would run in ${p.path}: claude ${shown}`);
        synced.push(p.name);
        continue;
      }
      const childEnv = {
        ...env,
        GIT_OPTIONAL_LOCKS: "0",
        TRACON_HUB_SYNCING: "1",
        TRACON_HUB: hubDir,
        ...(stateDir ? { TRACON_STATE: stateDir } : {}),
      };
      const err = claudeError(runClaude, args, { cwd: p.path, env: childEnv, timeoutMs });
      if (err) {
        errors.push({ project: p.name, error: err });
        say(stderr, `hub sync (${p.name}): ${err}`);
      } else {
        const updated = readProjects(hubDir).find((x) => x.name === p.name);
        synced.push(p.name);
        say(stdout, updated?.lastSync !== p.lastSync ? `synced ${p.name}` : `finished ${p.name} (lastSync unchanged)`);
      }
    }
    return { synced, skipped, locked: false, errors };
  } finally {
    lock.release();
  }
}
