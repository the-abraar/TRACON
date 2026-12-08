import { useState } from "react";

const KEY = "tracon.settings";

export interface Settings {
  /** offer the handover button on a card once its quota passes handoverPct */
  handover: boolean;
  handoverPct: number;
}

export const DEFAULTS: Settings = { handover: true, handoverPct: 95 };

/** Saved JSON merged over the defaults; a field of the wrong type falls back to its default. */
export function readSettings(raw: string | null): Settings {
  let o: Partial<Record<keyof Settings, unknown>> = {};
  try {
    o = JSON.parse(raw ?? "{}") ?? {};
  } catch {
    /* corrupt value: use the defaults */
  }
  const pct = Number(o.handoverPct);
  return {
    handover: typeof o.handover === "boolean" ? o.handover : DEFAULTS.handover,
    handoverPct: Number.isFinite(pct) && pct >= 50 && pct <= 100 ? pct : DEFAULTS.handoverPct,
  };
}

/** Preferences kept in this browser only; alerts and theme keep their own keys and hooks. */
export function useSettings() {
  const [settings, setSettings] = useState<Settings>(() => {
    try {
      return readSettings(localStorage.getItem(KEY));
    } catch {
      return DEFAULTS;
    }
  });
  const update = (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* private window: the choice lasts for this tab only */
    }
  };
  return { settings, update };
}
