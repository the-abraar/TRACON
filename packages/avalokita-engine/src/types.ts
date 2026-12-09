import type { HubSnapshot } from "./hub.ts";
export type { HubFile, HubItem, HubProject, HubSnapshot } from "./hub.ts";

// FlightPacket is copied verbatim from PLAN.md section 3.3; the UI imports this file too.
export type FlightState = "preflight" | "cruising" | "tool_executing" | "holding" | "landed" | "aborted";
export type ToolAction = "read" | "write" | "bash" | "subagent" | "other";
export type AccountTier = "pro_20" | "team_100" | "max" | "api_usage" | "gemini";

export interface FlightPacket {
  id: string;
  timestamp: string;
  flightCallsign: string;
  accountTier: AccountTier;
  runtime: "claude-code" | "antigravity" | "opencode";
  pid?: number;
  cwd: string;
  flightState: FlightState;
  activeTool?: {
    name: string;
    action: ToolAction;
    targetFile?: string;
    details?: string;
  };
  subagents: {
    id: string;
    role: string;
    state: string;
  }[];
  fuelMetrics: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    burnRatePerMin: number;
    quotaPercentage?: number;
    /** $ at API prices, cache reads and writes included; absent when no response had a known model price */
    costUsd?: number;
  };
  /** how often this flight called each skill, agent type and MCP server: "skill:x", "agent:Explore", "mcp:caveman" */
  uses?: Record<string, number>;
  collisionWarning?: {
    conflictingFlight: string;
    sharedFile: string;
  };
}

/** One node of a flight's execution DAG (GET /api/trace?flight=<callsign>). Times are epoch ms; no `end` = still running. */
export interface TraceNode {
  id: string;
  kind: "turn" | "tool" | "subagent";
  label: string;
  /** the turn column this node belongs to (a turn's own id for turn nodes) */
  turn: string;
  /** edge source: previous turn, previous tool batch, or the spawning tool */
  parent?: string;
  start: number;
  end?: number;
  tokens?: number;
  action?: ToolAction;
  detail?: string;
}

/** What a parser extracts from one transcript line, independent of runtime. */
export type ParsedEvent =
  | { kind: "prompt"; ts: number; cwd?: string; text?: string }
  | { kind: "thinking"; ts: number; cwd?: string; usage?: Usage }
  | { kind: "tool_use"; ts: number; cwd?: string; usage?: Usage; tools: ToolCall[] }
  | { kind: "tool_result"; ts: number; cwd?: string; toolUseIds: string[]; running?: boolean }
  | { kind: "turn_end"; ts: number; cwd?: string; usage?: Usage }
  | { kind: "holding"; ts: number; cwd?: string };

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** Usage is keyed so the normalizer can drop repeats of one API response. */
export interface Usage {
  key: string;
  input: number;
  output: number;
  /** $ for the response, when its model has a known price */
  cost?: number;
}

/** Claude Code's hook timeout is 3600 s (`tracon hooks install`); replying first hands the prompt back to the terminal. */
export const HOLD_MAX_MS = 3_500_000;

/** A prompt a Claude Code hook holds open until a paired device answers it (POST /api/answer) or the terminal takes it back. */
export interface Decision {
  id: string;
  callsign: string;
  kind: "question" | "plan" | "permission";
  tool: string;
  /** the tool input as Claude Code sent it: AskUserQuestion questions, the ExitPlanMode plan, or the command/file to permit */
  input: Record<string, unknown>;
  cwd: string;
  createdAt: number;
}

export type Answer =
  | { id: string; kind: "question"; answers: Record<string, string> }
  | { id: string; kind: "plan"; approve: boolean; feedback?: string }
  | { id: string; kind: "permission"; allow: boolean; message?: string };

/** auto = away after 3 idle minutes at the Mac's keyboard and mouse; on/off pin it. */
export type AwayMode = "auto" | "on" | "off";

export interface QuotaWindow {
  pct: number;
  /** ISO time the window resets, when the mirror gives one */
  resetsAt?: string;
}

/** A Claude config profile (~/.claude, ~/.claude-*) and its quota from the TRACON_QUOTA usage mirror, if one is mapped and fresh. */
export interface Account {
  /** "" for ~/.claude (or ~/.gemini for agy), else the suffix: ~/.claude-biz -> "BIZ" */
  profile: string;
  /** "agy" for an Antigravity account (~/.agy-NAME, its own HOME); absent for a Claude profile */
  kind?: "agy";
  tier: AccountTier;
  fiveHour?: QuotaWindow;
  weekly?: QuotaWindow;
  /** tokens used by this profile's sessions and subagents in the activity window */
  tokens: number;
  /** what those tokens would cost at API prices, when any had a known model price */
  costUsd?: number;
  /** ISO time of the mirror's last reading */
  updatedAt?: string;
  /** Remaining weekly quota per day until reset (percentage points/day), when weekly quota is known. */
  roomPerDay?: number;
  /** True on the single best account to use next. */
  nextToUse?: boolean;
}

export type PermissionRule =
  | { tool: string; pattern: string; action: "deny"; why: string }
  | { tool: string; pattern: string; action: "terminal" };

export interface RuleAnswer {
  time: string;
  callsign: string;
  tool: string;
  action: "deny" | "terminal";
  why?: string;
  pattern: string;
}

/** An owner's answer queued in the TRACON UI for a hub item (`hub-answers.jsonl`). */
export interface HubAnswer {
  id: string;
  answer: string;
  time: string;
  device: string;
}

/** Every WebSocket message and GET /api/flights. */
export interface Snapshot {
  flights: FlightPacket[];
  accounts: Account[];
  decisions: Decision[];
  away: { mode: AwayMode; away: boolean };
  hub?: HubSnapshot;
  ruleAnswers?: RuleAnswer[];
}
