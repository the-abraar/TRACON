import { Radar } from "lucide-react";
import type { FlightPacket } from "../../../../avalokita-engine/src/types.ts";
import { tokens } from "./FlightCard.tsx";

export function FleetBar({ flights, online }: { flights: FlightPacket[]; online: boolean }) {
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
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2">
        <div className="flex items-center gap-2">
          <Radar className="h-6 w-6 text-emerald-400" aria-hidden />
          <h1 className="font-mono text-lg font-bold tracking-widest text-emerald-300">TRACON ATC</h1>
          <span
            className={`ml-2 inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] ${online ? "bg-emerald-900/50 text-emerald-300" : "bg-red-900/50 text-red-300"}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-emerald-400" : "bg-red-400"}`} />
            {online ? "ENGINE LIVE" : "ENGINE OFFLINE"}
          </span>
        </div>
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
