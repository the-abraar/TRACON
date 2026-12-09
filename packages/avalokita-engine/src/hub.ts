import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HubAnswer } from "./types.ts";

/**
 * The hub: a folder of plain markdown lists that people and agents share (OWNER_WORKS.md, AGENT_WORKS.md, LOG.md),
 * plus projects.json (registered projects) and inbox.jsonl (what the SessionEnd hook captured). Each lane is a `## `
 * heading; each item is one line:
 *
 *   - [ ] `id` **Title** (project, due 2026-12-20, urgent): detail
 *
 * Everything here is pure text in, text out, or a read: the engine never writes (scripts/check.sh). The CLI writes.
 */

export type HubFile = "owner" | "agent";
export const FILES: Record<HubFile, string> = { owner: "OWNER_WORKS.md", agent: "AGENT_WORKS.md" };
export const LANES: Record<HubFile, readonly string[]> = {
  owner: ["Urgent", "Decisions", "Setup", "Review"],
  agent: ["Ready", "Needs go", "Together", "Waiting on owner"],
};
export const CADENCES = ["manual", "exit", "daily", "weekly"] as const;

export interface HubItem {
  id: string;
  title: string;
  done: boolean;
  lane: string;
  file: HubFile;
  project?: string;
  due?: string;
  urgent: boolean;
  after?: string[];
  profile?: string;
  detail?: string;
}

export interface HubProject {
  name: string;
  path: string;
  cadence: (typeof CADENCES)[number];
  lastSync?: string;
  lastHead?: string;
}

const ITEM = /^- \[( |x|X)\] `([^`]+)` \*\*(.+?)\*\*(?: \(([^)]*)\))?(?:: (.*))?$/;
export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** The file a lane lives in, matched case-insensitively; undefined for a lane that doesn't exist. */
export function laneFile(lane: string): { file: HubFile; lane: string } | undefined {
  for (const file of ["owner", "agent"] as const) {
    const hit = LANES[file].find((l) => l.toLowerCase() === lane.trim().toLowerCase());
    if (hit) return { file, lane: hit };
  }
  return undefined;
}

function splitMeta(raw: string): string[] {
  const chunks: string[] = [];
  let inAfter = false;
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const startsNew =
      trimmed === "urgent" ||
      (trimmed.startsWith("due ") && DATE.test(trimmed.slice(4))) ||
      trimmed.startsWith("profile ") ||
      trimmed.startsWith("after ");
    // `after id1,id2` joins dependency IDs with `,` (no space), whereas metadata chunks use `, `.
    if (inAfter && !/^\s/.test(part) && !startsNew) {
      chunks[chunks.length - 1] += `,${trimmed}`;
    } else {
      chunks.push(trimmed);
      inAfter = trimmed.startsWith("after ");
    }
  }
  return chunks;
}

export function parseItem(line: string, lane: string, file: HubFile): HubItem | undefined {
  const m = ITEM.exec(line.trimEnd());
  if (!m) return undefined;
  const meta = splitMeta(m[4] ?? "");
  const due = meta.find((s) => s.startsWith("due ") && DATE.test(s.slice(4)))?.slice(4);
  const after = meta
    .filter((s) => s.startsWith("after "))
    .flatMap((s) => s.slice(6).split(",").map((x) => x.trim()).filter(Boolean));
  const profile = meta.find((s) => s.startsWith("profile "))?.slice(8).trim() || undefined;
  const project = meta.find((s) => s !== "urgent" && !s.startsWith("due ") && !s.startsWith("after ") && !s.startsWith("profile "));
  return {
    id: m[2],
    title: m[3],
    done: m[1] !== " ",
    lane,
    file,
    project,
    due,
    urgent: meta.includes("urgent"),
    ...(after.length ? { after } : {}),
    ...(profile ? { profile } : {}),
    detail: m[5] || undefined,
  };
}

/** One line per item; strips what would break the format (newlines, `**`, parens and commas in metadata). */
export function formatItem(it: Omit<HubItem, "lane" | "file">): string {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const after = (it.after ?? []).map((id) => flat(id).replace(/[(),\s]/g, "")).filter(Boolean);
  const profile = it.profile ? flat(it.profile).replace(/[(),]/g, "") : "";
  const meta = [
    it.project && flat(it.project).replace(/[(),]/g, ""),
    it.due && DATE.test(it.due) && `due ${it.due}`,
    it.urgent && "urgent",
    after.length > 0 && `after ${after.join(",")}`,
    profile && `profile ${profile}`,
  ].filter(Boolean);
  const title = flat(it.title).replace(/\*\*/g, "").replace(/`/g, "'");
  const detail = it.detail && flat(it.detail);
  return `- [${it.done ? "x" : " "}] \`${it.id}\` **${title}**${meta.length ? ` (${meta.join(", ")})` : ""}${detail ? `: ${detail}` : ""}`;
}

/** Items of one list with their line numbers; a line under no known lane heading is not an item. */
export function parseList(md: string, file: HubFile): (HubItem & { line: number })[] {
  const out: (HubItem & { line: number })[] = [];
  let lane: string | undefined;
  md.split("\n").forEach((line, i) => {
    if (line.startsWith("## ")) lane = LANES[file].find((l) => l.toLowerCase() === line.slice(3).trim().toLowerCase());
    else if (lane) {
      const it = parseItem(line, lane, file);
      if (it) out.push({ ...it, line: i });
    }
  });
  return out;
}

/** Inserts a line at the end of a lane's section (after its last non-blank line), adding the heading if missing. */
export function insertInLane(md: string, lane: string, line: string): string {
  const lines = md.split("\n");
  const head = lines.findIndex((l) => l.startsWith("## ") && l.slice(3).trim().toLowerCase() === lane.toLowerCase());
  if (head < 0) return `${md.replace(/\n*$/, "")}\n\n## ${lane}\n\n${line}\n`;
  let end = lines.findIndex((l, i) => i > head && l.startsWith("## "));
  if (end < 0) end = lines.length;
  let at = end;
  while (at > head + 1 && !lines[at - 1].trim()) at--;
  if (at === head + 1) lines.splice(at, 0, "", line);
  else lines.splice(at, 0, line);
  return lines.join("\n");
}

/** LOG.md: entries under one `## YYYY-MM-DD` heading per day, newest day first. */
export function addLogEntry(md: string, day: string, line: string): string {
  const lines = md.split("\n");
  const today = lines.findIndex((l) => l.trim() === `## ${day}`);
  if (today >= 0) {
    lines.splice(lines[today + 1] === "" ? today + 2 : today + 1, 0, line); // newest entry of the day first
    return lines.join("\n");
  }
  const first = lines.findIndex((l) => l.startsWith("## "));
  const block = [`## ${day}`, "", line, ""];
  if (first < 0) return `${md.replace(/\n*$/, "")}\n\n${block.join("\n")}`;
  lines.splice(first, 0, ...block);
  return lines.join("\n");
}

const read = (p: string): string | undefined => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
};

export function readProjects(dir: string): HubProject[] {
  try {
    const list = JSON.parse(read(join(dir, "projects.json")) ?? "{}").projects;
    return Array.isArray(list) ? list.filter((p) => p && typeof p.path === "string" && typeof p.name === "string") : [];
  } catch {
    return [];
  }
}

/** The registered project a directory belongs to (the deepest one, if projects nest). */
export function projectFor(projects: HubProject[], cwd: string): HubProject | undefined {
  return projects
    .filter((p) => cwd === p.path || cwd.startsWith(p.path.endsWith("/") ? p.path : p.path + "/"))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

export interface InboxEvent {
  time: string;
  project: string;
  session?: string;
  cwd: string;
  branch?: string;
  head?: string;
}

/** Captured events for a project after its last sync; a corrupt line is skipped, not fatal. */
export function pendingEvents(dir: string, project: HubProject): InboxEvent[] {
  return (read(join(dir, "inbox.jsonl")) ?? "")
    .split("\n")
    .flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l) as InboxEvent] : [];
      } catch {
        return [];
      }
    })
    .filter((e) => e.project === project.name && (!project.lastSync || e.time > project.lastSync));
}

export interface Hub {
  dir: string;
  items: HubItem[];
  projects: HubProject[];
}

export function readHub(dir: string): Hub {
  const items = (["owner", "agent"] as const).flatMap((f) => parseList(read(join(dir, FILES[f])) ?? "", f).map(({ line, ...it }) => it));
  return { dir, items, projects: readProjects(dir) };
}

export interface HubSnapshot {
  dir?: string;
  items: HubItem[];
  projects: HubProject[];
  pending: Record<string, number>;
  answers: HubAnswer[];
}

/** Parses `hub-answers.jsonl` lines, skipping blank, corrupt, or incomplete entries. */
export function parseHubAnswers(raw: string): HubAnswer[] {
  return raw.split("\n").flatMap((l) => {
    if (!l.trim()) return [];
    try {
      const x = JSON.parse(l) as Partial<HubAnswer> | null;
      if (
        x &&
        typeof x === "object" &&
        typeof x.id === "string" &&
        x.id.trim().length > 0 &&
        typeof x.answer === "string" &&
        x.answer.trim().length > 0 &&
        typeof x.time === "string" &&
        typeof x.device === "string"
      ) {
        return [{ id: x.id, answer: x.answer, time: x.time, device: x.device }];
      }
      return [];
    } catch {
      return [];
    }
  });
}

/** Only open owner items in the Decisions lane accept queued answers from the UI. */
export const isAnswerableDecision = (item: HubItem): boolean => !item.done && item.file === "owner" && item.lane === "Decisions";

export type HubAnswerErrorCode = "no_hub" | "bad_input" | "not_found" | "not_decision" | "already_answered";

export type HubAnswerValidation =
  | { ok: true; entry: HubAnswer; item: HubItem }
  | { ok: false; code: HubAnswerErrorCode; error: string };

/** Validates a queued decision answer against hub config, open Decisions items, and existing answers. */
export function validateHubAnswer(opts: {
  dir: string | undefined;
  items?: HubItem[];
  answers: HubAnswer[];
  id: unknown;
  answer: unknown;
  device?: unknown;
  defaultDevice?: string;
  now?: Date;
}): HubAnswerValidation {
  if (!opts.dir) return { ok: false, code: "no_hub", error: "no hub configured" };
  const id = typeof opts.id === "string" ? opts.id.trim() : "";
  const answer = typeof opts.answer === "string" ? opts.answer.trim() : "";
  if (!id || !answer || answer.length > 4000) {
    return { ok: false, code: "bad_input", error: "id and non-empty answer (max 4000 chars) are required" };
  }
  const items = opts.items ?? readHub(opts.dir).items;
  const matched = items.filter((i) => i.id === id);
  if (!matched.length) return { ok: false, code: "not_found", error: "unknown hub item" };
  const item = matched.find(isAnswerableDecision);
  if (!item) return { ok: false, code: "not_decision", error: "hub item is not an open decision" };
  if (opts.answers.some((a) => a.id === id)) return { ok: false, code: "already_answered", error: "already answered" };
  const sanitizeDevice = (v: unknown) => (typeof v === "string" ? v.replace(/[\r\n\t]+/g, " ").trim().slice(0, 64) : "");
  const device = sanitizeDevice(opts.device) || sanitizeDevice(opts.defaultDevice) || "local";
  const entry: HubAnswer = { id, answer, time: (opts.now ?? new Date()).toISOString(), device };
  return { ok: true, entry, item };
}

/** First queued answer per open owner Decision item (optionally scoped to one project or items without a project). */
export function filterOpenAnswers(items: HubItem[], answers: HubAnswer[], project?: string): HubAnswer[] {
  const open = new Set(
    items
      .filter((i) => isAnswerableDecision(i) && (project === undefined || !i.project || i.project === project))
      .map((i) => i.id),
  );
  const seen = new Set<string>();
  const out: HubAnswer[] = [];
  for (const a of answers) {
    if (!open.has(a.id) || seen.has(a.id)) continue;
    seen.add(a.id);
    out.push(a);
  }
  return out;
}

/** Read-only snapshot of the hub for the UI and API; empty when no hub is configured. */
export function readHubSnapshot(dir: string | undefined, answers: HubAnswer[] = []): HubSnapshot {
  if (!dir) return { items: [], projects: [], pending: {}, answers: [] };
  const { items, projects } = readHub(dir);
  const pending = Object.fromEntries(projects.map((p) => [p.name, pendingEvents(dir, p).length]));
  return { dir, items, projects, pending, answers: filterOpenAnswers(items, answers) };
}

export const OWNER_LANES = ["Setup", "Review"] as const;
export const AGENT_LANES = ["Ready", "Needs go", "Together", "Waiting on owner"] as const;

/** Local calendar date as YYYY-MM-DD. */
export function localDate(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Shifts a YYYY-MM-DD date string by `days` calendar days without DST drift. */
export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** True when an open item's due date is strictly before today. */
export function isOverdue(item: Pick<HubItem, "done" | "due">, today = localDate()): boolean {
  return !item.done && Boolean(item.due && DATE.test(item.due) && item.due < today);
}

/** True when an open item is in Urgent, flagged urgent, or due within 3 days (including overdue). */
export function isUrgentItem(item: HubItem, today = localDate()): boolean {
  if (item.done) return false;
  if (item.lane === "Urgent" || item.urgent) return true;
  return Boolean(item.due && DATE.test(item.due) && item.due <= addDays(today, 3));
}

export interface HubLanes {
  urgent: HubItem[];
  decisions: HubItem[];
  owner: Record<(typeof OWNER_LANES)[number], HubItem[]>;
  agent: Record<(typeof AGENT_LANES)[number], HubItem[]>;
}

/** Groups open hub items into dynamic Urgent, Decisions, remaining Owner lanes, and Agent lanes. */
export function buildHubLanes(items: HubItem[], today = localDate()): HubLanes {
  const open = items.filter((i) => !i.done);
  const seenUrgent = new Set<string>();
  const urgent: HubItem[] = [];
  for (const item of open) {
    if (!isUrgentItem(item, today) || seenUrgent.has(item.id)) continue;
    seenUrgent.add(item.id);
    urgent.push(item);
  }
  return {
    urgent,
    decisions: open.filter((i) => i.lane === "Decisions"),
    owner: {
      Setup: open.filter((i) => i.lane === "Setup"),
      Review: open.filter((i) => i.lane === "Review"),
    },
    agent: {
      Ready: open.filter((i) => i.lane === "Ready"),
      "Needs go": open.filter((i) => i.lane === "Needs go"),
      Together: open.filter((i) => i.lane === "Together"),
      "Waiting on owner": open.filter((i) => i.lane === "Waiting on owner"),
    },
  };
}

/** Count of unique open hub items needing attention (urgent items and unanswered owner decisions). */
export function hubAttentionCount(hub: HubSnapshot | undefined, today = localDate()): number {
  if (!hub?.dir) return 0;
  const answered = new Set(hub.answers.map((a) => a.id));
  const { urgent, decisions } = buildHubLanes(hub.items, today);
  const attention = new Set<string>();
  for (const i of urgent) {
    if (i.lane !== "Decisions" || !answered.has(i.id)) attention.add(i.id);
  }
  for (const i of decisions) {
    if (!answered.has(i.id)) attention.add(i.id);
  }
  return attention.size;
}
