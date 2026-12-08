import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { weekly } from "../src/weekly.js";

// Fixtures follow the shape of Claude Code 2.1.x transcripts (main + subagents/agent-*.jsonl); __REPO__ is a temp git repo.
const tmp = mkdtempSync(join(tmpdir(), "tracon-weekly-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const fixture = (f) => readFileSync(fileURLToPath(new URL(`fixtures/weekly/${f}`, import.meta.url)), "utf8");
const write = (f, s) => (mkdirSync(dirname(f), { recursive: true }), writeFileSync(f, s));
const git = (repo, ...args) => {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
};
const sh = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });

const home = join(tmp, "home"), repo = join(tmp, "repo"), SID = "1111bbbb-2222-3333-4444-555566667777";
mkdirSync(repo, { recursive: true });
sh(repo, "init", "-q", "-b", "main");
sh(repo, "commit", "-q", "--allow-empty", "-m", "one");
sh(repo, "branch", "agent/done"); // at main's tip: merged
sh(repo, "worktree", "add", "-q", "-b", "agent/open", join(repo, ".claude/worktrees/open"));
sh(join(repo, ".claude/worktrees/open"), "commit", "-q", "--allow-empty", "-m", "unmerged");
const proj = join(home, ".claude-biz", "projects", "-repo");
write(join(proj, `${SID}.jsonl`), fixture("session.jsonl").replaceAll("__REPO__", repo));
write(join(proj, SID, "subagents", "agent-a1.jsonl"), fixture("subagent.jsonl").replaceAll("__REPO__", repo));
const logFile = join(tmp, "LOG.md");
write(logFile, "# Log\n\n## 2026-12-02: something else\n\n- another project\n\n## 2026-10-01: old\n\n- `agent/done` in repo\n");
const now = Date.parse("2026-12-04T00:00:00Z");

test("weekly aggregates sessions, active time, tools and edits per repo, across subagents and worktree cwds", () => {
  const md = weekly({ home, now, logFile, git }).join("\n");
  // 30+30+30+10+20 s between lines; the 2 h gap before the last line is idle. The Nov 1 lines are outside the window.
  assert.match(md, new RegExp(`\\| ${repo} \\| 1 \\| 0h02 \\| 5 \\| 2 \\|`));
  assert.match(md, /1 repos, 1 session-repo pairs, 0h02 active, 5 tool calls, 2 files edited\./);
  assert.doesNotMatch(md, /SECRET-PROMPT-TEXT|old\.md|notes\/a\.md/);
});

test("weekly lists agent branches and worktrees with merged state, and flags what LOG.md misses", () => {
  const md = weekly({ home, now, logFile, git }).join("\n");
  assert.match(md, /\| `agent\/done` \| yes \|/);
  assert.match(md, /\| `agent\/open` \| no \|/);
  assert.match(md, /\| \.claude\/worktrees\/open \| `agent\/open` \| no \|/);
  assert.equal(md.match(/branch `agent\/open` is not in LOG\.md/g)?.length, 1); // branch and its worktree: one flag
  assert.doesNotMatch(md, /branch `agent\/done` is not/); // logged, even in an older entry
  assert.match(md, /2 files edited in 1 sessions, but no LOG\.md entry since 2026-11-27 names `repo`/);
});

test("weekly leaves skipped paths out and works without a LOG.md", () => {
  const md = weekly({ home, now, skip: [repo], git }).join("\n");
  assert.match(md, /^0 repos/m);
  assert.doesNotMatch(md, /Not in/);
});
