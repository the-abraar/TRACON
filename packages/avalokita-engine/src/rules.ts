import type { PermissionRule, RuleAnswer } from "./types.ts";

const TARGET_KEYS = ["command", "CommandLine", "file_path", "notebook_path", "path", "TargetFile", "AbsolutePath", "pattern", "query", "url"];
const MAX_RULE_TEXT = 8192;

function candidates(input: Record<string, unknown> | undefined): string[] {
  const out: string[] = [];
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const k of TARGET_KEYS) {
      const v = input[k];
      if (typeof v === "string" && v) out.push(v.slice(0, MAX_RULE_TEXT));
    }
  }
  try {
    const json = JSON.stringify(input ?? {}).slice(0, MAX_RULE_TEXT);
    if (json) out.push(json);
  } catch {
    /* unserializable input: match targets only */
  }
  return out;
}

/** Primary target string(s) and serialized JSON for `tool_input` rule matching. */
export function ruleInputText(input: Record<string, unknown> | undefined): string {
  return candidates(input).join("\n");
}

/**
 * Parses `rules.json` (array or `{ rules: [...] }`). Only `"deny"` (with `why`) and `"terminal"` are accepted;
 * malformed JSON, invalid regexes, or unknown actions such as `"allow"` are skipped so rules fail open.
 */
export function parseRules(raw: string): PermissionRule[] {
  if (!raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { rules?: unknown }).rules)
      ? (parsed as { rules: unknown[] }).rules
      : undefined;
  if (!list) return [];

  const out: PermissionRule[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.tool !== "string" || !r.tool || typeof r.pattern !== "string" || !r.pattern) continue;
    try {
      new RegExp(r.pattern);
    } catch {
      continue;
    }
    if (r.action === "deny") {
      if (typeof r.why !== "string" || !r.why.trim()) continue;
      out.push({ tool: r.tool, pattern: r.pattern, action: "deny", why: r.why.trim() });
    } else if (r.action === "terminal") {
      out.push({ tool: r.tool, pattern: r.pattern, action: "terminal" });
    }
  }
  return out;
}

/** First matching rule for a permission prompt, or undefined. Invalid regexes or non-closed actions are safely skipped. */
export function matchPermissionRule(
  rules: readonly PermissionRule[],
  toolName: string,
  toolInput: Record<string, unknown> | undefined = {},
): PermissionRule | undefined {
  const texts = candidates(toolInput);
  for (const r of rules) {
    if (r.tool !== "*" && r.tool !== toolName) continue;
    if (r.action !== "deny" && r.action !== "terminal") continue;
    let re: RegExp;
    try {
      re = new RegExp(r.pattern);
    } catch {
      continue;
    }
    if (texts.some((t) => re.test(t))) return r;
  }
  return undefined;
}

/** Parses `rule-answers.jsonl` lines, skipping blank or corrupt entries. */
export function parseRuleAnswers(raw: string): RuleAnswer[] {
  return raw.split("\n").flatMap((l) => {
    if (!l.trim()) return [];
    try {
      const x = JSON.parse(l) as Partial<RuleAnswer> | null;
      if (
        x &&
        typeof x === "object" &&
        typeof x.time === "string" &&
        typeof x.callsign === "string" &&
        typeof x.tool === "string" &&
        (x.action === "deny" || x.action === "terminal") &&
        typeof x.pattern === "string"
      ) {
        return [{ time: x.time, callsign: x.callsign, tool: x.tool, action: x.action, ...(typeof x.why === "string" ? { why: x.why } : {}), pattern: x.pattern }];
      }
      return [];
    } catch {
      return [];
    }
  });
}
