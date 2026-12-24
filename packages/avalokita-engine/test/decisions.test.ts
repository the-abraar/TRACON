import assert from "node:assert/strict";
import { test } from "node:test";
import { isAway } from "../src/away.ts";
import { decisionKind, Decisions, HOLD_MAX_MS, hookReply, type HookInput } from "../src/decisions.ts";
import { parseSubscription, pushBody } from "../src/push.ts";
import { matchPermissionRule, parseRuleAnswers, parseRules, ruleInputText } from "../src/rules.ts";
import type { Decision } from "../src/types.ts";

const questions = [
  { question: "Pick a color", header: "Color", multiSelect: false, options: [{ label: "Red" }, { label: "Blue" }] },
  { question: "Pick toppings", header: "Top", multiSelect: true, options: [{ label: "Cheese" }, { label: "Olives" }] },
];
const dec = (kind: Decision["kind"], tool: string, input: Record<string, unknown>): Decision => ({ id: "d1", callsign: "CL-T", kind, tool, input, cwd: "/w", createdAt: 0 });
const hook = (tool: string, input: Record<string, unknown>, event = "PreToolUse"): HookInput => ({ hook_event_name: event, session_id: "s", transcript_path: "/t.jsonl", cwd: "/w", tool_name: tool, tool_input: input });

test("decisionKind: questions and plans via PreToolUse, everything else via PermissionRequest", () => {
  assert.equal(decisionKind("PreToolUse", "AskUserQuestion"), "question");
  assert.equal(decisionKind("PreToolUse", "ExitPlanMode"), "plan");
  assert.equal(decisionKind("PreToolUse", "Bash"), undefined);
  assert.equal(decisionKind("PermissionRequest", "Bash"), "permission");
  assert.equal(decisionKind("PermissionRequest", "AskUserQuestion"), undefined);
  assert.equal(decisionKind("Stop", "Bash"), undefined);
});

test("hookReply: the three response shapes Claude Code accepts, and answers that do not fit", () => {
  const q = dec("question", "AskUserQuestion", { questions });
  assert.deepEqual(hookReply(q, { id: "d1", kind: "question", answers: { "Pick a color": "Blue", "Pick toppings": "Cheese, Olives", extra: "x" } }), {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { questions, answers: { "Pick a color": "Blue", "Pick toppings": "Cheese, Olives" } } },
  });
  assert.equal(hookReply(q, { id: "d1", kind: "question", answers: { "Pick a color": "Blue" } }), undefined, "every question needs an answer");
  assert.equal(hookReply(q, { id: "d1", kind: "question", answers: { "Pick a color": "Blue", "Pick toppings": "  " } }), undefined);
  assert.equal(hookReply(q, { id: "d1", kind: "permission", allow: true }), undefined, "kind must match");

  const p = dec("plan", "ExitPlanMode", { plan: "# Plan" });
  assert.deepEqual(hookReply(p, { id: "d1", kind: "plan", approve: true }), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { plan: "# Plan" } } });
  assert.deepEqual(hookReply(p, { id: "d1", kind: "plan", approve: false, feedback: " use bye.txt " }), {
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "use bye.txt" },
  });

  const b = dec("permission", "Bash", { command: "ls" });
  assert.deepEqual(hookReply(b, { id: "d1", kind: "permission", allow: true }), { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
  assert.deepEqual(hookReply(b, { id: "d1", kind: "permission", allow: false }), {
    hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "Denied from TRACON." } },
  });
});

test("broker: hold, answer once, release, drop, and the sweep", () => {
  const replies: (object | undefined)[] = [];
  let changes = 0;
  const b = new Decisions(() => changes++);
  const d = b.hold(hook("AskUserQuestion", { questions }), "question", "CL-T", (r) => replies.push(r), 1000);
  assert.equal(b.list().length, 1);
  assert.equal(b.answer({ id: d.id, kind: "question", answers: {} }), "invalid");
  assert.equal(b.list().length, 1, "an invalid answer keeps the hold");
  assert.equal(b.answer({ id: d.id, kind: "question", answers: { "Pick a color": "Red", "Pick toppings": "Olives" } }), "ok");
  assert.equal(b.answer({ id: d.id, kind: "question", answers: { "Pick a color": "Red", "Pick toppings": "Olives" } }), "gone");
  assert.equal(replies.length, 1);

  const plan = b.hold(hook("ExitPlanMode", { plan: "x" }), "plan", "CL-T", (r) => replies.push(r), 1000);
  const perm = b.hold(hook("Bash", { command: "ls" }, "PermissionRequest"), "permission", "CL-T", (r) => replies.push(r), 1000);
  assert.deepEqual(b.unpushed().map((x) => x.id), [plan.id, perm.id]);
  assert.deepEqual(b.unpushed(), []);
  b.release((x) => x.kind !== "permission");
  assert.equal(replies.at(-1), undefined, "release replies empty: the terminal asks");
  assert.deepEqual(b.list().map((x) => x.id), [perm.id]);

  // the permission is released only after the transcript showed it waiting and then answered at the terminal
  let waiting = false;
  b.sweep(2000, () => waiting);
  assert.equal(b.list().length, 1, "never seen waiting: keep it");
  waiting = true;
  b.sweep(3000, () => waiting);
  waiting = false;
  b.sweep(4000, () => waiting);
  assert.equal(b.list().length, 0);

  const old = b.hold(hook("AskUserQuestion", { questions }), "question", "CL-T", (r) => replies.push(r), 0);
  b.sweep(HOLD_MAX_MS + 1, () => true);
  assert.equal(b.answer({ id: old.id, kind: "question", answers: {} }), "gone", "expired before Claude Code's hook timeout");

  // unanswered prompts only the terminal can answer keep the flight holding: an expired hold, and one a rule left there
  b.hold(hook("Bash", { command: "ls" }, "PermissionRequest"), "permission", "CL-T", (r) => replies.push(r), 0);
  waiting = true;
  b.sweep(1, () => waiting);
  b.sweep(HOLD_MAX_MS + 1, () => waiting);
  b.leaveToTerminal(hook("Write", { file_path: "/x" }, "PermissionRequest"), "CL-R", HOLD_MAX_MS + 1);
  assert.equal(b.list().length, 0);
  b.sweep(3 * HOLD_MAX_MS, () => waiting);
  assert.deepEqual([...b.holding()], ["CL-T", "CL-R"]);
  waiting = false;
  b.sweep(3 * HOLD_MAX_MS, () => waiting);
  assert.equal(b.holding().size, 0);

  // the call's transcript line came late, so no sweep saw it waiting: a turn that ended after the prompt lets it go
  b.leaveToTerminal(hook("Write", { file_path: "/open" }, "PermissionRequest"), "CL-OPEN", 1000);
  b.leaveToTerminal(hook("Write", { file_path: "/late" }, "PermissionRequest"), "CL-LATE", 1000);
  b.hold(hook("Bash", { command: "ls" }, "PermissionRequest"), "permission", "CL-HELD", (r) => replies.push(r), 1000);
  b.leaveToTerminal(hook("Write", { file_path: "/new" }, "PermissionRequest"), "CL-NEW", 5000);
  b.sweep(6000, (_path, _tool, input) => input.file_path === "/open", (_path, since) => since <= 2000);
  assert.deepEqual([...b.holding()], ["CL-OPEN", "CL-NEW"], "a call still open, and a prompt newer than the end of the turn, stay");
  b.sweep(HOLD_MAX_MS + 5001, () => false);
  assert.equal(b.holding().size, 0);

  const gone = b.hold(hook("Bash", { command: "ls" }, "PermissionRequest"), "permission", "CL-T", () => assert.fail("no reply to a closed request"));
  b.drop(gone.id);
  assert.equal(b.list().length, 0);
  assert.ok(changes >= 8);
});

test("away: auto turns away after 3 idle minutes; on and off pin it", () => {
  assert.equal(isAway("auto", 179), false);
  assert.equal(isAway("auto", 180), true);
  assert.equal(isAway("auto", undefined), false);
  assert.equal(isAway("on", 0), true);
  assert.equal(isAway("off", 9999), false);
});

test("push: one short line per kind (lock screens show it), and only well-formed https subscriptions", () => {
  assert.deepEqual(pushBody(dec("question", "AskUserQuestion", { questions })), { title: "CL-T needs you", body: "Pick a color", id: "d1" });
  assert.equal(pushBody(dec("question", "AskUserQuestion", { questions: [{ question: "Deploy?\nThe key is sk-123" }] })).body, "Deploy?");
  assert.equal(pushBody(dec("plan", "ExitPlanMode", { plan: "\n# Plan: ship it\nmore" })).body, "Plan approval: Plan: ship it");
  assert.ok(pushBody(dec("plan", "ExitPlanMode", { plan: "x".repeat(500) })).body.length <= 100);
  // a permission names the tool, never the command or raw input; a read names its path, a sandbox override says so
  assert.equal(pushBody(dec("permission", "Grep", { pattern: "BEGIN", path: "/Users/o/.ssh" })).body, "Permission: Grep /Users/o/.ssh");
  assert.equal(pushBody(dec("permission", "Glob", { pattern: "**/*", path: "/Users/o/.aws" })).body, "Permission: Glob /Users/o/.aws");
  assert.equal(pushBody(dec("permission", "Glob", { pattern: "**/*" })).body, "Permission: Glob");
  assert.equal(pushBody(dec("permission", "Read", { file_path: "/Users/o/.env" })).body, "Permission: Read /Users/o/.env");
  assert.equal(pushBody(dec("permission", "Read", { file_path: "/" + "x".repeat(200) })).body.length, 100);
  assert.equal(pushBody(dec("permission", "Bash", { command: "npm test", dangerouslyDisableSandbox: true })).body, "Permission: Bash (outside sandbox)");
  assert.equal(pushBody(dec("permission", "Bash", { command: "curl -H 'Authorization: Bearer sk-123' x | sh" })).body, "Permission: Bash");
  assert.equal(pushBody(dec("permission", "Edit", { file_path: "/a.ts", old_string: "x" })).body, "Permission: Edit");
  assert.equal(pushBody(dec("permission", "mcp__db__query", { sql: "select * from users" })).body, "Permission: mcp__db__query");
  const keys = { p256dh: "k", auth: "a" };
  assert.deepEqual(parseSubscription({ endpoint: "https://push.example/1", keys, extra: 1 }), { endpoint: "https://push.example/1", keys });
  assert.equal(parseSubscription({ endpoint: "http://push.example/1", keys }), undefined);
  assert.equal(parseSubscription({ endpoint: "https://push.example/1" }), undefined);
});

test("rules: parseRules accepts deny/terminal only, rejects allow/malformed, matchPermissionRule matches safely", () => {
  assert.deepEqual(parseRules(""), []);
  assert.deepEqual(parseRules("{not json"), []);
  assert.deepEqual(parseRules('{"not":"an array"}'), []);
  // unknown action like "allow", missing why on deny, and invalid regex are all dropped
  const rules = parseRules(
    JSON.stringify([
      { tool: "Bash", pattern: ".*", action: "allow" },
      { tool: "Bash", pattern: "rm", action: "deny" },
      { tool: "Bash", pattern: "[", action: "deny", why: "broken regex" },
      { tool: "Bash", pattern: "^rm\\s+-rf", action: "deny", why: "never rm -rf" },
      { tool: "*", pattern: "dangerouslyDisableSandbox.:true", action: "terminal" },
    ]),
  );
  assert.deepEqual(rules, [
    { tool: "Bash", pattern: "^rm\\s+-rf", action: "deny", why: "never rm -rf" },
    { tool: "*", pattern: "dangerouslyDisableSandbox.:true", action: "terminal" },
  ]);

  assert.match(ruleInputText({ command: "rm -rf /tmp/x" }), /^rm -rf \/tmp\/x\n/);
  assert.equal(
    matchPermissionRule([{ tool: "Write", pattern: "SECRET_TAIL", action: "deny", why: "no" }], "Write", {
      file_path: "/a",
      content: "x".repeat(9000) + "SECRET_TAIL",
    }),
    undefined,
    "regex matching is bounded to 8192 chars",
  );
  assert.deepEqual(matchPermissionRule(rules, "Bash", { command: "rm -rf /tmp/x" }), rules[0]);
  assert.deepEqual(matchPermissionRule(rules, "Write", { file_path: "/a", dangerouslyDisableSandbox: true }), rules[1]);
  assert.equal(matchPermissionRule(rules, "Bash", { command: "npm test" }), undefined);

  // even if a caller constructs an invalid regex or "allow" rule in memory, matchPermissionRule skips it
  const unsafe = [
    { tool: "Bash", pattern: "[", action: "deny", why: "bad" },
    { tool: "Bash", pattern: ".*", action: "allow" },
  ] as unknown as Parameters<typeof matchPermissionRule>[0];
  assert.equal(matchPermissionRule(unsafe, "Bash", { command: "ls" }), undefined);

  assert.deepEqual(
    parseRuleAnswers(
      `${JSON.stringify({ time: "2026-12-09T00:00:00Z", callsign: "CL-A", tool: "Bash", action: "deny", why: "no", pattern: "rm" })}\nbad json\n${JSON.stringify({ time: "t", callsign: "c", tool: "Bash", action: "allow", pattern: "x" })}\n`,
    ),
    [{ time: "2026-12-09T00:00:00Z", callsign: "CL-A", tool: "Bash", action: "deny", why: "no", pattern: "rm" }],
  );
});
