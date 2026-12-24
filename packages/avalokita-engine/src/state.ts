import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { generateVAPIDKeys, type PushSubscription } from "web-push";
import { parseHubAnswers } from "./hub.ts";
import { parseRuleAnswers, parseRules } from "./rules.ts";
import type { HubAnswer, PermissionRule, RuleAnswer } from "./types.ts";

/**
 * TRACON's own files under ~/.config/tracon (TRACON_STATE overrides): the paired devices (devices.json, token hashes
 * only; `token` is the old shared token until the engine migrates it), the local secret, the web-push keys, the push subscriptions, where the hub lives (hub.json), queued hub answers (hub-answers.jsonl), permission rules
 * (rules.json), rule-made answers (rule-answers.jsonl) and the hooks' socket (engine.sock).
 * The only engine module that writes, and only these names in that directory (scripts/check.sh).
 */
type Name = "token" | "devices.json" | "secret" | "vapid.json" | "subscriptions.json" | "accounts.json" | "hub.json" | "hub-answers.jsonl" | "rules.json" | "rule-answers.jsonl";

/** Constant-time comparison; nothing on disk = nothing is authorized. */
function same(given: string | undefined, want: string | undefined): boolean {
  if (!want || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A paired device. Its token is 32 random bytes, so a plain SHA-256 is enough to store; the token itself is only in its pair link. */
export interface Device {
  id: string;
  name: string;
  hash: string;
  createdAt: string;
}

/** A push subscription and the paired device it came from; no device = the deck on the Mac itself. */
export type Subscription = PushSubscription & { device?: string };

/** Id of the entry that stands for every device paired while all of them shared one token. */
export const SHARED = "shared";

const sha256 = (token: string) => createHash("sha256").update(token).digest("hex");

/** rule-answers.jsonl is a display log: past RULE_LOG_MAX lines it is cut back to the newest RULE_LOG_KEEP. */
export const RULE_LOG_MAX = 500;
export const RULE_LOG_KEEP = 200;

export class State {
  readonly dir: string;
  /** ruleAnswers() parsed once per file version (size + mtime), since the engine reads it on every refresh. */
  private ruleCache?: { key: string; answers: RuleAnswer[] };
  /** The Unix socket the hooks (`tracon hook`) talk to. */
  readonly sock: string;

  constructor(dir = process.env.TRACON_STATE ?? join(homedir(), ".config", "tracon")) {
    this.dir = dir;
    this.sock = join(dir, "engine.sock");
  }

  private read(name: Name): string | undefined {
    try {
      return readFileSync(join(this.dir, name), "utf8");
    } catch {
      return undefined;
    }
  }

  private write(name: Name, data: string): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.dir, name), data, { mode: 0o600 });
  }

  /** Replaces a file through a temp file + rename: a reader at the same moment sees the old or the new one, never an empty file. */
  private replace(name: Name, data: string): void {
    // A leftover temp file (crash, reused pid) may have wider permissions: remove it and create a fresh one exclusively.
    const tmp = join(this.dir, `${name}.${process.pid}.tmp`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    rmSync(tmp, { force: true });
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    renameSync(tmp, join(this.dir, name));
  }

  /** Accounts the user removed from the deck ("claude:GRR", "agy:SSH"); their folders are left alone. */
  hiddenAccounts(): string[] {
    try {
      const list = JSON.parse(this.read("accounts.json") ?? "{}").hidden;
      return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : [];
    } catch {
      return [];
    }
  }

  setHiddenAccounts(hidden: string[]): void {
    this.write("accounts.json", JSON.stringify({ hidden }));
  }

  /** The hub folder (`tracon hub init`); TRACON_HUB overrides. Undefined until one is set up. */
  hubDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
    if (env.TRACON_HUB) return env.TRACON_HUB;
    try {
      const dir = JSON.parse(this.read("hub.json") ?? "{}").dir;
      return typeof dir === "string" && dir ? dir : undefined;
    } catch {
      return undefined;
    }
  }

  setHubDir(dir: string): void {
    this.write("hub.json", JSON.stringify({ dir }));
  }

  /** Appends an owner's queued hub decision answer to `hub-answers.jsonl` (0600 inside 0700 state dir). */
  appendHubAnswer(entry: HubAnswer): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(this.dir, "hub-answers.jsonl"), JSON.stringify(entry) + "\n", { mode: 0o600 });
  }

  /** Reads queued hub decision answers from `hub-answers.jsonl`, skipping blank or corrupt lines. */
  hubAnswers(): HubAnswer[] {
    return parseHubAnswers(this.read("hub-answers.jsonl") ?? "");
  }

  /** Optional deny-only permission rules from `rules.json` (absent or invalid = no rules). */
  rules(): PermissionRule[] {
    return parseRules(this.read("rules.json") ?? "");
  }

  /** Writes `rules.json` (used in tests or tooling; hand-edited by the owner). */
  saveRules(rules: PermissionRule[]): void {
    this.write("rules.json", JSON.stringify(rules, null, 2) + "\n");
  }

  /** Appends a rule-made permission answer to `rule-answers.jsonl` (0600 inside 0700 state dir). */
  appendRuleAnswer(entry: RuleAnswer): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = join(this.dir, "rule-answers.jsonl");
    appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600 });
    const lines = (this.read("rule-answers.jsonl") ?? "").split("\n").filter((l) => l.trim());
    if (lines.length <= RULE_LOG_MAX) return;
    // rotate: write the newest lines aside, then rename over, so a crash never leaves a torn log
    const tmp = join(this.dir, `rule-answers.${process.pid}.tmp`);
    writeFileSync(tmp, lines.slice(-RULE_LOG_KEEP).join("\n") + "\n", { mode: 0o600 });
    renameSync(tmp, file);
  }

  /** Reads rule-made permission answers from `rule-answers.jsonl`, skipping blank or corrupt lines. */
  ruleAnswers(): RuleAnswer[] {
    let key: string;
    try {
      const st = statSync(join(this.dir, "rule-answers.jsonl"));
      key = `${st.size}:${st.mtimeMs}`;
    } catch {
      return [];
    }
    if (this.ruleCache?.key !== key) this.ruleCache = { key, answers: parseRuleAnswers(this.read("rule-answers.jsonl") ?? "") };
    return this.ruleCache.answers;
  }

  /** The token every device shared before each got its own; gone once migrateToken() has run. */
  token(): string | undefined {
    return this.read("token")?.trim() || undefined;
  }

  private storedDevices(): Device[] {
    try {
      const list = JSON.parse(this.read("devices.json") ?? "[]");
      return Array.isArray(list) ? list.filter((d) => [d?.id, d?.name, d?.hash, d?.createdAt].every((v) => typeof v === "string")) : [];
    } catch {
      return [];
    }
  }

  private saveDevices(devices: Device[]): void {
    this.replace("devices.json", JSON.stringify(devices, null, 1) + "\n"); // a half-read list would 401 every phone, and a 401 unpairs it
  }

  /** Every paired device, with a not yet migrated shared token as one more. */
  devices(): Device[] {
    const old = this.token();
    if (!old) return this.storedDevices();
    const shared = { id: SHARED, name: "devices paired with the old shared link", hash: sha256(old), createdAt: statSync(join(this.dir, "token")).mtime.toISOString() };
    return [shared, ...this.storedDevices().filter((d) => d.id !== SHARED)];
  }

  /**
   * Turns the shared token into a device entry that holds its hash, so phones that have it stay paired. Only the engine's
   * start (and revoking that entry) may do it: an engine older than devices.json reads `token`, and without the file it
   * would answer 401, on which a phone forgets its token.
   */
  migrateToken(): void {
    if (!this.token()) return;
    this.saveSubscriptions(this.subscriptions().map((s) => ({ device: SHARED, ...s })));
    this.saveDevices(this.devices());
    rmSync(join(this.dir, "token"));
  }

  /** Pairs one more device and returns its token, which is not kept anywhere. */
  addDevice(name = "unnamed device"): string {
    const { token, device } = this.newDevice(name);
    this.saveDevices([...this.storedDevices(), device]);
    return token;
  }

  private newDevice(name: string): { token: string; device: Device } {
    const token = randomBytes(32).toString("hex");
    return { token, device: { id: randomBytes(4).toString("hex"), name, hash: sha256(token), createdAt: new Date().toISOString() } };
  }

  /** Unpairs one device: its token stops working at once and its pushes stop. Undefined when no device has this id. */
  revokeDevice(id: string): Device | undefined {
    const device = this.devices().find((d) => d.id === id);
    if (!device) return undefined;
    if (id === SHARED) this.migrateToken();
    this.saveDevices(this.storedDevices().filter((d) => d.id !== id));
    this.saveSubscriptions(this.subscriptions());
    return device;
  }

  /** Unpairs every device, stops all pushes, and pairs one new device. */
  rotateToken(name = "unnamed device"): string {
    const { token, device } = this.newDevice(name);
    this.saveDevices([device]);
    rmSync(join(this.dir, "token"), { force: true });
    this.saveSubscriptions([]);
    return token;
  }

  /** The paired device a token belongs to; undefined = not paired, or revoked. */
  deviceFor(given: string | undefined): Device | undefined {
    if (!given) return undefined;
    const hash = sha256(given);
    let found: Device | undefined;
    for (const d of this.devices()) if (same(hash, d.hash)) found = d; // no early exit: the time must not tell which one matched
    return found;
  }

  /** The secret that state-changing requests to the local port carry (hooks, the deck, the CLI). Made on first use, then kept. */
  secret(): string {
    const s = this.read("secret")?.trim();
    if (s) return s;
    const t = randomBytes(32).toString("hex");
    this.write("secret", t + "\n");
    return t;
  }

  /** A new secret; the old one stops working at once. Open Flight Deck pages need a reload. */
  rotateSecret(): string {
    const t = randomBytes(32).toString("hex");
    this.replace("secret", t + "\n");
    return t;
  }

  secretOk(given: string | undefined): boolean {
    return same(given, this.read("secret")?.trim());
  }

  /**
   * Readies the socket path for the engine to listen on: the state dir made 0700 (so no other user can connect), and a
   * socket a dead engine left behind removed. Refuses while another engine still answers on it.
   */
  async freeSocket(): Promise<string> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    if (existsSync(this.sock)) {
      const live = await new Promise<boolean>((ok) => {
        const s = connect(this.sock).once("connect", () => (s.destroy(), ok(true))).once("error", () => ok(false));
      });
      if (live) throw new Error(`another engine is already listening on ${this.sock}`);
      rmSync(this.sock, { force: true });
    }
    return this.sock;
  }

  vapid(): { publicKey: string; privateKey: string } {
    try {
      const k = JSON.parse(this.read("vapid.json") ?? "");
      if (k.publicKey && k.privateKey) return k;
    } catch {
      /* first run: generate below */
    }
    const k = generateVAPIDKeys();
    this.write("vapid.json", JSON.stringify(k));
    return k;
  }

  /** Push subscriptions, without those of devices no longer paired (a sign-up can land while its device is being revoked). */
  subscriptions(): Subscription[] {
    try {
      const s = JSON.parse(this.read("subscriptions.json") ?? "[]");
      const paired = new Set(this.devices().map((d) => d.id));
      return Array.isArray(s) ? s.filter((x: Subscription) => !x.device || paired.has(x.device)) : [];
    } catch {
      return [];
    }
  }

  saveSubscriptions(subs: Subscription[]): void {
    this.write("subscriptions.json", JSON.stringify(subs, null, 1));
  }
}
