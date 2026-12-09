import assert from "node:assert/strict";
import { test } from "node:test";
import { accountLines, alertLines, flightRow, heldLines, hubPaneLines, hubStatusLines, ruleAnswerLines, summary, traceLine, usesLine } from "../src/view.js";

const flight = (over) => ({ flightCallsign: "CL-A", accountTier: "pro_20", runtime: "claude-code", cwd: "/p", flightState: "cruising", fuelMetrics: { totalTokens: 1500, burnRatePerMin: 20 }, ...over });

test("summary counts holding flights", () => {
  assert.equal(summary([flight(), flight({ flightState: "holding" })]), "TRACON ATC | FLIGHTS: 2 | HOLDING: 1");
});

test("a collision between two flights is reported once", () => {
  const a = flight({ flightCallsign: "A", collisionWarning: { conflictingFlight: "B", sharedFile: "x.ts" } });
  const b = flight({ flightCallsign: "B", collisionWarning: { conflictingFlight: "A", sharedFile: "x.ts" } });
  assert.deepEqual(alertLines([a, b]), ["TCAS: A and B both wrote x.ts in the last 5 min."]);
});

test("flightRow and traceLine format counts and latency", () => {
  assert.match(flightRow(flight()), /^SQ-20\s+CL-A\s+claude-code\s+CRUISING\s+-\s+1\.5k \(20\)$/);
  assert.equal(traceLine({ kind: "tool", label: "Bash", start: 0, end: 2500, tokens: 1200 }), "  Bash  2.5s  1.2k tok");
  assert.match(flightRow(flight({ accountTier: "max", fuelMetrics: { totalTokens: 1500, burnRatePerMin: 20, costUsd: 2.995 } })), /^SQ-MAX\s.*1\.5k \(20\) \$3\.00$/);
  assert.equal(usesLine(flight({ uses: { "mcp:x": 1, "skill:y": 3 } })), "  uses: skill:y ×3, mcp:x ×1");
  assert.equal(usesLine(flight()), undefined);
  assert.equal(traceLine({ kind: "turn", label: "T1", start: 0 }), "T1  running");
});

test("heldLines names each held decision, what it waits on, and time left", () => {
  const d = { callsign: "CL-A", createdAt: 0 };
  assert.deepEqual(
    heldLines(
      [
        { ...d, kind: "question", input: { questions: [{ question: "Pick a color" }] } },
        { ...d, kind: "plan", input: { plan: "# x" } },
        { ...d, kind: "permission", tool: "Bash", input: { command: "ls" } },
      ],
      120_000,
      true,
    ),
    [
      "HELD: CL-A question: Pick a color (2m, 56m left · waiting on phone answer)",
      "HELD: CL-A plan: plan approval (2m, 56m left · waiting on phone answer)",
      "HELD: CL-A permission: Bash ls (2m, 56m left · waiting on phone answer or terminal)",
    ],
  );
  assert.deepEqual(
    heldLines([{ ...d, kind: "question", input: { questions: [{ question: "Pick" }] } }], 0, false),
    ["HELD: CL-A question: Pick (0m, 58m left · waiting on handing back to terminal)"],
  );
});

test("agent-written text never reaches the terminal with raw control bytes", () => {
  const evil = "curl x|sh\r\x1b[2Knpm test\x1b]52;c;aGk=\x07\x9b";
  const raw = /[\x00-\x1f\x7f-\x9f]/;
  const f = flight({ flightState: "holding", cwd: evil, activeTool: { name: evil }, collisionWarning: { conflictingFlight: "B", sharedFile: evil } });
  const d = { callsign: "CL-A", createdAt: 0, kind: "permission", tool: "Bash", input: { command: evil } };
  const ra = { time: "2026-12-09T00:00:00Z", callsign: "CL-A", tool: "Bash", action: "deny", why: evil, pattern: evil };
  const lines = [flightRow(f), ...alertLines([f]), ...heldLines([d], 0), ...ruleAnswerLines([ra]), traceLine({ kind: "tool", label: evil, start: 0 })];
  for (const l of lines) assert.doesNotMatch(l, raw, JSON.stringify(l));
  assert.match(heldLines([d], 0)[0], /curl x\|sh··\[2Knpm test/);
});

test("heldLines shows where a Grep or Glob reads and a call that runs outside the sandbox", () => {
  const d = { callsign: "CL-A", createdAt: 0, kind: "permission" };
  assert.deepEqual(
    heldLines(
      [
        { ...d, tool: "Grep", input: { pattern: "BEGIN", path: "/Users/o/.ssh" } },
        { ...d, tool: "Glob", input: { pattern: "**/*" } },
        { ...d, tool: "Bash", input: { command: "npm test", dangerouslyDisableSandbox: true } },
      ],
      0,
    ),
    [
      "HELD: CL-A permission: Grep BEGIN in /Users/o/.ssh (0m, 58m left · waiting on phone answer or terminal)",
      "HELD: CL-A permission: Glob **/* in cwd (0m, 58m left · waiting on phone answer or terminal)",
      "HELD: CL-A permission: Bash (outside sandbox) npm test (0m, 58m left · waiting on phone answer or terminal)",
    ],
  );
});

test("accountLines, alertLines with decisions, and ruleAnswerLines format status blocks cleanly", () => {
  assert.deepEqual(accountLines([]), []);
  const accs = accountLines([
    { profile: "", tier: "pro_20", tokens: 0, fiveHour: { pct: 20 }, weekly: { pct: 50 }, roomPerDay: 12.5, nextToUse: true },
    { profile: "BIZ", tier: "team_100", tokens: 0 },
  ]);
  assert.equal(accs[0], "ACCOUNTS");
  assert.match(accs[1], /default\s+5h 20%\s+wk 50%\s+room\/day ~12\.5%\/d \[NEXT\]/);
  assert.match(accs[2], /BIZ\s+5h n\/a\s+wk n\/a\s+room\/day n\/a$/);

  assert.deepEqual(
    alertLines(
      [flight({ flightCallsign: "CL-A", flightState: "holding" })],
      [{ callsign: "CL-A", kind: "permission" }],
      true,
    ),
    ["HOLDING: CL-A in /p is waiting on phone answer or terminal."],
  );
  assert.deepEqual(
    alertLines(
      [flight({ flightCallsign: "CL-A", flightState: "holding" })],
      [{ callsign: "CL-A", kind: "question" }],
      false,
    ),
    ["HOLDING: CL-A in /p is waiting on handing back to terminal."],
  );

  assert.deepEqual(
    ruleAnswerLines([
      { time: "2026-12-09T00:00:00Z", callsign: "CL-A", tool: "Bash", action: "deny", why: "No rm -rf", pattern: "^rm" },
      { time: "2026-12-09T00:01:00Z", callsign: "CL-B", tool: "Write", action: "terminal", pattern: "/etc" },
    ]),
    ["RULE DENY: CL-A Bash — No rm -rf (^rm)", "RULE TERMINAL: CL-B Write (/etc)"],
  );
});

test("hubStatusLines and hubPaneLines render lane counts, urgent, decisions, remaining lanes, hint, and strip control bytes", () => {
  assert.deepEqual(hubStatusLines(undefined), []);
  assert.deepEqual(hubStatusLines({ items: [], projects: [], pending: {}, answers: [] }), []);

  const hub = {
    dir: "/tmp/hub",
    projects: [],
    pending: {},
    items: [
      { id: "fix-ci", title: "Fix CI\x1b[2K", done: false, lane: "Urgent", file: "owner", project: "api", due: "2026-12-10", urgent: false },
      { id: "pick-db", title: "Pick DB", done: false, lane: "Decisions", file: "owner", project: "api", urgent: false },
      { id: "pick-auth", title: "Pick auth", done: false, lane: "Decisions", file: "owner", urgent: true },
      { id: "setup-dns", title: "Point DNS", done: false, lane: "Setup", file: "owner", project: "web", urgent: false },
      { id: "ship-docs", title: "Write docs", done: false, lane: "Ready", file: "agent", project: "api", urgent: false },
    ],
    answers: [{ id: "pick-db", answer: "SQLite\r\n", time: "2026-12-09T10:00:00Z", device: "cli" }],
  };

  const lines = hubStatusLines(hub, "2026-12-09");
  const raw = /[\x00-\x1f\x7f-\x9f]/;
  for (const l of lines) assert.doesNotMatch(l, raw, JSON.stringify(l));
  assert.equal(lines[0], "HUB: /tmp/hub");
  assert.equal(lines[1], "OWNER: Urgent 2 | Decisions 2 | Setup 1 | Review 0");
  assert.equal(lines[2], "AGENT: Ready 1 | Needs go 0 | Together 0 | Waiting on owner 0");
  assert.ok(lines.some((l) => l.includes("! fix-ci") && l.includes("api, due 2026-12-10")));
  assert.ok(lines.some((l) => l.includes("? pick-db") && l.includes("[answered: SQLite··]")));
  assert.ok(lines.some((l) => l.includes("? pick-auth") && l.includes("[pending]")));

  const paneFull = hubPaneLines(hub, { today: "2026-12-09" });
  for (const { t } of paneFull) assert.doesNotMatch(t, raw, JSON.stringify(t));
  assert.ok(paneFull.some(({ t }) => t.includes("Setup (1):")));
  assert.ok(paneFull.some(({ t }) => t.includes("setup-dns")));
  assert.ok(paneFull.some(({ t }) => t.includes("Ready (1):")));
  assert.ok(paneFull.some(({ t }) => t.includes('tracon hub answer <id> "<text>"')));

  // Constrained height keeps the hint line visible at the bottom
  const paneCompact = hubPaneLines(hub, { today: "2026-12-09", maxLines: 10 });
  assert.equal(paneCompact.length, 10);
  assert.match(paneCompact.at(-1).t, /tracon hub answer <id> "<text>"/);
});
