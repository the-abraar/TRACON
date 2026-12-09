import type { HubItem, HubSnapshot } from "../../../../avalokita-engine/src/types.ts";

export const OWNER_LANES = ["Setup", "Review"] as const;
export const AGENT_LANES = ["Ready", "Needs go", "Together", "Waiting on owner"] as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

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

export type HubPanelMode = "pair" | "connecting" | "hub";

/** Determines whether the Hub tab prompts for pairing, shows connecting, or renders HubView. */
export function hubPanelMode({ online, local, hasToken, hasHub }: { online: boolean; local: boolean; hasToken: boolean; hasHub: boolean }): HubPanelMode {
  if (online || hasHub) return "hub";
  return !local && !hasToken ? "pair" : "connecting";
}
