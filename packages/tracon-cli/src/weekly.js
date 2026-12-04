// `tracon weekly`: a markdown report of the last N days of Claude sessions per repo, the agent/* branches and worktrees
// they left, and the agent work a housekeeping LOG.md never mentions. Read-only: it reads transcripts and LOG.md and runs
// read-only git commands; no prompt text or tool input reaches the output, only repo paths, counts and branch names.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { toolAction } from "../../avalokita-engine/src/normalizer.ts";
import { parseClaudeLine } from "../../avalokita-engine/src/parsers/claude.ts";
import { claudeProfiles, claudeTranscripts } from "../../avalokita-engine/src/scanners/claude.ts";

const DAY = 86_400_000;
const IDLE_MS = 5 * 60_000; // a gap longer than this between two transcript lines counts as idle, not active time
const FILE_KEYS = ["file_path", "notebook_path", "path"];

/** The git repo holding `p`: an agent worktree counts as its parent repo; no repo -> the path itself. */
export function repoOf(p, cache = new Map()) {
  if (cache.has(p)) return cache.get(p);
  const base = p.replace(/\/\.claude\/worktrees\/.*$/, "");
  let d = base;
  while (!existsSync(join(d, ".git")) && dirname(d) !== d) d = dirname(d);
  const r = existsSync(join(d, ".git")) ? { path: d, git: true } : { path: base, git: false };
  cache.set(p, r);
  return r;
}

/** Per-repo session stats from every profile's transcripts since `since` (epoch ms). */
export function sessionStats(home, since, env = {}, skip = () => false) {
  const repos = new Map();
  const cache = new Map();
  const get = (r) => {
    if (!repos.has(r.path)) repos.set(r.path, { path: r.path, git: r.git, sessions: new Set(), activeMs: 0, tools: 0, files: new Set() });
    return repos.get(r.path);
  };
  for (const profile of claudeProfiles(home, env)) {
    const bySession = new Map(); // main transcript path -> its events and its subagents'
    for (const t of claudeTranscripts(profile.dir)) {
      const key = t.parentPath ?? t.path;
      let text;
      try {
        text = readFileSync(t.path, "utf8");
      } catch {
        continue; // vanished mid-scan
      }
      const evs = bySession.get(key) ?? [];
      for (const line of text.split("\n")) {
        const e = line && parseClaudeLine(line, Boolean(t.parentPath));
        if (e) evs.push(e);
      }
      bySession.set(key, evs);
    }
    for (const [key, evs] of bySession) {
      evs.sort((a, b) => a.ts - b.ts);
      let cwd, prevTs;
      for (const e of evs) {
        cwd = e.cwd ?? cwd;
        if (e.ts < since || !cwd) continue;
        const r = repoOf(cwd, cache);
        if (skip(r.path)) continue;
        const s = get(r);
        s.sessions.add(`${profile.dir}:${key}`);
        if (prevTs !== undefined && e.ts - prevTs <= IDLE_MS) s.activeMs += e.ts - prevTs;
        prevTs = e.ts;
        if (e.kind !== "tool_use") continue;
        s.tools += e.tools.length;
        for (const tool of e.tools) {
          const f = toolAction(tool.name) === "write" && FILE_KEYS.map((k) => tool.input[k]).find((v) => typeof v === "string");
          if (!f) continue;
          const abs = isAbsolute(f) ? f : resolve(cwd, f);
          // an edit counts for the git repo the file is in, wherever the session runs; scratch files outside any repo
          // count only when they sit under the session's own (non-git) project dir
          const fr = repoOf(dirname(abs), cache);
          if (fr.git && !skip(fr.path)) get(fr).sessions.add(`${profile.dir}:${key}`), get(fr).files.add(abs);
          else if (!fr.git && abs.startsWith(r.path + "/")) s.files.add(abs);
        }
      }
    }
  }
  return repos;
}

/** agent/* branches created since `since`, and the worktrees under <repo>/.claude/worktrees/, each with merged or not. */
export function gitStats(repo, since, git) {
  const run = (...args) => git(repo, ...args)?.trim() ?? "";
  const def = run("symbolic-ref", "--short", "refs/remotes/origin/HEAD").replace(/^origin\//, "")
    || ["main", "master"].find((b) => run("rev-parse", "--verify", "--quiet", `refs/heads/${b}`)) || "HEAD";
  const targets = [def, `origin/${def}`].filter((t) => run("rev-parse", "--verify", "--quiet", t));
  // shortcut: ancestry misses squash and rebase merges; upgrade to a `gh pr list --state merged` lookup if that matters
  const merged = (b) => targets.some((t) => git(repo, "merge-base", "--is-ancestor", `refs/heads/${b}`, t) !== undefined);
  const branches = [];
  for (const b of run("for-each-ref", "--format=%(refname:short)", "refs/heads/agent/").split("\n").filter(Boolean)) {
    // the reflog's oldest entry is the branch's creation; without a reflog fall back to the tip's commit date
    const stamps = run("reflog", "show", "--date=unix", "--format=%gd", `refs/heads/${b}`).match(/@\{(\d+)\}/g) ?? [];
    const created = 1000 * Number(stamps.at(-1)?.slice(2, -1) ?? run("log", "-1", "--format=%ct", `refs/heads/${b}`));
    if (created >= since) branches.push({ name: b, merged: merged(b) });
  }
  const worktrees = [];
  const top = run("rev-parse", "--show-toplevel") || repo; // git prints real paths (/private/var, not /var)
  for (const block of run("worktree", "list", "--porcelain").split("\n\n")) {
    const path = /^worktree (.*)$/m.exec(block)?.[1];
    if (!path?.startsWith(join(top, ".claude", "worktrees") + "/")) continue;
    const branch = /^branch refs\/heads\/(.*)$/m.exec(block)?.[1];
    worktrees.push({ path: path.slice(top.length + 1), branch: branch ?? "(detached)", merged: branch ? merged(branch) : false });
  }
  return { def, branches, worktrees };
}

/** LOG.md entries (`## YYYY-MM-DD...` headings) dated on or after `since`, joined, and the whole file. */
export function logText(file, since) {
  let all = "";
  try {
    all = readFileSync(file, "utf8");
  } catch {
    return { all, recent: "" };
  }
  const day = new Date(since).toISOString().slice(0, 10);
  const recent = all.split(/^(?=## )/m).filter((s) => /^## (\d{4}-\d{2}-\d{2})/.exec(s)?.[1] >= day).join("");
  return { all, recent };
}

const hm = (ms) => `${Math.floor(ms / 3_600_000)}h${String(Math.round((ms % 3_600_000) / 60_000)).padStart(2, "0")}`;

/** The whole report as markdown lines. git(repo, ...args) returns stdout, or undefined when the command fails. */
export function weekly({ home, now = Date.now(), days = 7, env = {}, logFile, skip = [], git }) {
  const since = now - days * DAY;
  const tilde = (p) => (p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);
  const skipped = (p) => skip.some((s) => p === s || p.startsWith(s + "/"));
  const repos = [...sessionStats(home, since, env, skipped).values()].sort((a, b) => b.activeMs - a.activeMs || b.tools - a.tools);
  const log = logFile ? logText(logFile, since) : undefined;
  const out = [`# TRACON weekly: ${new Date(since).toISOString().slice(0, 10)} to ${new Date(now).toISOString().slice(0, 10)}`, ""];
  const tot = repos.reduce((t, r) => ((t.s += r.sessions.size), (t.a += r.activeMs), (t.t += r.tools), (t.f += r.files.size), t), { s: 0, a: 0, t: 0, f: 0 });
  out.push(`${repos.length} repos, ${tot.s} session-repo pairs, ${hm(tot.a)} active, ${tot.t} tool calls, ${tot.f} files edited.`, "");
  out.push("## Sessions per repo", "", "| Repo | Sessions | Active | Tool calls | Files edited |", "|---|---:|---:|---:|---:|");
  for (const r of repos) out.push(`| ${tilde(r.path)}${r.git ? "" : " (no git)"} | ${r.sessions.size} | ${hm(r.activeMs)} | ${r.tools} | ${r.files.size} |`);

  const flags = [];
  const branchRows = [], wtRows = [];
  for (const r of repos.filter((r) => r.git)) {
    const g = gitStats(r.path, since, git);
    const name = tilde(r.path);
    for (const b of g.branches) {
      branchRows.push(`| ${name} | \`${b.name}\` | ${b.merged ? "yes" : "no"} |`);
      if (log && !log.all.includes(b.name)) flags.push(`- ${name}: branch \`${b.name}\` is not in LOG.md`);
    }
    for (const w of g.worktrees) {
      wtRows.push(`| ${name} | ${w.path} | \`${w.branch}\` | ${w.merged ? `yes (into ${g.def}): safe to remove` : "no"} |`);
      if (log && !log.all.includes(w.branch)) flags.push(`- ${name}: branch \`${w.branch}\` is not in LOG.md`);
    }
    const base = r.path.split("/").at(-1);
    if (log && r.files.size && !log.recent.includes(base)) flags.push(`- ${name}: ${r.files.size} files edited in ${r.sessions.size} sessions, but no LOG.md entry since ${new Date(since).toISOString().slice(0, 10)} names \`${base}\``);
  }
  out.push("", "## agent/* branches created", "");
  out.push(...(branchRows.length ? ["| Repo | Branch | Merged |", "|---|---|---|", ...branchRows] : ["None."]));
  out.push("", "## Worktrees left in .claude/worktrees", "");
  out.push(...(wtRows.length ? ["| Repo | Worktree | Branch | Merged |", "|---|---|---|---|", ...wtRows] : ["None."]));
  if (log) out.push("", `## Not in ${tilde(logFile)}`, "", ...(flags.length ? [...new Set(flags)] : ["Everything found is logged."]));
  return out;
}
