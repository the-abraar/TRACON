import assert from "node:assert/strict";
import { test } from "node:test";
import type { Account, Decision, FlightPacket, HubItem, HubSnapshot, RuleAnswer, TraceNode } from "../../avalokita-engine/src/types.ts";
import { ALERT_COOLDOWN_MS, newlyHolding, notifyHolding } from "../src/components/alerts/holding.ts";
import { buildHubLanes, hubAttentionCount, hubPanelMode, isOverdue, isUrgentItem } from "../src/components/hub/hubLanes.ts";
import { COL_W, MIN_GROUP, ROW_H, duration, layoutTrace } from "../src/components/radar/layout.ts";
import { enablePush } from "../src/lib/push.ts";
import { gap, sortAccounts } from "../src/components/fleet/sortAccounts.ts";

test("layoutTrace: a column per turn, children stacked, sideways turn edges", () => {
  const trace: TraceNode[] = [
    { id: "turn-1", kind: "turn", label: "Turn 1", turn: "turn-1", start: 0, end: 10 },
    { id: "tool-a", kind: "tool", label: "Read", turn: "turn-1", parent: "turn-1", start: 1, end: 2 },
    { id: "turn-2", kind: "turn", label: "Turn 2", turn: "turn-2", parent: "turn-1", start: 11 },
    { id: "tool-b", kind: "tool", label: "Bash", turn: "turn-2", parent: "turn-2", start: 12 },
    { id: "sub-x", kind: "subagent", label: "Explore", turn: "turn-1", parent: "tool-a", start: 3, end: 9 },
    { id: "tool-c", kind: "tool", label: "Edit", turn: "turn-2", parent: "gone", start: 13 },
  ];
  const { nodes, edges } = layoutTrace(trace);
  assert.deepEqual(
    nodes.map((n) => [n.id, n.position.x, n.position.y]),
    [["turn-1", 0, 0], ["tool-a", 0, ROW_H], ["turn-2", COL_W, 0], ["tool-b", COL_W, ROW_H], ["sub-x", 0, 2 * ROW_H], ["tool-c", COL_W, 2 * ROW_H]],
  );
  assert.deepEqual(
    edges.map((e) => [e.source, e.target, e.sourceHandle, e.targetHandle, e.animated]),
    [
      ["turn-1", "tool-a", "b", "t", false],
      ["turn-1", "turn-2", "r", "l", true],
      ["turn-2", "tool-b", "b", "t", true],
      ["tool-a", "sub-x", "b", "t", false],
    ],
    "edges to unknown parents are dropped",
  );
});

test("layoutTrace: runs of same-action calls fold into one group node that keeps their edges", () => {
  const tool = (id: string, label: string, action: TraceNode["action"], parent: string, end?: number): TraceNode => ({
    id, kind: "tool", label, turn: "turn-1", parent, start: Number(id.slice(1)), ...(end === undefined ? {} : { end }), action, detail: `/f/${id}`,
  });
  const trace: TraceNode[] = [
    { id: "turn-1", kind: "turn", label: "Turn 1", turn: "turn-1", start: 0 },
    tool("t1", "Read", "read", "turn-1", 2),
    tool("t2", "Read", "read", "turn-1", 3), // two reads: below MIN_GROUP, left alone
    tool("t3", "Edit", "write", "t2", 9),
    tool("t4", "Edit", "write", "t3", 8), // parallel with t5
    tool("t5", "Write", "write", "t3", 7),
    tool("t6", "Bash", "bash", "t5"),
    { id: "sub-x", kind: "subagent", label: "Explore", turn: "turn-1", parent: "t4", start: 5 },
  ];
  assert.equal(MIN_GROUP, 3);
  const { nodes, edges } = layoutTrace(trace);
  assert.deepEqual(nodes.map((n) => [n.id, n.position.y / ROW_H]), [["turn-1", 0], ["t1", 1], ["t2", 2], ["group-t3", 3], ["t6", 4], ["sub-x", 5]]);
  const g = nodes.find((n) => n.id === "group-t3")!.data;
  assert.deepEqual(g.node, { id: "group-t3", kind: "tool", label: "Edit, Write ×3", turn: "turn-1", parent: "t2", start: 3, end: 9, action: "write", detail: "3 files" });
  assert.deepEqual(g.members!.map((m) => m.id), ["t3", "t4", "t5"]);
  assert.deepEqual(edges.map((e) => `${e.source}->${e.target}`), ["turn-1->t1", "turn-1->t2", "t2->group-t3", "group-t3->t6", "group-t3->sub-x"]);
  assert.equal(layoutTrace([...trace.slice(0, 5), tool("t5", "Write", "write", "t3")]).nodes.at(-1)!.data.node.end, undefined, "a running member keeps the group running");
});

test("duration formats ms, seconds and minutes", () => {
  assert.deepEqual([duration(450), duration(4200), duration(125_000)], ["450ms", "4.2s", "2m05s"]);
});

const flight = (callsign: string, flightState: FlightPacket["flightState"]): FlightPacket => ({
  id: callsign,
  timestamp: "2026-01-01T00:00:00Z",
  flightCallsign: callsign,
  accountTier: "pro_20",
  runtime: "claude-code",
  cwd: "/w",
  flightState,
  subagents: [],
  fuelMetrics: { inputTokens: 0, outputTokens: 0, totalTokens: 0, burnRatePerMin: 0 },
});

test("newlyHolding: alerts on entry into holding, once per cooldown", () => {
  const last = new Map<string, number>();
  const prev = new Map([["A", "tool_executing" as const], ["B", "holding" as const]]);
  const flights = [flight("A", "holding"), flight("B", "holding"), flight("C", "holding"), flight("D", "cruising")];
  assert.deepEqual(newlyHolding(prev, flights, last, 1000).map((f) => f.flightCallsign), ["A", "C"], "B was already holding");
  last.set("A", 1000);
  const flapped = new Map([["A", "tool_executing" as const]]);
  assert.deepEqual(newlyHolding(flapped, [flight("A", "holding")], last, 1000 + ALERT_COOLDOWN_MS - 1), [], "inside the cooldown");
  assert.equal(newlyHolding(flapped, [flight("A", "holding")], last, 1000 + ALERT_COOLDOWN_MS).length, 1);
});

test("questionAnswer: picks and Other text joined like Claude Code's dialog; undefined until every question is answered", async () => {
  const { questionAnswer, permissionTarget, permissionBody, permissionDiff } = await import("../src/components/decisions/answer.ts");
  const d = {
    id: "d1",
    callsign: "CL-T",
    kind: "question" as const,
    tool: "AskUserQuestion",
    cwd: "/w",
    createdAt: 0,
    input: {
      questions: [
        { question: "Color", options: [{ label: "Red" }, { label: "Blue" }] },
        { question: "Toppings", multiSelect: true, options: [{ label: "Cheese" }, { label: "Olives" }] },
      ],
    },
  };
  assert.equal(questionAnswer(d, { Color: ["Red"] }, {}), undefined);
  assert.deepEqual(questionAnswer(d, { Color: ["Red"], Toppings: ["Cheese", "Olives"] }, { Toppings: " basil " }), {
    id: "d1",
    kind: "question",
    answers: { Color: "Red", Toppings: "Cheese, Olives, basil" },
  });
  assert.deepEqual(questionAnswer(d, { Color: ["Red"], Toppings: [] }, { Color: "teal", Toppings: "none" }), { id: "d1", kind: "question", answers: { Color: "teal", Toppings: "none" } });
  assert.equal(permissionTarget({ ...d, kind: "permission", tool: "Bash", input: { command: "ls -la", description: "List" } }), "ls -la");
  const perm = { ...d, kind: "permission" as const };
  assert.equal(permissionBody({ ...perm, tool: "Write", input: { file_path: "/a", content: "hi\nthere" } }), "hi\nthere");
  assert.equal(permissionBody({ ...perm, tool: "Edit", input: { file_path: "/a", old_string: "a", new_string: "c" } }), undefined);
  const diff = (old_string: string, new_string: string) =>
    permissionDiff({ ...perm, tool: "Edit", input: { file_path: "/a", old_string, new_string } })?.map((l) => l.op + l.text);
  assert.deepEqual(diff("a\nb", "c"), ["-a", "-b", "+c"]);
  assert.deepEqual(diff("x\nold\ny\nz", "x\nnew\nmore\ny\nz"), [" x", "-old", "+new", "+more", " y", " z"], "shared lines are context");
  assert.deepEqual(diff("a\na", "a\na\na"), [" a", " a", "+a"], "head and tail never overlap");
  assert.equal(permissionDiff({ ...perm, tool: "Write", input: { file_path: "/a", content: "x" } }), undefined);
  const multi = (edits: unknown) => permissionDiff({ ...perm, tool: "MultiEdit", input: { file_path: "/a", edits } })?.map((l) => l.op + l.text);
  assert.deepEqual(multi([{ old_string: "a", new_string: "b" }, { old_string: "x\ny", new_string: "x\nz" }]), ["@@ edit 1 of 2", "-a", "+b", "@@ edit 2 of 2", " x", "-y", "+z"]);
  assert.equal(multi([{ old_string: "a" }]), undefined, "a malformed edit shows no diff");
  assert.equal(multi("nope"), undefined);
  assert.deepEqual(multi([{ old_string: "a", new_string: "b", replace_all: true }]), ["@@ edit 1 of 1, every match", "-a", "+b"]);
  assert.deepEqual(permissionDiff({ ...perm, tool: "Edit", input: { file_path: "/a", old_string: "a", new_string: "b", replace_all: true } })?.map((l) => l.op + l.text), ["@@ edit, every match", "-a", "+b"]);
  assert.equal(permissionTarget({ ...perm, tool: "mcp__gh__create_issue", input: { path: "o/r", body: "b" } }), '{\n  "path": "o/r",\n  "body": "b"\n}', "MCP input shown whole");
  assert.equal(permissionBody({ ...perm, tool: "Bash", input: { command: "ls" } }), undefined);
  assert.equal(permissionTarget({ ...d, kind: "permission", tool: "X", input: { a: 1 } }), '{\n  "a": 1\n}');
});

test("permission card: shows where a Grep or Glob reads, every other input field, and a sandbox override", async () => {
  const { permissionTarget, permissionExtras } = await import("../src/components/decisions/answer.ts");
  const d = (tool: string, input: Record<string, unknown>) => ({ id: tool, callsign: "CL-T", kind: "permission" as const, tool, cwd: "/w", createdAt: 0, input });
  assert.equal(permissionTarget(d("Grep", { pattern: "BEGIN", path: "/Users/o/.ssh" })), "BEGIN in /Users/o/.ssh");
  assert.equal(permissionTarget(d("Glob", { pattern: "**/*" })), "**/* in cwd");
  assert.deepEqual(permissionExtras(d("Grep", { pattern: "x", path: "/p", glob: "*.pem", "-i": true })), ["glob: *.pem", "-i: true"]);
  assert.deepEqual(permissionExtras(d("Bash", { command: "ls", description: "List", timeout: 5 })), ["timeout: 5"]);
  assert.deepEqual(permissionExtras(d("Write", { file_path: "/a", content: "x" })), [], "the content is shown as the body");
  assert.deepEqual(permissionExtras(d("Edit", { file_path: "/a", old_string: "a", new_string: "b", replace_all: true })), [], "the diff shows these");
  assert.deepEqual(permissionExtras(d("mcp__gh__x", { path: "o/r", body: "b" })), [], "MCP input is shown whole already");

  // the rendered card, server-side, so a field the helpers return but the card drops is caught too
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const vite = await createServer({ root: new URL("..", import.meta.url).pathname, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  try {
    const { DecisionInbox } = await vite.ssrLoadModule("/src/components/decisions/DecisionInbox.tsx");
    const card = (tool: string, input: Record<string, unknown>) => renderToStaticMarkup(createElement(DecisionInbox, { decisions: [d(tool, input)] }));
    assert.match(card("Grep", { pattern: ".", path: "/Users/o/.ssh" }), /\. in \/Users\/o\/\.ssh/);
    assert.match(card("Glob", { pattern: "**/*", path: "/Users/o/.aws" }), /\/Users\/o\/\.aws/);
    assert.match(card("Grep", { pattern: ".", glob: "*.pem" }), /glob: \*\.pem/);
    assert.match(card("Bash", { command: "npm test", dangerouslyDisableSandbox: true }), /Runs outside the sandbox/);
    assert.doesNotMatch(card("Bash", { command: "npm test" }), /sandbox/i);
  } finally {
    await vite.close();
  }
});

test("savePairToken: takes the token from a pasted pair link or bare token, rejects anything else", async () => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null } });
  const { savePairToken, token } = await import("../src/lib/remote.ts");
  const t = "ab".repeat(32);
  assert.equal(savePairToken(` https://mac.tail0.ts.net/#pair=${t}\n`), true);
  assert.equal(token(), t);
  assert.equal(savePairToken("cd".repeat(32)), true);
  assert.equal(token(), "cd".repeat(32));
  for (const bad of ["", "https://mac.tail0.ts.net/", `#pair=${t}x`, "ab".repeat(31), `x${t}`]) assert.equal(savePairToken(bad), false, bad);
  assert.equal(token(), "cd".repeat(32));
});

test("sortAccounts: best or worst first, accounts without the data last", () => {
  const acc = (profile: string, five?: number, resetsAt?: string, tokens = 0): Account => ({
    profile, tier: "pro_20", tokens, ...(five === undefined ? {} : { fiveHour: { pct: five, resetsAt } }),
  });
  const list = [acc("A", 80, "2026-01-01T05:00:00Z", 10), acc("B"), acc("C", 20, "2026-01-01T01:00:00Z", 30), acc("D", 50, undefined, 20)];
  const names = (key: Parameters<typeof sortAccounts>[1], worst: boolean) => sortAccounts(list, key, worst).map((a) => a.profile).join("");
  assert.equal(names("fiveLeft", false), "CDAB", "most 5-hour quota left first");
  assert.equal(names("fiveLeft", true), "ADCB");
  assert.equal(names("fiveReset", false), "CABD", "soonest reset first; no reset time last");
  assert.equal(names("tokens", true), "CDAB", "most tokens first");
  assert.equal(names("profile", false), "ABCD");
  assert.equal(names("profile", true), "DCBA");
  assert.equal(gap("fiveReset", list[2], list[0]), 4 * 3600_000);
  assert.equal(gap("fiveLeft", list[0], list[2]), 60);
  assert.equal(gap("fiveLeft", list[0], list[1]), undefined, "no data, no gap");
  assert.equal(gap("profile", list[0], list[2]), undefined);
});

test("api: a 401 clears the stored token and reloads into the pair form", async () => {
  const store = new Map([["tracon.token", "a".repeat(64)]]);
  let reloaded = 0;
  const stub = {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    document: { querySelector: () => null },
    location: { reload: () => reloaded++ },
    fetch: async () => new Response("{}", { status: 401 }),
  };
  for (const [k, value] of Object.entries(stub)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const { api, token } = await import("../src/lib/remote.ts");
  assert.equal((await api("/api/flights")).status, 401);
  assert.equal(token(), undefined);
  assert.equal(reloaded, 1);
});

test("wsUrl/wsProtocols: the credential rides in the subprotocol, never in the socket URL", async () => {
  const store = new Map<string, string>();
  let meta: string | undefined;
  const stub = {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    document: { querySelector: () => (meta === undefined ? null : { content: meta }) },
    location: { protocol: "https:", host: "mac.tail0.ts.net" },
  };
  for (const [k, value] of Object.entries(stub)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const { wsProtocols, wsUrl } = await import("../src/lib/remote.ts");
  store.set("tracon.token", "ab".repeat(32));
  assert.equal(wsUrl(), "wss://mac.tail0.ts.net/ws", "a paired device: no ?t= in the URL");
  assert.deepEqual(wsProtocols(), ["tracon", "ab".repeat(32)]);
  store.clear();
  meta = "cd".repeat(32);
  assert.deepEqual(wsProtocols(), ["tracon", "cd".repeat(32)], "the Mac's own deck sends the secret from its page");
  store.set("tracon.token", "ab".repeat(32));
  assert.deepEqual(wsProtocols(), ["tracon", "cd".repeat(32)], "the local port wants the secret even if a token was saved");
  store.clear();
  meta = undefined;
  assert.deepEqual(wsProtocols(), ["tracon"]);
});

test("readSettings: saved values win, anything invalid falls back to the defaults", async () => {
  const { DEFAULTS, readSettings } = await import("../src/lib/settings.ts");
  assert.deepEqual(readSettings(null), DEFAULTS);
  assert.deepEqual(readSettings("{not json"), DEFAULTS);
  assert.deepEqual(readSettings('{"handover":false,"handoverPct":80}'), { handover: false, handoverPct: 80 });
  assert.deepEqual(readSettings('{"handover":"yes","handoverPct":5}'), DEFAULTS);
});

test("hubLanes: urgent flag, due <= 3 days, overdue, > 3 days excluded, deduplication, and attention count", () => {
  const today = "2026-12-09";
  const mk = (id: string, lane: string, file: "owner" | "agent", extra: Partial<HubItem> = {}): HubItem => ({
    id,
    title: id,
    done: false,
    lane,
    file,
    urgent: false,
    ...extra,
  });
  const items: HubItem[] = [
    mk("u-lane", "Urgent", "owner"),
    mk("u-flag", "Setup", "owner", { urgent: true }),
    mk("due-3", "Ready", "agent", { due: "2026-12-12", urgent: true }), // matches both urgent flag and due <= 3d
    mk("due-3", "Ready", "agent", { due: "2026-12-12", urgent: true }), // duplicate id
    mk("overdue", "Review", "owner", { due: "2026-12-07" }),
    mk("due-4", "Ready", "agent", { due: "2026-12-13" }), // > 3 days: excluded from urgent
    mk("closed-urgent", "Urgent", "owner", { done: true }),
    mk("d-open", "Decisions", "owner"),
    mk("d-answered", "Decisions", "owner"),
    mk("needs-go", "Needs go", "agent"),
    mk("together", "Together", "agent"),
    mk("waiting", "Waiting on owner", "agent"),
  ];

  assert.equal(isOverdue(items[4]!, today), true);
  assert.equal(isOverdue(items[2]!, today), false);
  assert.equal(isUrgentItem(items[5]!, today), false);
  assert.equal(isUrgentItem(items[6]!, today), false);

  const lanes = buildHubLanes(items, today);
  assert.deepEqual(lanes.urgent.map((i) => i.id), ["u-lane", "u-flag", "due-3", "overdue"]);
  assert.deepEqual(lanes.decisions.map((i) => i.id), ["d-open", "d-answered"]);
  assert.deepEqual(lanes.owner.Setup.map((i) => i.id), ["u-flag"]);
  assert.deepEqual(lanes.owner.Review.map((i) => i.id), ["overdue"]);
  assert.deepEqual(lanes.agent.Ready.map((i) => i.id), ["due-3", "due-3", "due-4"]);
  assert.deepEqual(lanes.agent["Needs go"].map((i) => i.id), ["needs-go"]);
  assert.deepEqual(lanes.agent.Together.map((i) => i.id), ["together"]);
  assert.deepEqual(lanes.agent["Waiting on owner"].map((i) => i.id), ["waiting"]);

  const snap: HubSnapshot = {
    dir: "/tmp/hub",
    items,
    projects: [],
    pending: {},
    answers: [{ id: "d-answered", answer: "Use option A", time: "2026-12-09T10:00:00Z", device: "local-deck" }],
  };
  assert.equal(hubAttentionCount(snap, today), 5, "4 urgent + 1 unanswered decision");
  assert.equal(hubAttentionCount({ items: [], projects: [], pending: {}, answers: [] }, today), 0);

  assert.equal(hubPanelMode({ online: false, local: true, hasToken: false, hasHub: false }), "connecting");
  assert.equal(hubPanelMode({ online: false, local: false, hasToken: true, hasHub: false }), "connecting");
  assert.equal(hubPanelMode({ online: false, local: false, hasToken: false, hasHub: false }), "pair");
  assert.equal(hubPanelMode({ online: true, local: true, hasToken: false, hasHub: false }), "hub");
  assert.equal(hubPanelMode({ online: false, local: true, hasToken: false, hasHub: true }), "hub");
});

test("HubView & FleetBar SSR: unconfigured state, live vs queued decision badges, answered state, and switcher badge", async () => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const vite = await createServer({ root: new URL("..", import.meta.url).pathname, configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
  try {
    const { HubView } = await vite.ssrLoadModule("/src/components/hub/HubView.tsx");
    const { FleetBar } = await vite.ssrLoadModule("/src/components/fleet/FleetBar.tsx");

    const unconfigured = renderToStaticMarkup(createElement(HubView, { hub: { items: [], projects: [], pending: {}, answers: [] }, decisions: [] }));
    assert.match(unconfigured, /No hub configured yet\. Run .*tracon hub init.* to create one\./);
    assert.doesNotMatch(unconfigured, /tracon-setup|tracon-sync/);

    const hub: HubSnapshot = {
      dir: "/tmp/demo-hub",
      projects: [{ name: "shop", path: "/tmp/shop", cadence: "daily", lastSync: "2026-12-09T09:00:00Z" }],
      pending: { shop: 3 },
      items: [
        { id: "pick-auth", title: "Pick auth method", done: false, lane: "Decisions", file: "owner", project: "shop", urgent: true, detail: "OAuth or passkeys?" },
        { id: "pick-name", title: "Pick package name", done: false, lane: "Decisions", file: "owner", project: "shop", urgent: false },
        { id: "dns-setup", title: "Point DNS", done: false, lane: "Setup", file: "owner", urgent: false, due: "2026-12-10" },
        { id: "ship-docs", title: "Write API docs", done: false, lane: "Ready", file: "agent", project: "shop", urgent: false },
      ],
      answers: [{ id: "pick-name", answer: "tracon-hub", time: "2026-12-09T10:00:00Z", device: "local-deck" }],
    };
    const liveDecisions: Decision[] = [
      { id: "live-1", callsign: "CL-DEMO", kind: "permission", tool: "Bash", input: { command: "npm test" }, cwd: "/tmp/shop", createdAt: Date.now() },
    ];
    const html = renderToStaticMarkup(createElement(HubView, { hub, decisions: liveDecisions, today: "2026-12-09" }));
    assert.match(html, /shop/);
    assert.match(html, /daily/);
    assert.match(html, /3 pending/);
    assert.match(html, /LIVE · HELD PROMPT/);
    assert.match(html, /QUEUED · FROM FILE/);
    assert.match(html, /Answered \(queued for sync\):.*tracon-hub/);
    assert.match(html, /Answer for Pick auth method/);
    assert.doesNotMatch(html, /Answer for Pick package name/, "answered decision hides input form");
    assert.match(html, /URGENT · 2/);
    assert.match(html, /SETUP · 1/);
    assert.match(html, /READY · 1/);
    assert.match(html, /NEEDS GO · 0/);
    assert.match(html, /TOGETHER · 0/);
    assert.match(html, /WAITING ON OWNER · 0/);

    const bar = renderToStaticMarkup(createElement(FleetBar, { flights: [], online: true, view: "radar", onView: () => {}, hubBadge: 2 }));
    assert.match(bar, /RADAR/);
    assert.match(bar, /HUB/);
    assert.match(bar, /2 hub items need attention/);

    // AccountsRail SSR: roomPerDay and NEXT badge
    const { AccountsRail } = await vite.ssrLoadModule("/src/components/fleet/AccountsRail.tsx");
    const rail = renderToStaticMarkup(
      createElement(AccountsRail, {
        initialMenu: "accounts",
        settings: null,
        accounts: [
          { profile: "BIZ", tier: "team_100", tokens: 500, fiveHour: { pct: 20 }, weekly: { pct: 50 }, roomPerDay: 12.5, nextToUse: true },
          { profile: "", tier: "pro_20", tokens: 100 },
        ],
      }),
    );
    assert.match(rail, /~12\.5%\/d/);
    assert.match(rail, /NEXT/);

    // DecisionInbox & HubView SSR: why each held decision waits and auto-release time left
    const { DecisionInbox } = await vite.ssrLoadModule("/src/components/decisions/DecisionInbox.tsx");
    const qDec: Decision = {
      id: "q1",
      callsign: "CL-A",
      kind: "question",
      tool: "AskUserQuestion",
      input: { questions: [{ question: "Proceed?", options: [{ label: "Yes" }] }] },
      cwd: "/tmp/p",
      createdAt: 0,
    };
    const pDec: Decision = {
      id: "p1",
      callsign: "CL-A",
      kind: "permission",
      tool: "Bash",
      input: { command: "ls" },
      cwd: "/tmp/p",
      createdAt: 0,
    };
    const inboxAway = renderToStaticMarkup(createElement(DecisionInbox, { decisions: [qDec, pDec], away: true, now: 360_000 }));
    assert.match(inboxAway, /waiting on phone answer · auto-release in 52m/);
    assert.match(inboxAway, /waiting on phone answer or terminal · auto-release in 52m/);
    const inboxDesk = renderToStaticMarkup(createElement(DecisionInbox, { decisions: [qDec], away: false, now: 360_000 }));
    assert.match(inboxDesk, /waiting on handing back to terminal · auto-release in 52m/);

    // FlightCard SSR: shows matching callsign's rule-made answers only
    const { FlightCard } = await vite.ssrLoadModule("/src/components/fleet/FlightCard.tsx");
    const ruleAnswers: RuleAnswer[] = [
      { time: new Date().toISOString(), callsign: "CL-A", tool: "Bash", action: "deny", why: "No rm -rf", pattern: "^rm" },
      { time: new Date().toISOString(), callsign: "CL-OTHER", tool: "Write", action: "terminal", pattern: "/etc" },
    ];
    const cardHtml = renderToStaticMarkup(
      createElement(FlightCard, { f: flight("CL-A", "cruising"), maxBurn: 100, selected: false, onTrace: () => {}, ruleAnswers }),
    );
    assert.match(cardHtml, /RULE DENY/);
    assert.match(cardHtml, /No rm -rf/);
    assert.doesNotMatch(cardHtml, /RULE TERMINAL/);
  } finally {
    await vite.close();
  }
});

/** Stands in for browser globals during one test. */
const withGlobals = async (globals: Record<string, unknown>, run: () => unknown) => {
  const old = Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  for (const [k, value] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  try {
    await run();
  } finally {
    for (const [k, d] of old) d ? Object.defineProperty(globalThis, k, d) : Reflect.deleteProperty(globalThis, k);
  }
};

test("notifyHolding: a browser that refuses `new Notification` (Chrome on Android) does not throw", async () => {
  let tried = 0;
  class Notification {
    static permission = "granted";
    constructor() {
      tried++;
      throw new TypeError("Illegal constructor");
    }
  }
  await withGlobals({ Notification }, () => notifyHolding([{ flightCallsign: "BIZ-1", cwd: "/x", runtime: "claude" } as unknown as FlightPacket]));
  assert.equal(tried, 1);
});

test("enablePush: closing the permission prompt leaves push off, only a refusal blocks it", async () => {
  for (const [answer, want] of [["default", "off"], ["denied", "blocked"]])
    await withGlobals(
      { navigator: { serviceWorker: {} }, window: { PushManager: class {} }, Notification: { requestPermission: async () => answer } },
      async () => assert.equal(await enablePush(), want),
    );
});
