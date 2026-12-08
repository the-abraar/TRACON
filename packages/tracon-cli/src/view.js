// Plain-text rendering of an airspace snapshot, shared by `tracon status` and the TUI.
export const SQ = { pro_20: "SQ-20", team_100: "SQ-100", max: "SQ-MAX", api_usage: "SQ-API", gemini: "SQ-AGY" };
export const HEAD = ["SQUAWK", "CALLSIGN", "RUNTIME", "STATE", "CURRENT TOOL", "TOKENS (BURN/MIN) COST"];
const WIDTHS = [8, 16, 12, 15, 26];
// same text as the Flight Deck's usd(): dollars at API prices
const usd = (n) => (n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`);
const k = (n) => (n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
// Agent-written text (commands, paths, labels) must not carry terminal escapes that could redraw what the owner sees.
const clean = (s) => String(s ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, "·");

export const row = (...c) => c.map((v, i) => clean(v).padEnd(WIDTHS[i] ?? 0)).join(" ");
export const summary = (flights) => `TRACON ATC | FLIGHTS: ${flights.length} | HOLDING: ${flights.filter((f) => f.flightState === "holding").length}`;
export const flightRow = (f) =>
  row(SQ[f.accountTier], f.flightCallsign, f.runtime, f.flightState.toUpperCase(), f.activeTool?.name ?? "-", `${k(f.fuelMetrics.totalTokens)} (${k(f.fuelMetrics.burnRatePerMin)})${f.fuelMetrics.costUsd === undefined ? "" : ` ${usd(f.fuelMetrics.costUsd)}`}`);

/** "  uses: skill:x ×2, mcp:y ×1" for a flight that called skills, agents or MCP servers, most used first; else undefined. */
export const usesLine = (f) =>
  f.uses && clean(`  uses: ${Object.entries(f.uses).sort((a, b) => b[1] - a[1]).map(([key, n]) => `${key} ×${n}`).join(", ")}`);

/** HOLDING and TCAS lines. Both flights of a collision carry the warning; each pair is printed once. */
export function alertLines(flights) {
  const out = flights.filter((f) => f.flightState === "holding").map((f) => clean(`HOLDING: ${f.flightCallsign} in ${f.cwd} is waiting on you.`));
  const pairs = new Set();
  for (const f of flights.filter((f) => f.collisionWarning)) {
    const { conflictingFlight: other, sharedFile } = f.collisionWarning;
    const key = [f.flightCallsign, other].sort().join(" ") + " " + sharedFile;
    if (!pairs.has(key)) out.push(clean(`TCAS: ${f.flightCallsign} and ${other} both wrote ${sharedFile} in the last 5 min.`));
    pairs.add(key);
  }
  return out;
}

/** What a held permission is about: the tool, a sandbox override first (so trimming never drops it), then its target. */
function permissionLine(d) {
  const i = d.input;
  const target = (d.tool === "Grep" || d.tool === "Glob") && typeof i.pattern === "string" ? `${i.pattern} in ${i.path ?? "cwd"}` : (i.command ?? i.file_path ?? "");
  return `${d.tool}${i.dangerouslyDisableSandbox === true ? " (outside sandbox)" : ""} ${target}`.trim();
}

/** One line per decision a hook is holding for an answer from a paired device. */
export function heldLines(decisions = [], now = Date.now()) {
  return decisions.map((d) => {
    const what = d.kind === "question" ? d.input.questions?.[0]?.question : d.kind === "plan" ? "plan approval" : permissionLine(d);
    return `HELD: ${d.callsign} ${d.kind}: ${clean(what).slice(0, 80)} (${Math.round((now - d.createdAt) / 60_000)}m)`;
  });
}

/** One line per trace node: turns flush left, their tools and subagents indented. */
export function traceLine(n) {
  const secs = n.end ? `${((n.end - n.start) / 1000).toFixed(1)}s` : "running";
  return `${n.kind === "turn" ? "" : "  "}${clean(n.label)}  ${secs}${n.tokens ? `  ${k(n.tokens)} tok` : ""}`;
}
