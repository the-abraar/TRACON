import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readHub } from "../../avalokita-engine/src/hub.ts";
import { addItem, capture, inbox, initHub, markSynced, nudge, register, updateItem } from "../src/hub.js";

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
