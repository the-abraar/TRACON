import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { generateVAPIDKeys, type PushSubscription } from "web-push";
import { parseHubAnswers } from "./hub.ts";
import { parseRuleAnswers, parseRules } from "./rules.ts";
import type { HubAnswer, PermissionRule, RuleAnswer } from "./types.ts";

/**
 * TRACON's own files under ~/.config/tracon (TRACON_STATE overrides): the device token, the local secret, the web-push
 * keys, the subscribed devices, where the hub lives (hub.json), queued hub answers (hub-answers.jsonl), permission rules
 * (rules.json), rule-made answers (rule-answers.jsonl) and the hooks' socket (engine.sock).
 * The only engine module that writes, and only these names in that directory (scripts/check.sh).
 */
type Name = "token" | "secret" | "vapid.json" | "subscriptions.json" | "accounts.json" | "hub.json" | "hub-answers.jsonl" | "rules.json" | "rule-answers.jsonl";

/** Constant-time comparison; nothing on disk = nothing is authorized. */
function same(given: string | undefined, want: string | undefined): boolean {
  if (!want || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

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

  token(): string | undefined {
    return this.read("token")?.trim() || undefined;
  }

  /** New random device token; every paired device has to pair again, and gets no pushes until it has. */
  rotateToken(): string {
    const t = randomBytes(32).toString("hex");
    this.write("token", t + "\n");
    this.saveSubscriptions([]);
    return t;
  }

  /** Check of a token a device sent. */
  tokenOk(given: string | undefined): boolean {
    return same(given, this.token());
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
    // temp file + rename: a hook or secret() reading at the same moment sees the old or the new secret, never an empty file
    // A leftover temp file (crash, reused pid) may have wider permissions: remove it and create a fresh one exclusively.
    const tmp = join(this.dir, `secret.${process.pid}.tmp`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    rmSync(tmp, { force: true });
    writeFileSync(tmp, t + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, join(this.dir, "secret"));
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

  subscriptions(): PushSubscription[] {
    try {
      const s = JSON.parse(this.read("subscriptions.json") ?? "[]");
      return Array.isArray(s) ? s : [];
    } catch {
      return [];
    }
  }

  saveSubscriptions(subs: PushSubscription[]): void {
    this.write("subscriptions.json", JSON.stringify(subs, null, 1));
  }
}
