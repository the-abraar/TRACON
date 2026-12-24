import { useEffect, useState } from "react";
import type { AwayMode, Snapshot } from "../../../../avalokita-engine/src/types.ts";
import { enablePush, pushStatus, type PushStatus } from "../../lib/push.ts";
import { post } from "../../lib/remote.ts";
import type { Settings } from "../../lib/settings.ts";
import type { Theme } from "../../lib/theme.ts";

const MODES: { mode: AwayMode; label: string; hint: string }[] = [
  { mode: "auto", label: "AUTO", hint: "Away after 3 idle minutes at the Mac; back when you touch it" },
  { mode: "on", label: "AWAY", hint: "Hold questions and plans for your devices until set back" },
  { mode: "off", label: "AT DESK", hint: "The terminal asks; only permission prompts also show here" },
];

function Switch({ label, hint, on, onChange, disabled }: { label: string; hint?: string; on: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="font-mono text-xs text-slate-200">{label}</div>
        {hint && <div className="font-mono text-[10px] text-slate-500">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        onClick={onChange}
        className={`mt-0.5 min-w-10 shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] disabled:opacity-50 ${on ? "border-emerald-700 text-emerald-300" : "border-slate-700 text-slate-400"}`}
      >
        {on ? "ON" : "OFF"}
      </button>
    </div>
  );
}

const PUSH_HINT: Record<PushStatus, string> = {
  on: "This device is registered",
  off: "Notify this device when a session needs you",
  blocked: "Blocked in the browser's site settings",
  unsupported: "No web push here. On iPhone: Share > Add to Home Screen, then open TRACON from there",
};

/** Preferences for the deck, under the accounts in the left rail. */
export function SettingsPanel({ alerts, theme, away, settings, update }: {
  alerts: { enabled: boolean; toggle: () => void; blocked: boolean };
  theme: { theme: Theme; toggle: () => void };
  away: Snapshot["away"];
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const [push, setPush] = useState<PushStatus>("off");
  useEffect(() => {
    pushStatus().then(setPush, () => setPush("unsupported"));
  }, []);
  return (
    <section aria-label="Settings">
      <h2 className="mb-3 font-mono text-[10px] tracking-widest text-slate-500">SETTINGS</h2>
      <div className="flex flex-col gap-3">
        <Switch label="Holding alerts" hint={alerts.blocked ? "Notifications blocked: chime only" : "Chime and notify when a session is waiting on you"} on={alerts.enabled} onChange={alerts.toggle} />
        <Switch
          label="Phone push"
          hint={PUSH_HINT[push]}
          on={push === "on"}
          disabled={push !== "off"}
          onChange={() => enablePush().then(setPush, () => setPush("off"))}
        />
        <Switch label="Light theme" on={theme.theme === "light"} onChange={theme.toggle} />
        <div>
          <Switch label="Handover offer" hint="Show a copy-the-brief button when a session is nearly out of tokens" on={settings.handover} onChange={() => update({ handover: !settings.handover })} />
          {settings.handover && (
            <label className="mt-1 flex items-center gap-2 font-mono text-[10px] text-slate-400">
              from {settings.handoverPct}% quota
              <input
                type="range"
                min={50}
                max={100}
                step={5}
                value={settings.handoverPct}
                onChange={(e) => update({ handoverPct: Number(e.target.value) })}
                aria-label="Offer handover from this quota percentage"
                className="min-w-0 flex-1"
              />
            </label>
          )}
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="font-mono text-xs text-slate-200">Who answers prompts</span>
            <span className={`flex items-center gap-1 font-mono text-[10px] tracking-widest ${away.away ? "text-amber-300" : "text-slate-400"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${away.away ? "bg-amber-400" : "bg-slate-500"}`} />
              {away.away ? "YOU'RE AWAY" : "AT THE MAC"}
            </span>
          </div>
          <div role="group" aria-label="Who answers held prompts" className="flex overflow-hidden rounded border border-slate-700 font-mono text-[10px]">
            {MODES.map((m) => (
              <button
                key={m.mode}
                type="button"
                title={m.hint}
                aria-pressed={away.mode === m.mode}
                onClick={() => void post("/api/away", { mode: m.mode })}
                className={`min-h-8 flex-1 ${away.mode === m.mode ? "bg-slate-700 text-slate-100" : "text-slate-400 hover:text-slate-200"}`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <details className="font-mono text-[10px] text-slate-400">
          <summary className="cursor-pointer text-xs text-slate-200">Pair a phone</summary>
          <ol className="mt-1 list-decimal space-y-1 pl-4">
            <li>Install Tailscale on the Mac and the phone, signed in to the same tailnet.</li>
            <li>On the Mac run <code className="text-slate-200">tracon pair</code> and publish the address it prints with <code className="text-slate-200">tailscale serve</code>.</li>
            <li>Open the link on the phone. On iPhone, Add to Home Screen first, open TRACON from there and paste the link into its pair form.</li>
            <li>Turn on Phone push on the phone.</li>
          </ol>
          <p className="mt-1">One link per device: run <code className="text-slate-200">tracon pair</code> again for the next one. Anyone with a link can answer your sessions. Revoke a device with <code className="text-slate-200">tracon devices list</code> and <code className="text-slate-200">tracon devices revoke</code>.</p>
        </details>
      </div>
    </section>
  );
}
