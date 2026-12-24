import { sendNotification, type PushSubscription } from "web-push";
import type { State } from "./state.ts";
import type { Decision } from "./types.ts";

// Apple's push service rejects VAPID subjects without a real-looking address
const SUBJECT = "mailto:tracon@users.noreply.github.com";

/** A device's push subscription as the browser's PushSubscription.toJSON() gives it; undefined if malformed. */
export function parseSubscription(v: any): PushSubscription | undefined {
  const ok = typeof v?.endpoint === "string" && /^https:\/\//.test(v.endpoint) && typeof v.keys?.p256dh === "string" && typeof v.keys?.auth === "string";
  return ok ? { endpoint: v.endpoint, keys: { p256dh: v.keys.p256dh, auth: v.keys.auth } } : undefined;
}

/** Notification text for a held decision. Lock screens show it, so it is one short line: the first line of the question
 * or of the plan, or for a permission the tool's name (never its command or input), plus "(outside sandbox)" for a sandbox
 * override and the path a Grep, Glob or Read would read, since those are what make the call dangerous. */
export function pushBody(d: Decision): { title: string; body: string; id: string } {
  const i = d.input as Record<string, any>;
  const firstLine = (v: unknown) => String(v ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const line =
    d.kind === "question"
      ? firstLine(i.questions?.[0]?.question) || "Question"
      : d.kind === "plan"
        ? `Plan approval: ${firstLine(i.plan).replace(/^#+\s*/, "")}`
        : `Permission: ${d.tool}${i.dangerouslyDisableSandbox === true ? " (outside sandbox)" : ""}${readPath(d.tool, i)}`;
  return { title: `${d.callsign} needs you`, body: line.slice(0, 100), id: d.id };
}

const readPath = (tool: string, i: Record<string, any>) => {
  const p = tool === "Read" ? i.file_path : tool === "Grep" || tool === "Glob" ? i.path : undefined;
  return typeof p === "string" && p ? ` ${p}` : "";
};

/** Web push (encrypted end to end; Apple/Google relay it) to every subscribed device. Dead subscriptions are dropped. */
export class Pusher {
  private state: State;

  constructor(state: State) {
    this.state = state;
  }

  key(): string {
    return this.state.vapid().publicKey;
  }

  /** `device`: the id of the paired device that sent it; none for the deck on the Mac. */
  subscribe(sub: PushSubscription, device?: string): void {
    const subs = this.state.subscriptions().filter((s) => s.endpoint !== sub.endpoint);
    this.state.saveSubscriptions([...subs, { ...sub, ...(device ? { device } : {}) }]);
  }

  async send(d: Decision): Promise<void> {
    const subs = this.state.subscriptions();
    if (!subs.length) return;
    const { publicKey, privateKey } = this.state.vapid();
    const payload = JSON.stringify(pushBody(d));
    const dead = new Set<string>();
    await Promise.all(
      subs.map((s) =>
        sendNotification(s, payload, { TTL: 3600, urgency: "high", vapidDetails: { subject: SUBJECT, publicKey, privateKey } }).catch((e: { statusCode?: number }) => {
          if (e.statusCode === 404 || e.statusCode === 410) dead.add(s.endpoint);
        }),
      ),
    );
    if (dead.size) this.state.saveSubscriptions(this.state.subscriptions().filter((s) => !dead.has(s.endpoint)));
  }
}
