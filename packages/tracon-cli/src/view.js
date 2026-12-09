import { HOLD_MAX_MS } from "../../avalokita-engine/src/types.ts";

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

/** ACCOUNTS summary block: profile, 5h/weekly %, room/day, and [NEXT] on the best account to use. */
export function accountLines(accounts = []) {
  if (!accounts.length) return [];
  const rows = accounts.map((a) => {
    const label = clean(a.kind === "agy" ? `agy:${a.profile || "default"}` : a.profile || "default");
    const five = a.fiveHour ? `${Math.round(a.fiveHour.pct)}%` : "n/a";
    const week = a.weekly ? `${Math.round(a.weekly.pct)}%` : "n/a";
    const room = a.roomPerDay !== undefined ? `~${a.roomPerDay.toFixed(1)}%/d` : "n/a";
    const next = a.nextToUse ? " [NEXT]" : "";
    return clean(`  ${label.padEnd(12)} 5h ${five.padEnd(4)} wk ${week.padEnd(4)} room/day ${room}${next}`);
  });
  return ["ACCOUNTS", ...rows];
}

/** HOLDING and TCAS lines. Both flights of a collision carry the warning; each pair is printed once. */
export function alertLines(flights, decisions = [], away = true) {
  const byCallsign = new Map();
  for (const d of decisions) if (!byCallsign.has(d.callsign)) byCallsign.set(d.callsign, d);
  const out = flights
    .filter((f) => f.flightState === "holding")
    .map((f) => {
      const d = byCallsign.get(f.flightCallsign);
      const why = !d
        ? "you"
        : d.kind === "permission"
          ? "phone answer or terminal"
          : away
            ? "phone answer"
            : "handing back to terminal";
      return clean(`HOLDING: ${f.flightCallsign} in ${f.cwd} is waiting on ${why}.`);
    });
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
export function heldLines(decisions = [], now = Date.now(), away = true) {
  return decisions.map((d) => {
    const what = d.kind === "question" ? d.input.questions?.[0]?.question : d.kind === "plan" ? "plan approval" : permissionLine(d);
    const waited = Math.max(0, Math.round((now - d.createdAt) / 60_000));
    const left = Math.max(0, Math.round((HOLD_MAX_MS - (now - d.createdAt)) / 60_000));
    const reason = d.kind === "permission" ? "phone answer or terminal" : away ? "phone answer" : "handing back to terminal";
    return `HELD: ${d.callsign} ${d.kind}: ${clean(what).slice(0, 80)} (${waited}m, ${left}m left · waiting on ${reason})`;
  });
}

/** Recent rule-made answers (deny or terminal) for `tracon status`. */
export function ruleAnswerLines(ruleAnswers = [], callsign) {
  const list = callsign ? ruleAnswers.filter((r) => r.callsign === callsign) : ruleAnswers;
  return list.map((r) =>
    clean(`RULE ${String(r.action).toUpperCase()}: ${r.callsign} ${r.tool}${r.why ? ` — ${r.why}` : ""} (${r.pattern})`),
  );
}

/** One line per trace node: turns flush left, their tools and subagents indented. */
export function traceLine(n) {
  const secs = n.end ? `${((n.end - n.start) / 1000).toFixed(1)}s` : "running";
  return `${n.kind === "turn" ? "" : "  "}${clean(n.label)}  ${secs}${n.tokens ? `  ${k(n.tokens)} tok` : ""}`;
}
