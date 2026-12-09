export {
  AGENT_LANES,
  OWNER_LANES,
  addDays,
  buildHubLanes,
  hubAttentionCount,
  isOverdue,
  isUrgentItem,
  localDate,
  type HubLanes,
} from "../../../../avalokita-engine/src/hubLanes.ts";

export type HubPanelMode = "pair" | "connecting" | "hub";

/** Determines whether the Hub tab prompts for pairing, shows connecting, or renders HubView. */
export function hubPanelMode({ online, local, hasToken, hasHub }: { online: boolean; local: boolean; hasToken: boolean; hasHub: boolean }): HubPanelMode {
  if (online || hasHub) return "hub";
  return !local && !hasToken ? "pair" : "connecting";
}
