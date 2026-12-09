import { Gauge as GaugeIcon, Settings as SettingsIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Account, QuotaWindow } from "../../../../avalokita-engine/src/types.ts";
import { Gauge, SQUAWK, ago, tokens, usd } from "./FlightCard.tsx";
import { accountPaths } from "../../lib/accounts.ts";
import { AddAccount, RemoveDialog } from "./ManageAccounts.tsx";
import { SORTS, type SortKey, gap, sortAccounts } from "./sortAccounts.ts";

const span = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h${m % 60}m` : `${Math.floor(m / 1440)}d${Math.floor((m % 1440) / 60)}h`;
};
const until = (iso: string) => span(Date.parse(iso) - Date.now());

const GAP: Record<Exclude<SortKey, "profile">, (d: number) => string> = {
  fiveLeft: (d) => `${Math.round(d)}%`,
  weekLeft: (d) => `${Math.round(d)}%`,
  fiveReset: span,
  weekReset: span,
  tokens: (d) => `${tokens(d)} tok`,
};

function Window({ label, w }: { label: string; w?: QuotaWindow }) {
  return (
    <div>
      <Gauge label={label} pct={w?.pct} text={w ? `${Math.round(w.pct)}%` : "n/a"} danger />
      {w?.resetsAt && <div className="mt-0.5 text-right font-mono text-[10px] text-slate-500">resets in {until(w.resetsAt)}</div>}
    </div>
  );
}

/** Left rail with two menus: Accounts (every Claude profile with its 5-hour and weekly quota from its usage mirror) and Settings. */
export function AccountsRail({ accounts, settings, initialMenu }: { accounts: Account[]; settings: ReactNode; initialMenu?: "accounts" | "settings" }) {
  const [menu, setMenu] = useState<"accounts" | "settings" | undefined>(initialMenu);
  const [sort, setSort] = useState<SortKey>("profile");
  const [worstFirst, setWorstFirst] = useState(false);
  const [removing, setRemoving] = useState<Account>();
  const sorted = sortAccounts(accounts, sort, worstFirst);
  return (
    <aside aria-label="Accounts" className="sticky top-0 z-20 flex h-screen shrink-0 border-r border-slate-800 bg-slate-950">
      <div className="flex w-10 flex-col items-center gap-1 py-3">
        {([["accounts", GaugeIcon, "Accounts and quotas"], ["settings", SettingsIcon, "Settings"]] as const).map(([m, Icon, label]) => (
          <button
            key={m}
            type="button"
            onClick={() => setMenu(menu === m ? undefined : m)}
            aria-expanded={menu === m}
            aria-controls="rail-panel"
            aria-label={menu === m ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            title={label}
            className={`flex h-8 w-8 items-center justify-center rounded hover:bg-slate-800 hover:text-slate-200 ${menu === m ? "bg-slate-800 text-slate-100" : "text-slate-400"}`}
          >
            <Icon className="h-4 w-4" aria-hidden />
          </button>
        ))}
      </div>
      {menu && (
        // phones: overlay beside the rail; sm and up: in the layout, pushing the deck right
        <div id="rail-panel" className="fixed inset-y-0 left-10 w-64 overflow-y-auto border-r border-slate-800 bg-slate-950 p-3 sm:static sm:border-r-0 sm:pl-0">
          {menu === "settings" ? settings : <>
          <h2 className="mb-3 font-mono text-[10px] tracking-widest text-slate-500">ACCOUNTS</h2>
          <div className="mb-3 flex gap-2 font-mono text-[10px]">
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              aria-label="Sort accounts by"
              className="min-w-0 flex-1 rounded border border-slate-800 bg-slate-900 px-1 py-1 text-slate-300"
            >
              {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
            </select>
            <button
              type="button"
              onClick={() => setWorstFirst(!worstFirst)}
              aria-pressed={worstFirst}
              title="Best = most quota left, soonest reset, fewest tokens. Accounts without data stay last."
              className="rounded border border-slate-800 px-2 py-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              {worstFirst ? "WORST FIRST" : "BEST FIRST"}
            </button>
          </div>
          {accounts.length === 0 && <p className="font-mono text-xs text-slate-500">No Claude profiles found.</p>}
          <ul className="flex flex-col gap-3">
            {sorted.map((a, i) => {
              const d = i > 0 && sort !== "profile" ? gap(sort, sorted[i - 1], a) : undefined;
              return (
                <li key={`${a.kind ?? "claude"}:${a.profile}`}>
                  {d !== undefined && (
                    <div className="-mt-1 mb-2 text-center font-mono text-[10px] text-slate-500">
                      Δ {GAP[sort as Exclude<SortKey, "profile">](d)} {SORTS[sort].label.toLowerCase()}
                    </div>
                  )}
                  <div className="rounded border border-slate-800 bg-slate-900/60 p-2">
                    <div className="mb-2 flex items-center justify-between font-mono text-xs">
                      <span className="flex items-center gap-1.5 text-slate-200">
                        {accountPaths(a).dir}
                        {a.nextToUse && (
                          <span className="rounded border border-emerald-500/60 bg-emerald-500/20 px-1 py-0.5 text-[10px] font-semibold text-emerald-300">
                            NEXT
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-2 text-[10px] text-slate-500">
                        {SQUAWK[a.tier]}
                        {accountPaths(a).removable && (
                          <button type="button" onClick={() => setRemoving(a)} aria-label={`Remove ${accountPaths(a).alias}`} className="rounded px-1 hover:bg-slate-800 hover:text-red-300">
                            REMOVE
                          </button>
                        )}
                      </span>
                    </div>
                    <div className="flex flex-col gap-2">
                      <Window label="5-HOUR" w={a.fiveHour} />
                      <Window label="WEEKLY" w={a.weekly} />
                    </div>
                    {a.roomPerDay !== undefined && (
                      <div className="mt-1.5 flex justify-between font-mono text-[10px] text-slate-400">
                        <span>ROOM / DAY</span>
                        <span className="text-emerald-300">~{a.roomPerDay.toFixed(1)}%/d</span>
                      </div>
                    )}
                    <div className="mt-2 font-mono text-[10px] text-slate-500">{tokens(a.tokens)} tok{a.costUsd !== undefined ? ` (${usd(a.costUsd)} at API prices)` : ""} in window · {a.updatedAt ? `read ${ago(a.updatedAt)}` : "no usage mirror (TRACON_QUOTA)"}</div>
                  </div>
                </li>
              );
            })}
          </ul>
          <AddAccount />
          </>}
        </div>
      )}
      {removing && <RemoveDialog key={`${removing.kind}:${removing.profile}`} account={removing} onClose={() => setRemoving(undefined)} />}
    </aside>
  );
}
