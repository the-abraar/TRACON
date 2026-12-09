import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readHub, readProjects } from "../../avalokita-engine/src/hub.ts";
import {
  acquireSyncLock, addItem, capture, claudeSyncArgs, DEFAULT_SYNC_TIMEOUT_MS, defaultIsAlive, inbox, initHub, isDue, markSynced, MAX_LOCK_AGE_MS, nudge, register, SYNC_ALLOWED_TOOLS, SYNC_DISALLOWED_TOOLS, syncDue, updateItem,
} from "../src/hub.js";

const tmp = mkdtempSync(join(tmpdir(), "tracon-hub-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (repo, ...args) => {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env });
  } catch {
    return undefined;
  }
};
const read = (dir, f) => readFileSync(join(dir, f), "utf8");

test("init, add, move between files, mark done into the log", () => {
  const hub = join(tmp, "h1");
  assert.deepEqual(initHub(hub, git).sort(), ["AGENT_WORKS.md", "LOG.md", "OWNER_WORKS.md", "projects.json"]);
  assert.deepEqual(initHub(hub, git), [], "a second init leaves the files alone");
  assert.ok(git(hub, "rev-parse", "--git-dir"));

  const a = addItem(hub, { lane: "ready", title: "Add a sitemap", project: "site" });
  assert.equal(a.id, "add-a-sitemap");
  assert.equal(addItem(hub, { lane: "Ready", title: "Add a sitemap" }).id, "add-a-sitemap-2");
  assert.throws(() => addItem(hub, { lane: "Someday", title: "x" }), /unknown lane/);
  assert.throws(() => addItem(hub, { lane: "Ready", title: "x", id: "add-a-sitemap" }), /already used/);

  assert.equal(updateItem(hub, "add-a-sitemap", { lane: "Decisions", urgent: true }).file, "owner");
  assert.match(read(hub, "OWNER_WORKS.md"), /## Decisions\n\n- \[ \] `add-a-sitemap` \*\*Add a sitemap\*\* \(site, urgent\)\n/);
  assert.doesNotMatch(read(hub, "AGENT_WORKS.md"), /`add-a-sitemap`/);

  updateItem(hub, "add-a-sitemap", { done: true, note: "picked option B" }, new Date("2026-12-09T10:00:00Z"));
  assert.doesNotMatch(read(hub, "OWNER_WORKS.md"), /add-a-sitemap`/);
  assert.match(read(hub, "LOG.md"), /## 2026-12-09\n\n- `add-a-sitemap` \*\*Add a sitemap\*\* \(site, urgent\): picked option B\n/);
  assert.deepEqual(readHub(hub).items.map((i) => i.id), ["add-a-sitemap-2"]);
  assert.throws(() => updateItem(hub, "nope", { done: true }), /no item/);
});

test("register, capture on exit, nudge on start, inbox and mark synced", () => {
  const hub = join(tmp, "h2");
  initHub(hub, git);
  const repo = join(tmp, "proj");
  mkdirSync(join(repo, "sub"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  assert.throws(() => register(hub, join(tmp, "missing")), /not a folder/);
  assert.throws(() => register(hub, repo, { cadence: "hourly" }), /cadence/);
  assert.equal(register(hub, repo).name, "proj");
  assert.equal(register(hub, repo, { cadence: "daily" }).cadence, "daily", "registering again changes, not duplicates");

  assert.equal(capture(hub, { cwd: tmp, session_id: "s0" }, git), undefined, "outside every project: nothing");
  const ev = capture(hub, { cwd: join(repo, "sub"), session_id: "s1", prompt: "secret" }, git, new Date("2026-12-09T10:00:00Z"));
  assert.deepEqual([ev.project, ev.branch, ev.session], ["proj", "main", "s1"]);
  assert.doesNotMatch(read(hub, "inbox.jsonl"), /secret/, "no prompt text is kept");
  assert.match(nudge(hub, repo), /1 session in proj not synced/);
  assert.match(nudge(hub, repo), /\/tracon:sync/);
  assert.equal(nudge(hub, tmp), "");

  const box = inbox(hub, "proj", git);
  assert.equal(box.events.length, 1);
  assert.deepEqual(box.commits.map((c) => c.replace(/^\w+ /, "")), ["(HEAD -> main) first"]);
  markSynced(hub, "proj", box.head, new Date("2026-12-09T11:00:00Z"));
  git(repo, "commit", "-q", "--allow-empty", "-m", "second");
  const next = inbox(hub, "proj", git);
  assert.deepEqual([next.events.length, next.commits.length], [0, 1], "only what came after the sync");
  assert.equal(nudge(hub, repo), "");
});

test("tracon mcp: initialize, list tools, add and list over stdio", async () => {
  const hub = join(tmp, "h3");
  initHub(hub, git);
  const bin = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const child = spawn(process.execPath, [bin, "mcp"], { env: { ...process.env, TRACON_STATE: join(tmp, "state"), TRACON_HUB: hub } });
  const msgs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "hub_add", arguments: { lane: "Setup", title: "Create the Stripe account" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "hub_list", arguments: { lane: "setup" } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "hub_update", arguments: { id: "nope", done: true } } },
    { jsonrpc: "2.0", id: 6, method: "nope" },
  ];
  child.stdin.end(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
  let out = "";
  for await (const c of child.stdout) out += c;
  const replies = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(replies.map((r) => r.id), [1, 2, 3, 4, 5, 6], "no reply to the notification, nothing else on stdout");
  assert.equal(replies[0].result.serverInfo.name, "tracon-hub");
  assert.ok(replies[1].result.tools.some((t) => t.name === "hub_inbox"));
  assert.equal(JSON.parse(replies[3].result.content[0].text)[0].title, "Create the Stripe account");
  assert.equal(replies[4].result.isError, true);
  assert.equal(replies[5].error.code, -32601);
});

test("inbox and tracon mcp hub_inbox return queued answers for matching open items only", async () => {
  const hub = join(tmp, "h4");
  initHub(hub, git);
  const app = join(tmp, "app");
  const other = join(tmp, "other");
  mkdirSync(app, { recursive: true });
  mkdirSync(other, { recursive: true });
  git(app, "init", "-q", "-b", "main");
  git(app, "commit", "-q", "--allow-empty", "-m", "init");
  register(hub, app, { name: "app" });
  register(hub, other, { name: "other" });

  addItem(hub, { lane: "Decisions", id: "pick-auth", title: "Pick auth", project: "app" });
  addItem(hub, { lane: "Decisions", id: "global-q", title: "Pick license" }); // no project
  addItem(hub, { lane: "Decisions", id: "other-q", title: "Other choice", project: "other" });
  addItem(hub, { lane: "Setup", id: "moved-item", title: "Setup step", project: "app" });
  addItem(hub, { lane: "Ready", id: "agent-item", title: "Agent step", project: "app" });
  addItem(hub, { lane: "Decisions", id: "done-q", title: "Finished choice", project: "app" });
  updateItem(hub, "done-q", { done: true });

  const stateDir = join(tmp, "h4-state");
  mkdirSync(stateDir, { recursive: true });
  const a1 = { id: "pick-auth", answer: "Use passkeys", time: "2026-12-09T12:00:00.000Z", device: "local" };
  const a2 = { id: "global-q", answer: "Apache-2.0", time: "2026-12-09T12:01:00.000Z", device: "device" };
  const aOther = { id: "other-q", answer: "Keep it", time: "2026-12-09T12:02:00.000Z", device: "local" };
  const aMoved = { id: "moved-item", answer: "Ignore non-decision", time: "2026-12-09T12:02:30.000Z", device: "local" };
  const aAgent = { id: "agent-item", answer: "Ignore agent item", time: "2026-12-09T12:02:45.000Z", device: "local" };
  const aDone = { id: "done-q", answer: "Old", time: "2026-12-09T12:03:00.000Z", device: "local" };
  const aGone = { id: "missing", answer: "Ghost", time: "2026-12-09T12:04:00.000Z", device: "local" };
  writeFileSync(
    join(stateDir, "hub-answers.jsonl"),
    [JSON.stringify(a1), "corrupt line", "", JSON.stringify(a2), JSON.stringify(aOther), JSON.stringify(aMoved), JSON.stringify(aAgent), JSON.stringify(aDone), JSON.stringify(aGone)].join("\n") + "\n",
  );

  const box = inbox(hub, "app", git, stateDir);
  assert.deepEqual(box.answers, [a1, a2]);
  assert.deepEqual(inbox(hub, "app", git).answers, []);

  // Re-adding an item with the same title or id as a LOG.md entry never reuses the logged ID
  assert.equal(addItem(hub, { lane: "Decisions", title: "Finished choice", id: undefined, project: "app" }).id, "finished-choice");
  assert.throws(() => addItem(hub, { lane: "Decisions", id: "done-q", title: "Duplicate id" }), /already used/);
  updateItem(hub, "finished-choice", { done: true });
  assert.equal(addItem(hub, { lane: "Decisions", title: "Finished choice", project: "app" }).id, "finished-choice-2");

  const bin = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const child = spawn(process.execPath, [bin, "mcp"], { env: { ...process.env, TRACON_STATE: stateDir, TRACON_HUB: hub } });
  const msgs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "hub_inbox", arguments: { project: "app" } } },
  ];
  child.stdin.end(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
  let out = "";
  for await (const c of child.stdout) out += c;
  const replies = out.trim().split("\n").map((l) => JSON.parse(l));
  const mcpInbox = JSON.parse(replies[1].result.content[0].text);
  assert.deepEqual(mcpInbox.answers, [a1, a2]);
});

const captureStream = () => {
  let text = "";
  return { write: (c) => (text += String(c)), text: () => text };
};

test("isDue handles manual, exit, daily, weekly, and missing project folders", () => {
  const hub = join(tmp, "h-due");
  const stateDir = join(tmp, "h-due-state");
  initHub(hub, git);
  mkdirSync(stateDir, { recursive: true });

  const makeRepo = (name) => {
    const dir = join(tmp, `due-${name}`);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "commit", "-q", "--allow-empty", "-m", "init");
    return dir;
  };

  const manualDir = makeRepo("manual");
  const exitDir = makeRepo("exit");
  const dailyDir = makeRepo("daily");
  const weeklyDir = makeRepo("weekly");
  const goneDir = makeRepo("gone");

  register(hub, manualDir, { name: "manual-proj", cadence: "manual" });
  register(hub, exitDir, { name: "exit-proj", cadence: "exit" });
  register(hub, dailyDir, { name: "daily-proj", cadence: "daily" });
  register(hub, weeklyDir, { name: "weekly-proj", cadence: "weekly" });
  register(hub, goneDir, { name: "gone-proj", cadence: "daily" });
  rmSync(goneDir, { recursive: true, force: true });

  const t0 = new Date("2026-12-09T10:00:00.000Z");
  const headOf = (d) => git(d, "rev-parse", "HEAD").trim();
  for (const [name, dir] of [["manual-proj", manualDir], ["exit-proj", exitDir], ["daily-proj", dailyDir], ["weekly-proj", weeklyDir]]) {
    markSynced(hub, name, headOf(dir), t0);
  }
  const byName = (n) => readProjects(hub).find((p) => p.name === n);
  const noGit = () => {
    throw new Error("git should not be called before cadence interval elapses");
  };

  // Manual: never due even with captured session + commits
  capture(hub, { cwd: manualDir, session_id: "s-man" }, git, new Date("2026-12-09T11:00:00.000Z"));
  assert.equal(isDue(hub, byName("manual-proj"), git, stateDir, new Date("2026-12-20T00:00:00.000Z")), false);

  // Missing folder: skipped cleanly
  assert.equal(isDue(hub, byName("gone-proj"), git, stateDir, new Date("2026-12-20T00:00:00.000Z")), false);

  // Exit: due only when pendingEvents > 0
  assert.equal(isDue(hub, byName("exit-proj"), git, stateDir, t0), false);
  git(exitDir, "commit", "-q", "--allow-empty", "-m", "commit-only");
  assert.equal(isDue(hub, byName("exit-proj"), git, stateDir, t0), false, "commits alone do not trigger exit cadence");
  capture(hub, { cwd: exitDir, session_id: "s-exit" }, git, new Date("2026-12-09T10:05:00.000Z"));
  assert.equal(isDue(hub, byName("exit-proj"), git, stateDir, new Date("2026-12-09T10:06:00.000Z")), true);

  // Daily: <24h skipped without calling git; >=24h with nothing new skipped; >=24h with commit/event/answer is due
  const under24h = new Date(t0.getTime() + 86_400_000 - 1);
  const at24h = new Date(t0.getTime() + 86_400_000);
  assert.equal(isDue(hub, byName("daily-proj"), noGit, stateDir, under24h), false);
  assert.equal(isDue(hub, byName("daily-proj"), git, stateDir, at24h), false, "nothing new in inbox");

  // 1) New commit triggers daily
  git(dailyDir, "commit", "-q", "--allow-empty", "-m", "daily-change");
  assert.equal(isDue(hub, byName("daily-proj"), git, stateDir, at24h), true);
  markSynced(hub, "daily-proj", headOf(dailyDir), at24h);
  const at48h = new Date(at24h.getTime() + 86_400_000);
  assert.equal(isDue(hub, byName("daily-proj"), git, stateDir, at48h), false);

  // 2) New event triggers daily
  capture(hub, { cwd: dailyDir, session_id: "s-daily" }, git, new Date(at24h.getTime() + 1000));
  assert.equal(isDue(hub, byName("daily-proj"), git, stateDir, at48h), true);
  markSynced(hub, "daily-proj", headOf(dailyDir), at48h);
  const at72h = new Date(at48h.getTime() + 86_400_000);
  assert.equal(isDue(hub, byName("daily-proj"), git, stateDir, at72h), false);

  // 3) Queued hub-answers.jsonl triggers daily
  addItem(hub, { lane: "Decisions", id: "pick-db", title: "Pick DB", project: "daily-proj" });
  writeFileSync(
    join(stateDir, "hub-answers.jsonl"),
    JSON.stringify({ id: "pick-db", answer: "SQLite", time: "2026-12-12T00:00:00.000Z", device: "local" }) + "\n",
  );
  assert.equal(isDue(hub, byName("daily-proj"), git, stateDir, at72h), true);

  // Weekly: <7d skipped without calling git; >=7d with new inbox items triggers
  const under7d = new Date(t0.getTime() + 7 * 86_400_000 - 1);
  const at7d = new Date(t0.getTime() + 7 * 86_400_000);
  git(weeklyDir, "commit", "-q", "--allow-empty", "-m", "weekly-change");
  assert.equal(isDue(hub, byName("weekly-proj"), noGit, stateDir, under7d), false);
  assert.equal(isDue(hub, byName("weekly-proj"), git, stateDir, at7d), true);
});

test("acquireSyncLock blocks live PIDs, guards fresh empty files, and clears dead/stale locks", () => {
  const lockDir = join(tmp, "lock-dir");
  const lockPath = join(lockDir, "hub-sync.lock");
  const now = new Date("2026-12-09T12:00:00.000Z");

  // Acquire & block while live PID holds it (directory created 0700)
  const l1 = acquireSyncLock(lockPath, { now, isAlive: () => true });
  assert.ok(l1);
  assert.equal(statSync(lockDir).mode & 0o777, 0o700);
  const lockData1 = JSON.parse(readFileSync(lockPath, "utf8"));
  assert.equal(lockData1.pid, process.pid);
  assert.ok(typeof lockData1.token === "string" && lockData1.token.length > 0);
  assert.equal(acquireSyncLock(lockPath, { now, isAlive: () => true }), undefined, "live holder blocks");
  // release() refuses to delete if another holder owns the lock file
  writeFileSync(lockPath, JSON.stringify({ pid: 55555, token: "other", startedAt: now.toISOString() }) + "\n");
  l1.release();
  assert.equal(existsSync(lockPath), true, "release() keeps lock owned by another token");
  rmSync(lockPath, { force: true });

  // Dead PID lock is treated as stale and replaced
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(lockPath, JSON.stringify({ pid: 999999, startedAt: "2026-12-09T10:00:00.000Z" }));
  const l2 = acquireSyncLock(lockPath, { now, isAlive: (pid) => pid !== 999999 });
  assert.ok(l2);
  assert.equal(JSON.parse(readFileSync(lockPath, "utf8")).pid, process.pid);
  l2.release();

  // Recycled-PID / aged lock (> maxAgeMs) is reclaimed even if PID appears alive
  writeFileSync(lockPath, JSON.stringify({ pid: 777777, token: "old", startedAt: new Date(now.getTime() - MAX_LOCK_AGE_MS - 1).toISOString() }));
  const lAged = acquireSyncLock(lockPath, { now, isAlive: () => true });
  assert.ok(lAged);
  assert.equal(JSON.parse(readFileSync(lockPath, "utf8")).pid, process.pid);
  lAged.release();

  // Brand-new truncated/empty file (<2s old) is NOT treated as stale; >2s old IS cleared
  writeFileSync(lockPath, "");
  assert.equal(acquireSyncLock(lockPath, { now }), undefined, "fresh empty file avoids write race");
  const oldTime = new Date(Date.now() - 5000);
  utimesSync(lockPath, oldTime, oldTime);
  const l3 = acquireSyncLock(lockPath, { now });
  assert.ok(l3, "aged empty file is cleared as stale");
  l3.release();
});

test("syncDue invokes headless claude with exact args, respects locks, continues on error, and skips unconfigured hubs", () => {
  // Unconfigured / missing hub returns silently
  assert.deepEqual(syncDue({ hubDir: undefined, stateDir: join(tmp, "no-hub") }), { synced: [], skipped: [], locked: false, errors: [] });
  assert.deepEqual(syncDue({ hubDir: join(tmp, "missing-hub"), stateDir: join(tmp, "no-hub") }), { synced: [], skipped: [], locked: false, errors: [] });

  const hub = join(tmp, "h-sync");
  const stateDir = join(tmp, "h-sync-state");
  initHub(hub, git);
  mkdirSync(stateDir, { recursive: true });

  const repoA = join(tmp, "sync-a");
  const repoB = join(tmp, "sync-b");
  const repoSkip = join(tmp, "sync-skip");
  for (const d of [repoA, repoB, repoSkip]) {
    mkdirSync(d, { recursive: true });
    git(d, "init", "-q", "-b", "main");
    git(d, "commit", "-q", "--allow-empty", "-m", "init");
  }
  register(hub, repoA, { name: "alpha", cadence: "exit" });
  register(hub, repoB, { name: "beta", cadence: "exit" });
  register(hub, repoSkip, { name: "idle", cadence: "manual" });
  capture(hub, { cwd: repoA, session_id: "sa" }, git, new Date("2026-12-09T12:00:00.000Z"));
  capture(hub, { cwd: repoB, session_id: "sb" }, git, new Date("2026-12-09T12:00:00.000Z"));

  // Live lock blocks syncDue before calling claude
  const lockPath = join(stateDir, "hub-sync.lock");
  writeFileSync(lockPath, JSON.stringify({ pid: 424242, startedAt: new Date().toISOString() }));
  const blockedErr = captureStream();
  const blockedRes = syncDue({
    hubDir: hub,
    stateDir,
    git,
    isAlive: (pid) => pid === 424242,
    claude: () => {
      throw new Error("should not run while locked");
    },
    stderr: blockedErr,
  });
  assert.deepEqual(blockedRes, { synced: [], skipped: [], locked: true, errors: [] });
  assert.match(blockedErr.text(), /lock held/);
  assert.equal(existsSync(lockPath), true, "does not delete live holder's lock");

  // Stale lock (dead PID) is cleared; alpha fails (status 1), beta still runs, lock is released, alpha lastSync stays unset
  const calls = [];
  const out = captureStream();
  const err = captureStream();
  const res = syncDue({
    hubDir: hub,
    stateDir,
    git,
    env: { PATH: "/usr/bin:/bin", CUSTOM_VAR: "ok" },
    isAlive: () => false,
    stdout: out,
    stderr: err,
    claude: (args, opts) => {
      calls.push({ args, cwd: opts.cwd, env: opts.env, timeoutMs: opts.timeoutMs });
      if (opts.cwd === repoA) return { status: 1, stdout: "", stderr: "claude error" };
      return { status: 0, stdout: "ok", stderr: "" };
    },
  });
  assert.equal(existsSync(lockPath), false, "lock is released after run even when one project fails");
  assert.deepEqual(res.synced, ["beta"]);
  assert.deepEqual(res.skipped, ["idle"]);
  assert.equal(res.locked, false);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].project, "alpha");
  assert.match(err.text(), /alpha.*claude exited 1: claude error/);
  assert.equal(readProjects(hub).find((p) => p.name === "alpha").lastSync, undefined, "failed project does not advance lastSync");

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, claudeSyncArgs("alpha"));
  assert.deepEqual(calls[0].args, [
    "-p",
    "/tracon:sync alpha",
    "--no-session-persistence",
    "--tools",
    "Bash",
    "--permission-mode",
    "dontAsk",
    "--allowedTools",
    ...SYNC_ALLOWED_TOOLS,
    "--disallowedTools",
    ...SYNC_DISALLOWED_TOOLS,
  ]);
  assert.equal(calls[0].cwd, repoA);
  assert.equal(calls[0].timeoutMs, DEFAULT_SYNC_TIMEOUT_MS);
  assert.equal(calls[0].env.GIT_OPTIONAL_LOCKS, "0");
  assert.equal(calls[0].env.TRACON_HUB_SYNCING, "1");
  assert.equal(calls[0].env.TRACON_HUB, hub);
  assert.equal(calls[0].env.TRACON_STATE, stateDir);
  assert.equal(calls[1].cwd, repoB);
  assert.deepEqual(calls[1].args, claudeSyncArgs("beta"));

  // ENOENT and ETIMEDOUT claude errors handled gracefully
  const enoentRes = syncDue({
    hubDir: hub,
    stateDir,
    git,
    stderr: captureStream(),
    claude: () => ({ error: Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }) }),
  });
  assert.equal(enoentRes.errors.length, 2);
  assert.match(enoentRes.errors[0].error, /claude CLI not found/);
  assert.equal(existsSync(lockPath), false);

  const timeoutRes = syncDue({
    hubDir: hub,
    stateDir,
    git,
    timeoutMs: 1234,
    stderr: captureStream(),
    claude: () => ({ error: Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" }) }),
  });
  assert.equal(timeoutRes.errors.length, 2);
  assert.match(timeoutRes.errors[0].error, /timed out after 1234 ms/);
  assert.equal(existsSync(lockPath), false);
});

test("CLI: TRACON_HUB_SYNCING=1 short-circuits capture/nudge, and hub sync --due works end-to-end", () => {
  const cli = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const home = join(tmp, "cli-home");
  const hub = join(tmp, "cli-hub");
  const stateDir = join(tmp, "cli-state");
  const repo = join(tmp, "cli-repo");
  const stubBin = join(tmp, "cli-bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(repo, { recursive: true });
  mkdirSync(stubBin, { recursive: true });
  initHub(hub, git);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  register(hub, repo, { name: "demo", cadence: "exit" });
  writeFileSync(join(stateDir, "hub.json"), JSON.stringify({ dir: hub }));

  const cleanEnv = (extra = {}) => ({
    PATH: `${stubBin}:${process.env.PATH}`,
    HOME: home,
    TRACON_STATE: stateDir,
    TRACON_HUB: hub,
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...extra,
  });

  // Normal capture records an event; nudge prints context
  const capNormal = spawnSync(process.execPath, [cli, "hub", "capture"], {
    input: JSON.stringify({ cwd: repo, session_id: "s-normal" }),
    encoding: "utf8",
    env: cleanEnv(),
  });
  assert.equal(capNormal.status, 0);
  const beforeInbox = readFileSync(join(hub, "inbox.jsonl"), "utf8");
  assert.match(beforeInbox, /s-normal/);
  const nudgeNormal = spawnSync(process.execPath, [cli, "hub", "nudge"], {
    input: JSON.stringify({ cwd: repo }),
    encoding: "utf8",
    env: cleanEnv(),
  });
  assert.equal(nudgeNormal.status, 0);
  assert.match(nudgeNormal.stdout, /1 session in demo not synced/);

  // TRACON_HUB_SYNCING=1: capture and nudge both exit 0 with empty stdout and do NOT touch inbox.jsonl
  const capSyncing = spawnSync(process.execPath, [cli, "hub", "capture"], {
    input: JSON.stringify({ cwd: repo, session_id: "s-syncing" }),
    encoding: "utf8",
    env: cleanEnv({ TRACON_HUB_SYNCING: "1" }),
  });
  assert.deepEqual([capSyncing.status, capSyncing.stdout], [0, ""]);
  assert.equal(readFileSync(join(hub, "inbox.jsonl"), "utf8"), beforeInbox);

  const nudgeSyncing = spawnSync(process.execPath, [cli, "hub", "nudge"], {
    input: JSON.stringify({ cwd: repo }),
    encoding: "utf8",
    env: cleanEnv({ TRACON_HUB_SYNCING: "1" }),
  });
  assert.deepEqual([nudgeSyncing.status, nudgeSyncing.stdout], [0, ""]);

  // Missing --due exits 2 with usage
  const noDue = spawnSync(process.execPath, [cli, "hub", "sync"], { encoding: "utf8", env: cleanEnv() });
  assert.equal(noDue.status, 2);
  assert.match(noDue.stderr, /hub init.*sync --due \[--dry-run\]/);

  // --dry-run prints command and creates no lock file
  const dry = spawnSync(process.execPath, [cli, "hub", "sync", "--due", "--dry-run"], { encoding: "utf8", env: cleanEnv() });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, new RegExp(`would run in ${repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: claude -p "/tracon:sync demo"`));
  assert.equal(existsSync(join(stateDir, "hub-sync.lock")), false);

  // Stub claude binary invoked via `tracon hub sync --due`
  const logJson = join(tmp, "claude-invocation.json");
  const stubClaude = join(stubBin, "claude");
  writeFileSync(
    stubClaude,
    `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(logJson)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), syncing: process.env.TRACON_HUB_SYNCING, hub: process.env.TRACON_HUB, state: process.env.TRACON_STATE }));\n`,
  );
  chmodSync(stubClaude, 0o755);
  const runRes = spawnSync(process.execPath, [cli, "hub", "sync", "--due"], { encoding: "utf8", env: cleanEnv() });
  assert.equal(runRes.status, 0, runRes.stderr);
  const ran = JSON.parse(readFileSync(logJson, "utf8"));
  assert.equal(realpathSync(ran.cwd), realpathSync(repo));
  assert.deepEqual(ran.args, claudeSyncArgs("demo"));
  assert.equal(ran.syncing, "1");
  assert.equal(ran.hub, hub);
  assert.equal(ran.state, stateDir);
});

test("defaultIsAlive and acquireSyncLock reject EPERM, non-node/tracon processes, and reused PIDs", () => {
  const lstart = "Thu Dec 10 03:00:00 2026";
  const lstartMs = Date.parse(`${lstart} GMT`); // the probe stands in for `ps` run with TZ=UTC
  const okProbe = { kill0: () => {}, ps: () => `${lstart} /usr/local/bin/node\n` };

  assert.equal(defaultIsAlive(123, new Date(lstartMs).toISOString(), okProbe), true);
  assert.equal(defaultIsAlive(123, new Date(lstartMs - 5000).toISOString(), okProbe), true);
  assert.equal(defaultIsAlive(123, new Date(lstartMs).toISOString(), { kill0: () => {}, ps: () => `${lstart} /opt/homebrew/bin/tracon\n` }), true);

  // EPERM is never treated as alive
  assert.equal(
    defaultIsAlive(123, undefined, {
      kill0: () => {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      },
      ps: () => `${lstart} node\n`,
    }),
    false,
  );

  // Non-node/tracon process
  assert.equal(defaultIsAlive(123, undefined, { kill0: () => {}, ps: () => `${lstart} /usr/bin/vim\n` }), false);

  // Reused PID (> 5000 ms after lock startedAt)
  assert.equal(defaultIsAlive(123, new Date(lstartMs - 5001).toISOString(), okProbe), false);

  // acquireSyncLock passes data.startedAt to isAlive and reclaims a reused-PID lock pointing at current node PID
  const lockPath = join(tmp, "reused-lock", "hub-sync.lock");
  mkdirSync(join(tmp, "reused-lock"), { recursive: true });
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "old", startedAt: "2020-01-01T00:00:00.000Z" }));
  const seen = [];
  const lock = acquireSyncLock(lockPath, {
    now: new Date(),
    isAlive: (pid, startedAt) => {
      seen.push({ pid, startedAt });
      return defaultIsAlive(pid, startedAt);
    },
  });
  assert.ok(lock, "lock held by reused PID is reclaimed");
  assert.ok(seen.length >= 1);
  assert.deepEqual(seen[0], { pid: process.pid, startedAt: "2020-01-01T00:00:00.000Z" });
  lock.release();
});

test("CLI: hub list --json outputs open items and rejects bad flags with exit 2", () => {
  const cli = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const hub = join(tmp, "h-json");
  const stateDir = join(tmp, "h-json-state");
  initHub(hub, git);
  addItem(hub, { lane: "Ready", id: "open-1", title: "Open task", project: "p" });
  addItem(hub, { lane: "Ready", id: "done-1", title: "Done task", project: "p" });
  updateItem(hub, "done-1", { done: true });
  mkdirSync(stateDir, { recursive: true });
  const envClean = { PATH: process.env.PATH, HOME: tmp, TRACON_STATE: stateDir, TRACON_HUB: hub };

  const res = spawnSync(process.execPath, [cli, "hub", "list", "--json"], { encoding: "utf8", env: envClean });
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout);
  assert.equal(data.dir, hub);
  assert.deepEqual(data.items.map((i) => i.id), ["open-1"]);

  const badFlag = spawnSync(process.execPath, [cli, "hub", "list", "--bogus"], { encoding: "utf8", env: envClean });
  assert.equal(badFlag.status, 2);

  assert.equal(spawnSync(process.execPath, [cli, "hub", "init", "--bogus"], { encoding: "utf8", env: envClean }).status, 2);
  assert.equal(spawnSync(process.execPath, [cli, "hub", "register", "--bogus"], { encoding: "utf8", env: envClean }).status, 2);

  const missingHub = spawnSync(process.execPath, [cli, "hub", "list", "--json"], {
    encoding: "utf8",
    env: { ...envClean, TRACON_HUB: join(tmp, "does-not-exist-hub") },
  });
  assert.equal(missingHub.status, 3);
});

test("addItem, updateItem, and MCP hub_add/hub_update support after (array or string) and profile", async () => {
  const hub = join(tmp, "h-after");
  initHub(hub, git);

  const a1 = addItem(hub, { lane: "Ready", id: "step-a", title: "Step A", project: "app", after: ["prep-1", "prep-2"], profile: "fast" });
  assert.deepEqual(a1.after, ["prep-1", "prep-2"]);
  assert.equal(a1.profile, "fast");
  assert.match(read(hub, "AGENT_WORKS.md"), /\(app, after prep-1,prep-2, profile fast\)/);

  const a2 = addItem(hub, { lane: "Ready", id: "step-b", title: "Step B", after: "step-a, prep-2", profile: "deep" });
  assert.deepEqual(a2.after, ["step-a", "prep-2"]);
  assert.equal(a2.profile, "deep");

  // Preserved on lane move; cleared when empty
  const moved = updateItem(hub, "step-a", { lane: "Together" });
  assert.deepEqual(moved.after, ["prep-1", "prep-2"]);
  assert.equal(moved.profile, "fast");
  const cleared = updateItem(hub, "step-a", { after: "", profile: "" });
  assert.equal("after" in cleared, false);
  assert.equal("profile" in cleared, false);
  assert.doesNotMatch(read(hub, "AGENT_WORKS.md"), /`step-a`.*\((?:after|profile)/);

  // Invalid after / profile rejected
  assert.throws(() => addItem(hub, { lane: "Ready", title: "Bad", after: ["bad id"] }), /invalid after id/);
  assert.throws(() => addItem(hub, { lane: "Ready", title: "Bad2", profile: "a,b" }), /invalid profile/);

  // MCP hub_add and hub_update round-trip
  const bin = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const child = spawn(process.execPath, [bin, "mcp"], { env: { ...process.env, TRACON_STATE: join(tmp, "h-after-state"), TRACON_HUB: hub } });
  const msgs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "hub_add", arguments: { lane: "Ready", id: "mcp-task", title: "MCP task", after: ["step-b"], profile: "standard" } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "hub_update", arguments: { id: "mcp-task", after: "step-a,step-b", profile: "deep" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "hub_list", arguments: { lane: "Ready" } } },
  ];
  child.stdin.end(msgs.map((m) => JSON.stringify(m)).join("\n") + "\n");
  let out = "";
  for await (const c of child.stdout) out += c;
  const replies = out.trim().split("\n").map((l) => JSON.parse(l));
  const added = JSON.parse(replies[1].result.content[0].text);
  assert.deepEqual(added.after, ["step-b"]);
  assert.equal(added.profile, "standard");
  const updated = JSON.parse(replies[2].result.content[0].text);
  assert.deepEqual(updated.after, ["step-a", "step-b"]);
  assert.equal(updated.profile, "deep");
  const listed = JSON.parse(replies[3].result.content[0].text);
  const found = listed.find((i) => i.id === "mcp-task");
  assert.deepEqual(found.after, ["step-a", "step-b"]);
  assert.equal(found.profile, "deep");
});

test("CLI: tracon hub add|move|done flag parsing, --json, and deterministic exit codes", () => {
  const cli = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const home = join(tmp, "cli-amd-home");
  const hub = join(tmp, "cli-amd-hub");
  const stateDir = join(tmp, "cli-amd-state");
  mkdirSync(home, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  initHub(hub, git);
  writeFileSync(join(stateDir, "hub.json"), JSON.stringify({ dir: hub }));

  const envWithHub = { ...process.env, HOME: home, TRACON_STATE: stateDir, TRACON_HUB: hub };
  const run = (args, customEnv = envWithHub) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: customEnv });

  // Boolean flags (--urgent, --json) before/between positional args must NOT consume positionals
  const added = run([
    "hub", "add", "--urgent", "Ready", "--json", "Ship auth flow",
    "--project", "web", "--due", "2026-12-25", "--id", "ship-auth",
    "--after", "init-db,setup-oauth", "--profile", "deep", "--detail", "needs tests",
  ]);
  assert.equal(added.status, 0, added.stderr);
  const addedJson = JSON.parse(added.stdout);
  assert.equal(addedJson.ok, true);
  assert.equal(addedJson.item.id, "ship-auth");
  assert.equal(addedJson.item.lane, "Ready");
  assert.equal(addedJson.item.title, "Ship auth flow");
  assert.equal(addedJson.item.urgent, true);
  assert.equal(addedJson.item.project, "web");
  assert.equal(addedJson.item.due, "2026-12-25");
  assert.deepEqual(addedJson.item.after, ["init-db", "setup-oauth"]);
  assert.equal(addedJson.item.profile, "deep");
  assert.equal(addedJson.item.detail, "needs tests");

  // Move across files (agent -> owner)
  const moved = run(["hub", "move", "--json", "ship-auth", "Review"]);
  assert.equal(moved.status, 0, moved.stderr);
  const movedJson = JSON.parse(moved.stdout);
  assert.equal(movedJson.ok, true);
  assert.equal(movedJson.item.lane, "Review");
  assert.equal(movedJson.item.file, "owner");

  // Done logs the item and takes it off OWNER_WORKS.md
  const done = run(["hub", "done", "ship-auth", "--note", "merged locally", "--json"]);
  assert.equal(done.status, 0, done.stderr);
  const doneJson = JSON.parse(done.stdout);
  assert.equal(doneJson.ok, true);
  assert.equal(doneJson.item.logged, true);
  assert.match(read(hub, "LOG.md"), /`ship-auth` \*\*Ship auth flow\*\* \(web, due 2026-12-25, urgent, after init-db,setup-oauth, profile deep\): merged locally/);

  // Exit code 4: wrong state (already done on done & move, duplicate id on add)
  assert.equal(run(["hub", "done", "ship-auth"]).status, 4);
  assert.equal(run(["hub", "move", "ship-auth", "Ready"]).status, 4);
  assert.equal(run(["hub", "add", "Ready", "Dup", "--id", "ship-auth"]).status, 4);

  // Exit code 3: not found (missing item id, or unconfigured hub)
  assert.equal(run(["hub", "done", "does-not-exist"]).status, 3);
  assert.equal(run(["hub", "move", "does-not-exist", "Ready"]).status, 3);
  const noHubEnv = { ...process.env, HOME: home, TRACON_STATE: join(tmp, "cli-nohub-state") };
  delete noHubEnv.TRACON_HUB;
  assert.equal(run(["hub", "add", "Ready", "No hub"], noHubEnv).status, 3);
  assert.equal(run(["hub", "done", "x"], noHubEnv).status, 3);

  // Exit code 2: usage / bad args / unknown lane / invalid id / invalid due / unknown flag
  assert.equal(run(["hub", "add", "Ready"]).status, 2);
  assert.equal(run(["hub", "add", "Someday", "Bad lane"]).status, 2);
  assert.equal(run(["hub", "add", "Ready", "Bad id", "--id", "BAD_ID"]).status, 2);
  assert.equal(run(["hub", "add", "Ready", "Bad due", "--due", "2026-02-30"]).status, 2);
  assert.equal(run(["hub", "add", "Ready", "Bad flag", "--bogus"]).status, 2);
  assert.equal(run(["hub", "add", "Ready", "Missing val", "--project", "--bogus"]).status, 2);
  assert.equal(run(["hub", "add", "Ready", "Empty val", "--project", ""]).status, 2);
  assert.equal(run(["hub", "add", "Ready", "Empty eq", "--project="]).status, 2);
  const literalJsonTitle = run(["hub", "add", "Ready", "--", "--json"]);
  assert.equal(literalJsonTitle.status, 0, literalJsonTitle.stderr);
  assert.match(literalJsonTitle.stdout, /^Added /);
  assert.equal(run(["hub", "done"]).status, 2);
  assert.equal(run(["hub", "move", "ship-auth"]).status, 2);
  assert.equal(run(["hub", "move", "ship-auth", "NoLane"]).status, 2);
});

test("CLI: tracon hub answer validates decisions, writes hub-answers.jsonl via State, and returns deterministic exit codes", () => {
  const cli = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const home = join(tmp, "cli-ans-home");
  const hub = join(tmp, "cli-ans-hub");
  const stateDir = join(tmp, "cli-ans-state");
  mkdirSync(home, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  initHub(hub, git);
  writeFileSync(join(stateDir, "hub.json"), JSON.stringify({ dir: hub }));

  addItem(hub, { lane: "Decisions", id: "pick-cache", title: "Pick cache", project: "app" });
  addItem(hub, { lane: "Setup", id: "dns-setup", title: "Point DNS", project: "app" });
  addItem(hub, { lane: "Ready", id: "write-tests", title: "Write tests", project: "app" });

  const envWithHub = { ...process.env, HOME: home, TRACON_STATE: stateDir, TRACON_HUB: hub };
  const run = (args, customEnv = envWithHub) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: customEnv });

  // Exit 2: bad usage / empty / > 4000 chars
  assert.equal(run(["hub", "answer"]).status, 2);
  assert.equal(run(["hub", "answer", "pick-cache"]).status, 2);
  assert.equal(run(["hub", "answer", "pick-cache", "   "]).status, 2);
  assert.equal(run(["hub", "answer", "pick-cache", "a".repeat(4001)]).status, 2);

  // Exit 3: no hub or missing item id
  const noHubEnv = { ...process.env, HOME: home, TRACON_STATE: join(tmp, "cli-ans-nohub") };
  delete noHubEnv.TRACON_HUB;
  assert.equal(run(["hub", "answer", "pick-cache", "Redis"], noHubEnv).status, 3);
  assert.equal(run(["hub", "answer", "unknown-id", "Redis"]).status, 3);

  // Exit 4: wrong state (not an open Decision)
  assert.equal(run(["hub", "answer", "dns-setup", "Done"]).status, 4);
  assert.equal(run(["hub", "answer", "write-tests", "Go"]).status, 4);

  // Exit 0: valid answer with --device and --json
  const res = run(["hub", "answer", "--json", "pick-cache", "Use Redis", "--device", "mac-cli"]);
  assert.equal(res.status, 0, res.stderr);
  const body = JSON.parse(res.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.entry.id, "pick-cache");
  assert.equal(body.entry.answer, "Use Redis");
  assert.equal(body.entry.device, "mac-cli");
  const written = readFileSync(join(stateDir, "hub-answers.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(written.length, 1);
  assert.equal(written[0].id, "pick-cache");

  // Exit 4: already answered
  assert.equal(run(["hub", "answer", "pick-cache", "Memcached"]).status, 4);

  // Default device is "cli" when --device is omitted
  addItem(hub, { lane: "Decisions", id: "pick-license", title: "Pick license" });
  const def = run(["hub", "answer", "pick-license", "Apache-2.0", "--json"]);
  assert.equal(def.status, 0, def.stderr);
  assert.equal(JSON.parse(def.stdout).entry.device, "cli");
});

test("CLI: tracon status prints hub block with running engine, falls back when engine is down, and exits non-zero when neither exists", async () => {
  const cli = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const home = join(tmp, "cli-status-home");
  const hub = join(tmp, "cli-status-hub");
  const stateDir = join(tmp, "cli-status-state");
  mkdirSync(home, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  initHub(hub, git);
  writeFileSync(join(stateDir, "hub.json"), JSON.stringify({ dir: hub }));
  addItem(hub, { lane: "Urgent", id: "fix-prod", title: "Fix prod", project: "api", due: "2026-12-10" });
  addItem(hub, { lane: "Decisions", id: "pick-ci", title: "Pick CI", project: "api" });

  // Answer one decision via CLI so fallback reads hub-answers.jsonl
  const baseEnv = { ...process.env, HOME: home, TRACON_STATE: stateDir, TRACON_HUB: hub };
  assert.equal(spawnSync(process.execPath, [cli, "hub", "answer", "pick-ci", "GitHub Actions"], { encoding: "utf8", env: baseEnv }).status, 0);

  // Pick a guaranteed-free port so no real engine is listening
  const probe = createServer();
  await new Promise((ok) => probe.listen(0, "127.0.0.1", ok));
  const unusedPort = probe.address().port;
  await new Promise((ok) => probe.close(ok));

  // 1) Engine down + hub configured -> exits 0 with note + hub block
  const downWithHub = spawnSync(process.execPath, [cli, "status"], {
    encoding: "utf8",
    env: { ...baseEnv, TRACON_PORT: String(unusedPort) },
  });
  assert.equal(downWithHub.status, 0, downWithHub.stderr);
  assert.match(downWithHub.stdout, /not running/);
  assert.match(downWithHub.stdout, /OWNER: Urgent 1 \| Decisions 1 \| Setup 0 \| Review 0/);
  assert.match(downWithHub.stdout, /! fix-prod\s+Fix prod \(api, due 2026-12-10\)/);
  assert.match(downWithHub.stdout, /\? pick-ci\s+Pick CI \(api\)\s+\[answered: GitHub Actions\]/);

  // 2) Engine down + no hub configured -> exits 1
  const noHubEnv = { ...process.env, HOME: home, TRACON_STATE: join(tmp, "cli-status-nohub"), TRACON_PORT: String(unusedPort) };
  delete noHubEnv.TRACON_HUB;
  const downNoHub = spawnSync(process.execPath, [cli, "status"], { encoding: "utf8", env: noHubEnv });
  assert.equal(downNoHub.status, 4);
  assert.match(downNoHub.stderr, /No engine on/);

  // 3) Engine running -> prints flights + hub block from Snapshot.hub
  const mockSnap = {
    flights: [{
      flightCallsign: "CL-DEMO",
      accountTier: "pro_20",
      runtime: "claude-code",
      cwd: "/tmp/api",
      flightState: "cruising",
      fuelMetrics: { totalTokens: 1200, burnRatePerMin: 10 },
    }],
    decisions: [],
    hub: readHub(hub),
  };
  mockSnap.hub = { dir: hub, items: mockSnap.hub.items, projects: [], pending: {}, answers: [{ id: "pick-ci", answer: "GitHub Actions", time: "2026-12-09T10:00:00Z", device: "cli" }] };
  const mockServer = createServer((req, res) => {
    if (req.url === "/api/flights") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(mockSnap));
    else res.writeHead(404).end();
  });
  await new Promise((ok) => mockServer.listen(0, "127.0.0.1", ok));
  try {
    const live = await new Promise((ok, fail) => {
      const child = spawn(process.execPath, [cli, "status"], {
        env: { ...baseEnv, TRACON_PORT: String(mockServer.address().port) },
      });
      let stdout = "", stderr = "";
      child.stdout.on("data", (c) => (stdout += c));
      child.stderr.on("data", (c) => (stderr += c));
      child.on("error", fail);
      child.on("close", (status) => ok({ status, stdout, stderr }));
    });
    assert.equal(live.status, 0, live.stderr);
    assert.match(live.stdout, /TRACON ATC \| FLIGHTS: 1/);
    assert.match(live.stdout, /CL-DEMO/);
    assert.match(live.stdout, /HUB: /);
    assert.match(live.stdout, /! fix-prod/);
    assert.match(live.stdout, /\? pick-ci.*\[answered: GitHub Actions\]/);
  } finally {
    mockServer.close();
  }
});
