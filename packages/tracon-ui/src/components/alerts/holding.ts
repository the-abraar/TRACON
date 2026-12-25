import type { FlightPacket, FlightState } from "../../../../avalokita-engine/src/types.ts";

/** A flight that flaps (agy's 60 s holding heuristic) is announced at most this often. */
export const ALERT_COOLDOWN_MS = 2 * 60_000;

/** One system notification per flight, when this device allows them. */
export function notifyHolding(fresh: FlightPacket[]) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  for (const f of fresh)
    try {
      new Notification(`${f.flightCallsign} is holding`, {
        body: `${f.cwd || f.runtime}${f.activeTool ? ` · ${f.activeTool.name}` : ""} is waiting on you`,
        tag: f.flightCallsign,
      });
    } catch {
      return; // Chrome on Android always throws here; an uncaught error in an effect would blank the deck. Phone push covers phones.
    }
}

/** Flights that entered holding since the previous snapshot and were not announced within the cooldown. */
export function newlyHolding(prev: Map<string, FlightState>, flights: FlightPacket[], lastAlert: Map<string, number>, now: number): FlightPacket[] {
  return flights.filter(
    (f) => f.flightState === "holding" && prev.get(f.flightCallsign) !== "holding" && now - (lastAlert.get(f.flightCallsign) ?? -Infinity) >= ALERT_COOLDOWN_MS,
  );
}
