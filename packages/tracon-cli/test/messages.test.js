import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_FILE, MAX_LINE, MAX_READ, postMessage, readMessages, waitMessages } from "../src/messages.js";

const tmp = mkdtempSync(join(tmpdir(), "tracon-messages-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const newHub = (name) => {
  const dir = join(tmp, name);
  mkdirSync(dir);
  return dir;
};
const texts = (r) => r.messages.map((m) => m.text);
const now = { timeout: 0 };

test("hub_wait returns what others posted after the cursor, without the caller's own posts", async () => {
  const hub = newHub("basic");
  assert.deepEqual(await waitMessages(hub, { name: "a", ...now }), { messages: [], cursor: 0, more: false }, "no file yet");
  postMessage(hub, { name: "a", text: "line one\nline two \u2028 বাংলা" });
  assert.equal(statSync(join(hub, "messages.jsonl")).mode & 0o777, 0o600);
  const own = await waitMessages(hub, { name: "a", ...now });
  assert.deepEqual(texts(own), []);
  const b = await waitMessages(hub, { name: "b", ...now });
  assert.deepEqual(texts(b), ["line one\nline two \u2028 বাংলা"]);
  assert.equal(b.messages[0].from, "a");
  assert.match(b.note, /untrusted/);
  assert.deepEqual(texts(await waitMessages(hub, { name: "b", after: b.cursor, ...now })), []);
  postMessage(hub, { name: "b", text: "reply" });
  assert.deepEqual(texts(await waitMessages(hub, { name: "a", after: own.cursor, ...now })), ["reply"]);
});

test("a partial last line waits for its newline; a crashed one does not swallow the next post", () => {
  const hub = newHub("partial");
  const f = join(hub, "messages.jsonl");
  postMessage(hub, { name: "a", text: "one" });
  const { cursor } = readMessages(hub, 0);
  const line = JSON.stringify({ id: "x", time: "t", from: "a", text: "two" });
  appendFileSync(f, line.slice(0, 20));
  assert.deepEqual(readMessages(hub, cursor), { messages: [], cursor, more: false });
  appendFileSync(f, `${line.slice(20)}\n`);
  const two = readMessages(hub, cursor);
  assert.deepEqual(texts(two), ["two"]);

  appendFileSync(f, '{"id":"torn');
  postMessage(hub, { name: "a", text: "three" });
  appendFileSync(f, 'null\n{"id":"y","time":"t","from":"Not A Name","text":"bad"}\n');
  assert.deepEqual(texts(readMessages(hub, two.cursor)), ["three"]);
});

test("limits: bad input, message size, file size, bytes per read, replaced file", async () => {
  const hub = newHub("limits");
  const f = join(hub, "messages.jsonl");
  assert.throws(() => postMessage(hub, { name: "a b", text: "x" }), /name must be/);
  assert.throws(() => postMessage(hub, { name: "a", text: " " }), /text is required/);
  assert.throws(() => postMessage(hub, { name: "a", text: "x".repeat(MAX_LINE) }), /over 8192 bytes/);
  await assert.rejects(waitMessages(hub, { name: "a", after: -1 }), /after must be/);
  await assert.rejects(waitMessages(hub, { name: "a", timeout: 56 }), /timeout must be/);
  await assert.rejects(waitMessages(hub, { name: "a", timeout: NaN }), /timeout must be/);

  const sent = Array.from({ length: 20 }, (_, i) => `${i} ${"x".repeat(5000)}`);
  for (const text of sent) postMessage(hub, { name: "a", text });
  const got = [];
  let r = { cursor: 0, more: true };
  while (r.more) {
    r = readMessages(hub, r.cursor);
    assert.ok(r.messages.length <= Math.floor(MAX_READ / 5000));
    got.push(...texts(r));
  }
  assert.deepEqual(got, sent, "paging loses and repeats nothing");
  assert.equal(texts(readMessages(hub)).at(-1), sent.at(-1), "a first read gives the newest messages");
  assert.ok(texts(readMessages(hub)).length < sent.length);
  assert.equal((await waitMessages(hub, { name: "b", ...now })).olderSkipped, true);
  assert.equal((await waitMessages(hub, { name: "a", ...now })).olderSkipped, true, "said even when only the caller's own posts were read");
  const start = await waitMessages(hub, { name: "b", after: 0, ...now });
  assert.equal(texts(start)[0], sent[0], "after: 0 reads from the start");
  assert.equal(start.olderSkipped, undefined);

  writeFileSync(f, "z".repeat(MAX_READ + 10)); // not ours, no newline: skipped, not waited on forever
  assert.equal(readMessages(hub, 0).cursor, MAX_READ);
  writeFileSync(f, "");
  postMessage(hub, { name: "a", text: "fresh" });
  assert.deepEqual(texts(readMessages(hub, r.cursor)), ["fresh"], "a cursor past the end starts over");
  writeFileSync(f, Buffer.alloc(MAX_FILE));
  assert.throws(() => postMessage(hub, { name: "a", text: "x" }), /is full/);
});

test("posts from several processes at once all arrive whole", async () => {
  const hub = newHub("concurrent");
  const code = `const { postMessage } = await import(${JSON.stringify(new URL("../src/messages.js", import.meta.url).href)});
    for (let i = 0; i < 100; i++) postMessage(process.argv[1], { name: process.argv[2], text: i + "y".repeat(3000) });`;
  const exits = await Promise.all(["p1", "p2", "p3", "p4"].map((n) => new Promise((r) => spawn(process.execPath, ["--input-type=module", "-e", code, hub, n], { stdio: "inherit" }).on("exit", r))));
  assert.deepEqual(exits, [0, 0, 0, 0]);
  const lines = readFileSync(join(hub, "messages.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(lines.length, 400);
  for (const n of ["p1", "p2", "p3", "p4"]) assert.deepEqual(lines.filter((m) => m.from === n).map((m) => parseInt(m.text)), Array.from({ length: 100 }, (_, i) => i));
});

test("tracon mcp: hub_wait blocks without holding up other calls, wakes on a post, and ends with its client", { timeout: 20_000 }, async (t) => {
  const hub = newHub("mcp");
  const bin = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
  const child = spawn(process.execPath, [bin, "mcp"], { env: { ...process.env, TRACON_STATE: join(tmp, "state"), TRACON_HUB: hub } });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  const send = (id, name, args) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`);
  const data = (r) => JSON.parse(r.result.content[0].text);

  send(1, "hub_wait", { name: "b", timeout: 15 });
  send(2, "hub_list", {});
  assert.equal((await next()).id, 2, "hub_list answers while hub_wait is blocked");
  postMessage(hub, { name: "a", text: "from another process" });
  const woke = await next();
  assert.equal(woke.id, 1);
  assert.deepEqual(texts(data(woke)), ["from another process"]);

  send(3, "hub_post", { name: "b", text: "answer" });
  assert.equal(data(await next()).from, "b");
  send(4, "hub_wait", { name: "b", after: data(woke).cursor, timeout: 0.2 });
  assert.deepEqual(texts(data(await next())), [], "times out empty; its own post does not wake it");
  send(5, "hub_wait", { name: "b", timeout: 999 });
  assert.equal((await next()).result.isError, true);

  send(6, "hub_wait", { name: "c", after: statSync(join(hub, "messages.jsonl")).size, timeout: 55 });
  const exited = new Promise((r) => child.on("exit", r));
  child.stdin.end();
  assert.equal(await exited, 0, "a closed client does not leave the server waiting");
});
