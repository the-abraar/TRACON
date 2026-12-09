import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { addLogEntry, formatItem, insertInLane, laneFile, parseItem, parseList, projectFor, readHubSnapshot, validateHubAnswer, type HubItem, type HubProject } from "../src/hub.ts";
import { State } from "../src/state.ts";

const tmp = mkdtempSync(join(tmpdir(), "tracon-engine-hub-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

test("an item line round-trips, metadata in any order", () => {
  const line = "- [ ] `fix-login` **Fix the login loop** (shop, due 2026-12-20, urgent): users bounce after OTP";
  const it = parseItem(line, "Ready", "agent")!;
  assert.deepEqual(it, { id: "fix-login", title: "Fix the login loop", done: false, lane: "Ready", file: "agent", project: "shop", due: "2026-12-20", urgent: true, detail: "users bounce after OTP" });
  assert.equal(formatItem(it), line);
  assert.equal(parseItem("- [x] `a` **B**", "Ready", "agent")?.done, true);
  assert.equal(parseItem("- [ ] **no id**", "Ready", "agent"), undefined);
  assert.equal(parseItem("- [ ] `a` **B** (urgent, shop)", "Ready", "agent")?.project, "shop");
});

test("formatItem keeps one line: newlines, ** and metadata separators can't break the format", () => {
  const line = formatItem({ id: "x", title: "Evil\n## Urgent **title**", done: false, project: "a (b), c", due: "soon", urgent: false, detail: "two\nlines" });
  assert.equal(line, "- [ ] `x` **Evil ## Urgent title** (a b c): two lines");
  assert.equal(line.split("\n").length, 1);
  assert.deepEqual(parseItem(line, "Ready", "agent")?.project, "a b c");
});

test("parseList: only lines under a known lane heading count", () => {
  const md = "# Agent works\n\n- [ ] `stray` **Not in a lane**\n\n## Ready\n\nIntro text.\n\n- [ ] `a` **A**\n\n## Notes\n\n- [ ] `b` **B**\n\n## Needs go\n- [ ] `c` **C**\n";
  assert.deepEqual(parseList(md, "agent").map((i) => [i.id, i.lane, i.line]), [["a", "Ready", 8], ["c", "Needs go", 15]]);
});

test("insertInLane: after the lane's last line, into an empty lane, or under a new heading", () => {
  const md = "# T\n\n## Ready\n\n- [ ] `a` **A**\n\n## Needs go\n";
  assert.equal(insertInLane(md, "Ready", "NEW"), "# T\n\n## Ready\n\n- [ ] `a` **A**\nNEW\n\n## Needs go\n");
  assert.equal(insertInLane(md, "Needs go", "NEW"), "# T\n\n## Ready\n\n- [ ] `a` **A**\n\n## Needs go\n\nNEW\n");
  assert.equal(insertInLane("# T\n", "Together", "NEW"), "# T\n\n## Together\n\nNEW\n");
});

test("addLogEntry: newest day first, newest entry first within a day", () => {
  let md = "# Log\n\nIntro.\n";
  md = addLogEntry(md, "2026-12-08", "- one");
  md = addLogEntry(md, "2026-12-09", "- two");
  md = addLogEntry(md, "2026-12-09", "- three");
  assert.equal(md, "# Log\n\nIntro.\n\n## 2026-12-09\n\n- three\n- two\n\n## 2026-12-08\n\n- one\n");
});

test("laneFile and projectFor", () => {
  assert.deepEqual(laneFile("needs GO"), { file: "agent", lane: "Needs go" });
  assert.deepEqual(laneFile("Decisions"), { file: "owner", lane: "Decisions" });
  assert.equal(laneFile("Someday"), undefined);
  const ps: HubProject[] = [{ name: "a", path: "/w/a", cadence: "manual" }, { name: "inner", path: "/w/a/b", cadence: "manual" }];
  assert.equal(projectFor(ps, "/w/a/b/c")?.name, "inner");
  assert.equal(projectFor(ps, "/w/a")?.name, "a");
  assert.equal(projectFor(ps, "/w/ab"), undefined, "a sibling with the same prefix is not inside");
});

test("State hubAnswers and appendHubAnswer keep 0600 permissions and skip corrupt lines", () => {
  const dir = mkdtempSync(join(tmp, "state-"));
  const st = new State(dir);
  assert.deepEqual(st.hubAnswers(), []);

  const entry = { id: "pick-db", answer: "Use SQLite", time: "2026-12-09T10:00:00.000Z", device: "local" };
  st.appendHubAnswer(entry);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "hub-answers.jsonl")).mode & 0o777, 0o600);

  appendFileSync(join(dir, "hub-answers.jsonl"), "\nnot json\n{}\n{\"id\":\"x\"}\n");
  const second = { id: "ship-it", answer: "Go ahead", time: "2026-12-09T10:01:00.000Z", device: "phone" };
  st.appendHubAnswer(second);
  assert.deepEqual(st.hubAnswers(), [entry, second]);
});

test("readHubSnapshot builds pending counts and filters answers to open items (first answer wins)", () => {
  assert.deepEqual(readHubSnapshot(undefined, [{ id: "a", answer: "yes", time: "t", device: "local" }]), {
    items: [],
    projects: [],
    pending: {},
    answers: [],
  });

  const hub = mkdtempSync(join(tmp, "hub-"));
  mkdirSync(hub, { recursive: true });
  writeFileSync(
    join(hub, "OWNER_WORKS.md"),
    "# Owner works\n\n## Decisions\n\n- [ ] `pick-db` **Choose DB** (shop): SQLite or Postgres?\n- [x] `old-q` **Already closed** (shop)\n\n## Setup\n\n- [ ] `setup-dns` **Setup DNS** (shop)\n",
  );
  writeFileSync(join(hub, "AGENT_WORKS.md"), "# Agent works\n\n## Ready\n\n- [ ] `add-tests` **Add tests** (shop)\n");
  writeFileSync(
    join(hub, "projects.json"),
    JSON.stringify({
      projects: [
        { name: "shop", path: "/tmp/shop", cadence: "daily", lastSync: "2026-12-09T09:00:00.000Z" },
        { name: "docs", path: "/tmp/docs", cadence: "manual" },
      ],
    }),
  );
  writeFileSync(
    join(hub, "inbox.jsonl"),
    [
      JSON.stringify({ time: "2026-12-09T08:00:00.000Z", project: "shop", cwd: "/tmp/shop" }),
      JSON.stringify({ time: "2026-12-09T10:00:00.000Z", project: "shop", cwd: "/tmp/shop" }),
      JSON.stringify({ time: "2026-12-09T11:00:00.000Z", project: "shop", cwd: "/tmp/shop" }),
      "bad-json-line",
      JSON.stringify({ time: "2026-12-09T07:00:00.000Z", project: "docs", cwd: "/tmp/docs" }),
    ].join("\n") + "\n",
  );

  const a1 = { id: "pick-db", answer: "SQLite", time: "2026-12-09T10:00:00.000Z", device: "local" };
  const a1Dup = { id: "pick-db", answer: "Postgres", time: "2026-12-09T10:05:00.000Z", device: "device" };
  const aClosed = { id: "old-q", answer: "stale", time: "2026-12-09T09:00:00.000Z", device: "local" };
  const aSetup = { id: "setup-dns", answer: "not a decision", time: "2026-12-09T09:00:00.000Z", device: "local" };
  const aAgent = { id: "add-tests", answer: "not a decision", time: "2026-12-09T09:00:00.000Z", device: "local" };
  const aMissing = { id: "gone", answer: "nope", time: "2026-12-09T09:00:00.000Z", device: "local" };
  const snap = readHubSnapshot(hub, [a1, a1Dup, aClosed, aSetup, aAgent, aMissing]);

  assert.equal(snap.dir, hub);
  assert.equal(snap.items.length, 4);
  assert.deepEqual(snap.pending, { shop: 2, docs: 1 });
  assert.deepEqual(snap.answers, [a1]);
});

test("parseItem and formatItem round-trip after dependencies and profile cleanly", () => {
  const line = "- [ ] `ship-v2` **Ship v2 release** (app, due 2026-12-22, urgent, after build-api,write-docs, profile deep): final checks";
  const parsed = parseItem(line, "Ready", "agent")!;
  assert.deepEqual(parsed, {
    id: "ship-v2",
    title: "Ship v2 release",
    done: false,
    lane: "Ready",
    file: "agent",
    project: "app",
    due: "2026-12-22",
    urgent: true,
    after: ["build-api", "write-docs"],
    profile: "deep",
    detail: "final checks",
  });
  assert.equal(formatItem(parsed), line);

  // When `after` is first or only metadata, comma-joined ids never leak into `project`
  const onlyAfter = parseItem("- [ ] `step-2` **Step 2** (after task-a,task-b)", "Ready", "agent")!;
  assert.deepEqual(onlyAfter.after, ["task-a", "task-b"]);
  assert.equal(onlyAfter.project, undefined);
  assert.equal("profile" in onlyAfter, false);

  const reordered = parseItem("- [ ] `step-3` **Step 3** (after task-a,task-b, profile fast, urgent, web)", "Ready", "agent")!;
  assert.deepEqual(reordered.after, ["task-a", "task-b"]);
  assert.equal(reordered.profile, "fast");
  assert.equal(reordered.project, "web");
  assert.equal(reordered.urgent, true);

  // An id named `urgent` inside comma-joined `after` stays in `after`, while `, urgent` sets the urgent flag
  const afterUrgentId = parseItem("- [ ] `step-4` **Step 4** (after task-a,urgent)", "Ready", "agent")!;
  assert.deepEqual(afterUrgentId.after, ["task-a", "urgent"]);
  assert.equal(afterUrgentId.urgent, false);
  const afterPlusUrgentFlag = parseItem("- [ ] `step-5` **Step 5** (after task-a, urgent)", "Ready", "agent")!;
  assert.deepEqual(afterPlusUrgentFlag.after, ["task-a"]);
  assert.equal(afterPlusUrgentFlag.urgent, true);

  // formatItem sanitizes parens, commas, and whitespace inside after/profile
  const sanitized = formatItem({
    id: "safe",
    title: "Safe",
    done: false,
    urgent: false,
    after: ["task-a", "bad (id),x"],
    profile: "deep\n(v2), ",
  });
  assert.equal(sanitized, "- [ ] `safe` **Safe** (after task-a,badidx, profile deep v2)");
});

test("validateHubAnswer enforces hub config, bounds, decision state, duplicates, and device sanitization", () => {
  const items: HubItem[] = [
    { id: "pick-db", title: "Pick DB", done: false, lane: "Decisions", file: "owner", urgent: false },
    { id: "closed-q", title: "Closed", done: true, lane: "Decisions", file: "owner", urgent: false },
    { id: "setup-dns", title: "Setup DNS", done: false, lane: "Setup", file: "owner", urgent: false },
    { id: "agent-task", title: "Agent task", done: false, lane: "Ready", file: "agent", urgent: false },
  ];
  const now = new Date("2026-12-09T15:00:00.000Z");

  assert.equal(validateHubAnswer({ dir: undefined, items, answers: [], id: "pick-db", answer: "SQLite" }).ok, false);
  const noHub = validateHubAnswer({ dir: undefined, items, answers: [], id: "pick-db", answer: "SQLite" });
  assert.equal(noHub.ok ? "" : noHub.code, "no_hub");

  for (const bad of [{ id: "", answer: "ok" }, { id: "pick-db", answer: "   " }, { id: "pick-db", answer: "x".repeat(4001) }]) {
    const r = validateHubAnswer({ dir: "/tmp/hub", items, answers: [], ...bad });
    assert.equal(r.ok ? "" : r.code, "bad_input");
  }

  const missing = validateHubAnswer({ dir: "/tmp/hub", items, answers: [], id: "nope", answer: "ok" });
  assert.equal(missing.ok ? "" : missing.code, "not_found");

  for (const id of ["closed-q", "setup-dns", "agent-task"]) {
    const r = validateHubAnswer({ dir: "/tmp/hub", items, answers: [], id, answer: "ok" });
    assert.equal(r.ok ? "" : r.code, "not_decision", id);
  }

  const ok = validateHubAnswer({
    dir: "/tmp/hub",
    items,
    answers: [],
    id: "pick-db",
    answer: "  Use SQLite  ",
    device: "  term\n1  ",
    defaultDevice: "cli",
    now,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.entry, { id: "pick-db", answer: "Use SQLite", time: "2026-12-09T15:00:00.000Z", device: "term 1" });
  }

  const fallback = validateHubAnswer({ dir: "/tmp/hub", items, answers: [], id: "pick-db", answer: "SQLite", defaultDevice: "cli", now });
  assert.equal(fallback.ok && fallback.entry.device, "cli");

  const dup = validateHubAnswer({
    dir: "/tmp/hub",
    items,
    answers: [{ id: "pick-db", answer: "SQLite", time: "2026-12-09T14:00:00.000Z", device: "local" }],
    id: "pick-db",
    answer: "Postgres",
  });
  assert.equal(dup.ok ? "" : dup.code, "already_answered");
});
