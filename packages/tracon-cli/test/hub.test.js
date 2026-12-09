import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
