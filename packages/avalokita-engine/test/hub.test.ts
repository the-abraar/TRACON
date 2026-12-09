import assert from "node:assert/strict";
import { test } from "node:test";
import { addLogEntry, formatItem, insertInLane, laneFile, parseItem, parseList, projectFor, type HubProject } from "../src/hub.ts";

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
