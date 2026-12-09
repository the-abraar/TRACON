import { Radar } from "lucide-react";
import type { FlightPacket } from "../../../../avalokita-engine/src/types.ts";
import { tokens } from "./FlightCard.tsx";

export type DeckView = "radar" | "hub";

export function FleetBar({
  flights,
  online,
  view = "radar",
  onView,
  hubBadge = 0,
}: {
  flights: FlightPacket[];
  online: boolean;
  view?: DeckView;
  onView?: (view: DeckView) => void;
  hubBadge?: number;
}) {
  const airborne = flights.filter((f) => f.flightState !== "landed" && f.flightState !== "aborted").length;
  const holding = flights.filter((f) => f.flightState === "holding").length;
  const burn = flights.reduce((s, f) => s + f.fuelMetrics.burnRatePerMin, 0);
  const stat = (label: string, value: string | number, tone = "text-slate-100") => (
    <div className="text-right">
      <div className="text-[10px] tracking-widest text-slate-500">{label}</div>
      <div className={`font-mono text-lg ${tone}`}>{value}</div>
    </div>
  );
  return (
    <header className="sticky top-0 z-10 border-b border-emerald-900/60 bg-slate-950/90 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Radar className="h-6 w-6 text-emerald-400" aria-hidden />
          <h1 className="font-mono text-lg font-bold tracking-widest text-emerald-300">TRACON ATC</h1>
          <span
            className={`ml-1 inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] ${online ? "bg-emerald-900/50 text-emerald-300" : "bg-red-900/50 text-red-300"}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-emerald-400" : "bg-red-400"}`} />
            {online ? "ENGINE LIVE" : "ENGINE OFFLINE"}
          </span>
        </div>
        {onView && (
          <nav aria-label="Workspace view" className="flex overflow-hidden rounded border border-slate-700 font-mono text-xs">
            <button
              type="button"
              onClick={() => onView("radar")}
              aria-pressed={view === "radar"}
              className={`min-h-11 px-3 ${view === "radar" ? "bg-emerald-900/60 font-semibold text-emerald-200" : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"}`}
            >
              RADAR
            </button>
            <button
              type="button"
              onClick={() => onView("hub")}
              aria-pressed={view === "hub"}
              className={`flex min-h-11 items-center gap-1.5 border-l border-slate-700 px-3 ${view === "hub" ? "bg-emerald-900/60 font-semibold text-emerald-200" : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"}`}
            >
              <span>HUB</span>
              {hubBadge > 0 && (
                <span aria-label={`${hubBadge} hub items need attention`} className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-black">
                  {hubBadge}
                </span>
              )}
            </button>
          </nav>
        )}
        <div className="flex flex-wrap gap-4 sm:ml-auto sm:gap-6">
          {stat("FLIGHTS", flights.length)}
          {stat("AIRBORNE", airborne, "text-cyan-300")}
          {stat("HOLDING", holding, holding ? "text-amber-300" : "text-slate-100")}
          {stat("BURN / MIN", tokens(burn))}
        </div>
      </div>
    </header>
  );
}
