#!/usr/bin/env node
// tracon [tui] | setup [--dry-run] | start [--no-open] | status | doctor | weekly [--days N] [--log LOG.md] [--skip DIR]... | away auto|on|off | pair [--name N] [--rotate] | devices list|revoke <id> | hooks install|uninstall | secret rotate | service install|uninstall|status [--dry-run] | hub init|register|list|add|done|move|answer|sync --due [--dry-run] | mcp
// (and `tracon hook pre-tool-use|permission-request` and `tracon hub capture|nudge`, which Claude Code hooks run)
// (needs Node >= 23.6 unless you use the compiled binary: the engine is TypeScript run by Node's type stripping)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openUrl } from "../src/open.js";
import { applyHooks, hookCommand, postSocket, sendHook } from "../src/hooks.js";
import { alertLines, accountLines, flightRow, HEAD, heldLines, hubStatusLines, row, ruleAnswerLines, summary, usesLine } from "../src/view.js";

const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  WRONG_STATE: 4,
  REFUSED: 5,
};

function die(code, msg, asJson = false) {
  console.error(asJson ? JSON.stringify({ error: msg, code }) : msg);
  process.exit(code);
}

const statusExit = (status) => (status === 404 ? EXIT.NOT_FOUND : status === 409 ? EXIT.WRONG_STATE : status === 403 ? EXIT.REFUSED : EXIT.ERROR);

const USAGE = "usage: tracon [tui] | setup [--dry-run] | start [--no-open] | status [--json] | doctor | weekly [--days N] [--log LOG.md] [--skip DIR]... | away auto|on|off | pair [--name N] [--rotate] | devices list|revoke <id> | hooks install|uninstall | secret rotate | service install|uninstall|status [--dry-run] | hub init [DIR]|register [DIR] [--cadence manual|exit|daily|weekly] [--name N]|list [--json]|add <lane> <title> [--project P] [--due D] [--urgent] [--id ID] [--after ID[,ID]] [--profile P] [--detail TEXT] [--json]|done <id> [--note N] [--json]|move <id> <lane> [--json]|answer <id> <text> [--device D] [--json]|sync --due [--dry-run] | mcp";
const [cmd = "tui", ...flags] = process.argv.slice(2);
const port = Number(process.env.TRACON_PORT ?? 4040);
const remotePort = Number(process.env.TRACON_REMOTE_PORT ?? 4041);
const base = `http://127.0.0.1:${port}`;
const uiFiles = globalThis.TRACON_UI_FILES; // set by the compiled binary's entry, which embeds the Flight Deck
const engine = () => import("../../avalokita-engine/src/server.ts");
const state = async () => new (await import("../../avalokita-engine/src/state.ts")).State();
/** Hosts the engine in this process; a port someone else holds ends it with that one line and exit 1, not a stack trace. */
const host = async () => {
  try {
    const { homedir: home } = await import("node:os");
    const { addAccount, removeAccount } = await import("../src/accounts.js");
    const backupDir = join((await state()).dir, "backups");
    const accounts = { add: (kind, name) => addAccount({ home: home(), kind, name, backupDir }), remove: (kind, name, mode) => removeAccount({ home: home(), kind, name, mode, backupDir }) };
    return await (await engine()).startEngine({ port, remotePort, uiFiles, accounts });
  } catch (e) {
    console.error(`tracon: ${e.message}`);
    process.exit(1);
  }
};
/** This program's absolute argv, as launchd and the hooks run it: the compiled binary, or node and this file. */
const self = async () => {
  const { onPath } = await import("../src/service.js");
  const PATH = process.env.PATH;
  return uiFiles ? [onPath("tracon", PATH, process.execPath)] : [onPath("node", PATH, process.execPath), fileURLToPath(import.meta.url)];
};

async function snapshot(asJson = false) {
  try {
    const res = await fetch(`${base}/api/flights`);
    if (!res.ok) die(statusExit(res.status), `Engine on :${port} returned ${res.status}`, asJson);
    return await res.json();
  } catch {
    die(EXIT.WRONG_STATE, `No engine on :${port}. Run: tracon start`, asJson);
  }
}

/** The tailscale CLI: on PATH, or inside the macOS app. */
function tailscale(...args) {
  for (const bin of ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]) {
    try {
      return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch (e) {
      if (e.code !== "ENOENT") return undefined;
    }
  }
  return undefined;
}

/** Runs git in a repo; undefined on any failure. GIT_OPTIONAL_LOCKS=0: reading must not refresh (write) a repo's index. */
const git = (repo, ...args) => {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  } catch {
    return undefined;
  }
};
const stdinText = async () => {
  let body = "";
  process.stdin.setEncoding("utf8"); // a multi-byte character split across chunks must not turn into U+FFFD
  for await (const c of process.stdin) body += c;
  return body;
};

// A stray error must not take the engine down with held prompts: log it and keep serving (held prompts time out on their own).
for (const ev of ["uncaughtException", "unhandledRejection"]) process.on(ev, (e) => console.error(`tracon: ${ev}:`, e));

if (cmd === "hook") {
  // Run by Claude Code for each prompt the hooks match. Whatever goes wrong, print nothing and exit 0: Claude Code then
  // asks at the terminal exactly as it would without TRACON.
  let out = "";
  try {
    // an event this build doesn't know (settings written by another version) must fail open too: exit 2 would block the tool
    if (!["pre-tool-use", "permission-request"].includes(flags[0])) throw new Error(`unknown hook event ${flags[0]}`);
    const body = await stdinText();
    const st = await state();
    const secret = readFileSync(join(st.dir, "secret"), "utf8").trim();
    out = await sendHook(st.sock, secret, flags[0], body);
  } catch {
    /* no state dir or secret yet: no engine has run */
  }
  process.stdout.write(out);
} else if (cmd === "setup") {
  if (flags.some((f) => f !== "--dry-run")) die(EXIT.USAGE, USAGE);
  try {
    const { setup } = await import("../src/setup.js");
    await setup({ home: homedir(), env: process.env, dryRun: flags.includes("--dry-run"), program: await self() });
  } catch (e) {
    if (!e?.reported) console.error(`tracon setup: ${e?.code === "ERR_MODULE_NOT_FOUND" ? "dependencies missing: run npm ci in the checkout" : e.message}`);
    process.exit(EXIT.ERROR);
  }
} else if (cmd === "start") {
  if (flags.some((f) => f !== "--no-open")) die(EXIT.USAGE, USAGE);
  const { url, remoteUrl } = await host();
  console.log(`Avalokita Engine watching the airspace. Flight Deck: ${url}  (ws: ${url.replace("http", "ws")}/ws)`);
  console.log(`Paired devices: ${remoteUrl} (publish it with tailscale serve; see: tracon pair)`);
  if (!flags.includes("--no-open")) openUrl(url);
} else if (cmd === "tui") {
  if (!process.stdin.isTTY) die(EXIT.WRONG_STATE, "tracon tui needs a terminal. Use: tracon status");
  // reuse a running engine, else host one in this process
  if (!(await fetch(`${base}/api/flights`).then(() => true, () => false))) await host();
  (await import("../src/tui.js")).runTui(base);
} else if (cmd === "status") {
  const asJson = flags.includes("--json");
  if (flags.some((f) => f !== "--json")) die(EXIT.USAGE, USAGE, asJson);
  let snap;
  try {
    const res = await fetch(`${base}/api/flights`);
    if (res.ok) snap = await res.json();
    else die(statusExit(res.status), `Engine on :${port} returned ${res.status}`, asJson);
  } catch {
    /* engine not running: fall back to the hub alone when one is configured */
  }
  if (snap) {
    if (asJson) {
      console.log(JSON.stringify(snap, null, 2));
    } else {
      const { flights = [], accounts = [], decisions = [], away, ruleAnswers = [], hub } = snap;
      console.log(summary(flights));
      console.log(row(...HEAD));
      for (const f of flights) for (const line of [flightRow(f), usesLine(f)]) if (line) console.log(line);
      for (const line of accountLines(accounts)) console.log(line);
      for (const line of [
        ...alertLines(flights, decisions, away?.away),
        ...heldLines(decisions, Date.now(), away?.away),
        ...ruleAnswerLines(ruleAnswers),
        ...hubStatusLines(hub),
      ]) console.log(line);
    }
  } else {
    const st = await state();
    const hubDir = st.hubDir();
    if (!hubDir) die(EXIT.WRONG_STATE, `No engine on :${port}. Run: tracon start`, asJson);
    const { readHubSnapshot } = await import("../../avalokita-engine/src/hub.ts");
    const hub = readHubSnapshot(hubDir, st.hubAnswers());
    if (asJson) console.log(JSON.stringify({ engine: false, hub }, null, 2));
    else {
      console.log(`Engine on :${port} is not running (showing hub only; run: tracon start)`);
      for (const line of hubStatusLines(hub)) console.log(line);
    }
  }
} else if (cmd === "doctor") {
  const { doctor } = await import("../src/doctor.js");
  const run = (bin, ...args) => {
    try {
      return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return undefined;
    }
  };
  const lines = await doctor({ home: homedir(), env: process.env, uid: process.getuid(), run, tailscale, here: uiFiles ? undefined : fileURLToPath(import.meta.url) });
  for (const l of lines) console.log(l);
  process.exitCode = lines.some((l) => l.startsWith("FAIL")) ? EXIT.ERROR : EXIT.OK;
} else if (cmd === "weekly") {
  const { weekly } = await import("../src/weekly.js");
  const opt = (name) => flags.flatMap((f, i) => (f === name && flags[i + 1] ? [flags[i + 1]] : []));
  const days = Number(opt("--days")[0] ?? 7);
  if (!(days > 0)) die(EXIT.USAGE, USAGE);
  const logFile = opt("--log").map((f) => resolve(f))[0];
  for (const l of weekly({ home: homedir(), days, env: process.env, logFile, skip: opt("--skip").map((f) => resolve(f)), git })) console.log(l);
} else if (cmd === "away") {
  if (flags.length !== 1 || !["auto", "on", "off"].includes(flags[0])) die(EXIT.USAGE, USAGE);
  // over the engine's socket, never TCP: whoever holds the port must not get the secret
  const st = await state();
  const res = await postSocket(st.sock, st.secret(), "/api/away", JSON.stringify({ mode: flags[0] }));
  if (!res) die(EXIT.WRONG_STATE, `No engine on ${st.sock}. Run: tracon start`);
  const r = JSON.parse(res.text);
  if (!r.mode) die(statusExit(res.status), `The engine refused: ${r.error}`);
  console.log(`away mode: ${r.mode} (${r.away ? "away: questions and plans wait for your devices" : "at the Mac: the terminal asks"})`);
} else if (cmd === "pair") {
  const rotate = flags.includes("--rotate");
  const [opt, ...name] = flags.filter((f) => f !== "--rotate");
  if (opt !== undefined && (opt !== "--name" || name.length !== 1 || !name[0].trim() || name[0].startsWith("--"))) die(EXIT.USAGE, USAGE);
  const status = tailscale("status", "--json");
  if (!status) die(EXIT.WRONG_STATE, "Tailscale is not installed or not running. Install it on this Mac and on each device (https://tailscale.com/download), sign in to the same tailnet, then run tracon pair again.");
  const { BackendState, Self } = JSON.parse(status);
  const host = Self?.DNSName?.replace(/\.$/, "");
  // before any token is made: signed out, the link would have no host, and --rotate would sign every device out for nothing
  if (BackendState !== "Running" || !host) die(EXIT.WRONG_STATE, "Open Tailscale and sign in, then run tracon pair again.");
  const st = await state();
  if (st.token()) console.log("The running engine still uses the old shared token: restart it before you open this link.\n");
  const token = rotate ? st.rotateToken(name[0]?.trim()) : st.addDevice(name[0]?.trim());
  if (rotate) console.log("Every paired device was signed out and has to pair again, each with its own link.");
  if (!(tailscale("serve", "status") ?? "").includes(`127.0.0.1:${remotePort}`))
    console.log(`Publish the engine to your tailnet (once; HTTPS, tailnet only):\n  tailscale serve --bg --https=443 http://127.0.0.1:${remotePort}\n`);
  const link = `https://${host}/#pair=${token}`;
  console.log(`Open this on one device (run tracon pair again for the next one), then Share > Add to Home Screen (iPhone) or Install app (Android/desktop):\n  ${link}\n`);
  (await import("qrcode-terminal")).default.generate(link, { small: true });
  console.log("Anyone with this link can answer your sessions' prompts. Lost it or the device? tracon devices list, then tracon devices revoke <id>");
} else if (cmd === "devices") {
  const st = await state();
  if (flags.length === 1 && flags[0] === "list") {
    const devices = st.devices();
    for (const d of devices) console.log(`${d.id.padEnd(8)}  paired ${d.createdAt.slice(0, 10)}  ${d.name}`);
    if (!devices.length) console.log("No paired devices. Run: tracon pair");
  } else if (flags.length === 2 && flags[0] === "revoke") {
    const gone = st.revokeDevice(flags[1]);
    if (!gone) die(EXIT.NOT_FOUND, `No paired device "${flags[1]}". See: tracon devices list`);
    console.log(`Revoked ${gone.id} (${gone.name}): its token no longer works and it gets no more pushes.`);
  } else die(EXIT.USAGE, USAGE);
} else if (cmd === "hooks") {
  if (flags.length !== 1 || !["install", "uninstall"].includes(flags[0])) die(EXIT.USAGE, USAGE);
  const { claudeProfiles } = await import("../../avalokita-engine/src/scanners/claude.ts");
  const dirs = claudeProfiles(homedir()).map((p) => p.dir);
  const st = await state();
  const backups = join(st.dir, "backups");
  const install = flags[0] === "install";
  // the hook command finds the state dir itself; pin a non-default one, since Claude Code won't have this shell's env
  const env = process.env.TRACON_STATE ? { TRACON_STATE: resolve(process.env.TRACON_STATE) } : {};
  if (install) st.rotateSecret(); // a secret copied from an older install (or older settings.json) stops working
  for (const line of applyHooks(dirs, install ? hookCommand(await self(), env) : undefined, backups)) console.log(line);
  if (install) console.log(`Backups of changed files: ${backups}. New sessions send held prompts to the engine; restart running sessions to be sure they do. The local secret was rotated: reload open Flight Deck pages.`);
} else if (cmd === "secret") {
  if (flags.length !== 1 || flags[0] !== "rotate") die(EXIT.USAGE, USAGE);
  (await state()).rotateSecret();
  console.log("New local secret: the old one no longer works. Reload open Flight Deck pages; the hooks and the CLI read the new one themselves.");
} else if (cmd === "service") {
  if (flags.length < 1 || !["install", "uninstall", "status"].includes(flags[0]) || flags.slice(1).some((f) => f !== "--dry-run")) die(EXIT.USAGE, USAGE);
  if (process.platform !== "darwin") die(EXIT.WRONG_STATE, "tracon service is macOS only (launchd).");
  const { installService, serviceStatusLines, uninstallService } = await import("../src/service.js");
  const dryRun = flags.includes("--dry-run"); // prints what it would do; touches neither files nor launchd
  const home = homedir(), uid = process.getuid();
  if (flags[0] === "status") {
    for (const line of serviceStatusLines({ home, uid })) console.log(line);
  } else if (flags[0] === "uninstall") {
    uninstallService({ home, uid, dryRun });
  } else {
    try {
      const baseProg = await self();
      await installService({
        home,
        uid,
        env: process.env,
        program: [...baseProg, "start", "--no-open"],
        syncProgram: [...baseProg, "hub", "sync", "--due"],
        dryRun,
      });
    } catch (e) {
      die(EXIT.ERROR, e.message);
    }
  }
} else if (cmd === "mcp") {
  const st = await state();
  const dir = () => st.hubDir() ?? (() => { throw new Error("No hub yet. Run /tracon:setup in Claude Code, or: tracon hub init"); })();
  await (await import("../src/mcp.js")).serve(process.stdin, process.stdout, { dir, git, stateDir: st.dir });
} else if (cmd === "hub" && ["capture", "nudge"].includes(flags[0])) {
  // Run by the plugin's SessionEnd / SessionStart hooks: whatever goes wrong, exit 0 and leave the session alone.
  // Skip when invoked inside a headless `tracon hub sync` session so SessionEnd does not re-dirty inbox.jsonl.
  if (process.env.TRACON_HUB_SYNCING !== "1") {
    try {
      const dir = (await state()).hubDir();
      const input = JSON.parse(await stdinText());
      const hub = await import("../src/hub.js");
      if (dir && flags[0] === "capture") hub.capture(dir, input, git);
      if (dir && flags[0] === "nudge" && typeof input.cwd === "string") process.stdout.write(hub.nudge(dir, input.cwd));
    } catch {
      /* no hub, bad input or a read-only disk: nothing to record */
    }
  }
} else if (cmd === "hub" && flags[0] === "sync") {
  const syncFlags = flags.slice(1);
  if (!syncFlags.every((f) => f === "--due" || f === "--dry-run") || !syncFlags.includes("--due")) die(EXIT.USAGE, USAGE);
  const st = await state();
  const fallbackDirs = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")];
  const currentDirs = (process.env.PATH ?? "").split(":").filter(Boolean);
  const syncPath = [...currentDirs, ...fallbackDirs.filter((d) => !currentDirs.includes(d))].join(":");
  const { onPath } = await import("../src/service.js");
  const claudeBin = onPath("claude", syncPath, "claude");
  const { syncDue } = await import("../src/hub.js");
  const res = syncDue({
    hubDir: st.hubDir(),
    stateDir: st.dir,
    git,
    claudeBin,
    env: { ...process.env, PATH: syncPath },
    dryRun: syncFlags.includes("--dry-run"),
  });
  if (res.errors.length) process.exit(EXIT.ERROR);
} else if (cmd === "hub" && ["init", "register", "list", "add", "done", "move", "answer"].includes(flags[0])) {
  const parseHubArgs = (args, { valueFlags = [], boolFlags = [] } = {}) => {
    const valueSet = new Set(valueFlags);
    const boolSet = new Set(boolFlags);
    const opts = {};
    const pos = [];
    let restPositional = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (restPositional) {
        pos.push(a);
        continue;
      }
      if (a === "--") {
        restPositional = true;
        continue;
      }
      if (a.startsWith("--")) {
        const eq = a.indexOf("=");
        const flag = eq >= 0 ? a.slice(0, eq) : a;
        if (eq >= 0) {
          if (!valueSet.has(flag)) return { error: `unknown or non-value option ${flag}`, opts };
          const val = a.slice(eq + 1);
          if (!val.trim()) return { error: `empty value for ${flag}`, opts };
          opts[flag] = val;
        } else if (boolSet.has(flag)) {
          opts[flag] = true;
        } else if (valueSet.has(flag)) {
          const next = args[i + 1];
          if (next === undefined || next.startsWith("--")) return { error: `missing value for ${flag}`, opts };
          if (!next.trim()) return { error: `empty value for ${flag}`, opts };
          opts[flag] = next;
          i++;
        } else {
          return { error: `unknown option ${flag}`, opts };
        }
      } else {
        pos.push(a);
      }
    }
    return { opts, pos };
  };
  const hubFail = (msg, code, asJson = false) => {
    console.error(asJson ? JSON.stringify({ ok: false, error: msg, code }) : `tracon: ${msg}`);
    process.exit(code);
  };
  const hubOk = (payload, text, asJson = false) => console.log(asJson ? JSON.stringify({ ok: true, ...payload }) : text);
  const isValidDate = (d) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const parsed = new Date(`${d}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === d;
  };

  const sub = flags[0];
  const st = await state();
  const hub = await import("../src/hub.js");
  const { ID, laneFile, readHub, validateHubAnswer } = await import("../../avalokita-engine/src/hub.ts");
  if (sub === "init") {
    const parsed = parseHubArgs(flags.slice(1));
    if (parsed.error) hubFail(parsed.error, 2);
    const dir = resolve(parsed.pos[0] ?? st.hubDir() ?? join(homedir(), "tracon-hub"));
    const made = hub.initHub(dir, git);
    st.setHubDir(dir);
    console.log(`Hub: ${dir}${made.length ? ` (made ${made.join(", ")})` : " (files already there, left alone)"}`);
  } else if (sub === "register") {
    const parsed = parseHubArgs(flags.slice(1), { valueFlags: ["--cadence", "--name"] });
    if (parsed.error) hubFail(parsed.error, 2);
    const dir = st.hubDir();
    if (!dir) hubFail("No hub yet. Run: tracon hub init [folder]", EXIT.NOT_FOUND);
    try {
      const p = hub.register(dir, parsed.pos[0] ?? process.cwd(), { name: parsed.opts["--name"], cadence: parsed.opts["--cadence"] });
      console.log(`Registered ${p.name} (${p.path}), sync: ${p.cadence}`);
    } catch (e) {
      hubFail(e.message, /not a folder/i.test(e.message) ? EXIT.NOT_FOUND : /cadence/i.test(e.message) ? EXIT.USAGE : EXIT.ERROR);
    }
  } else if (sub === "list") {
    const parsed = parseHubArgs(flags.slice(1), { boolFlags: ["--json"] });
    const asJson = Boolean(parsed.opts["--json"]);
    if (parsed.error || parsed.pos.length) hubFail(parsed.error ?? USAGE, EXIT.USAGE, asJson);
    const dir = st.hubDir();
    if (!dir || !existsSync(dir)) hubFail(dir ? `Hub folder not found: ${dir}` : "No hub yet. Run: tracon hub init [folder]", EXIT.NOT_FOUND, asJson);
    const { items, projects } = readHub(dir);
    const open = items.filter((x) => !x.done);
    if (asJson) console.log(JSON.stringify({ dir, items: open, projects }, null, 2));
    else {
      for (const lane of [...new Set(items.map((i) => i.lane))]) {
        console.log(`\n${lane}`);
        for (const i of open.filter((x) => x.lane === lane)) console.log(`  ${i.urgent ? "!" : " "} ${i.id}  ${i.title}${i.project ? `  (${i.project}${i.due ? `, due ${i.due}` : ""})` : ""}`);
      }
      if (!items.length) console.log(`No open items in ${dir}`);
    }
  } else if (sub === "add") {
    const parsed = parseHubArgs(flags.slice(1), {
      valueFlags: ["--project", "--due", "--id", "--after", "--profile", "--detail"],
      boolFlags: ["--urgent", "--json"],
    });
    const asJson = Boolean(parsed.opts["--json"]);
    if (parsed.error) hubFail(parsed.error, 2, asJson);
    if (parsed.pos.length !== 2) hubFail("usage: tracon hub add <lane> <title> [--project P] [--due D] [--urgent] [--id ID] [--after ID[,ID]] [--profile P] [--detail TEXT] [--json]", 2, asJson);
    const [lane, title] = parsed.pos;
    const where = laneFile(lane);
    if (!where) hubFail(`unknown lane "${lane}"`, 2, asJson);
    if (!String(title).trim()) hubFail("title is required", 2, asJson);
    const id = parsed.opts["--id"];
    if (id !== undefined && !ID.test(id)) hubFail(`invalid id "${id}"`, 2, asJson);
    const due = parsed.opts["--due"];
    if (due !== undefined && !isValidDate(due)) hubFail(`invalid due date "${due}" (expected YYYY-MM-DD)`, 2, asJson);
    const afterRaw = parsed.opts["--after"];
    let after;
    if (afterRaw !== undefined) {
      after = afterRaw.split(",").map((s) => s.trim()).filter(Boolean);
      if (!after.length || after.some((x) => !ID.test(x))) hubFail(`invalid after id list "${afterRaw}"`, 2, asJson);
    }
    const profileRaw = parsed.opts["--profile"];
    let profile;
    if (profileRaw !== undefined) {
      profile = profileRaw.replace(/\s+/g, " ").trim();
      if (!profile || /[(),]/.test(profile)) hubFail(`invalid profile "${profileRaw}"`, 2, asJson);
    }
    const dir = st.hubDir();
    if (!dir) hubFail("No hub yet. Run: tracon hub init [folder]", 3, asJson);
    if (id !== undefined && (readHub(dir).items.some((i) => i.id === id) || hub.logIds(dir).includes(id))) {
      hubFail(`id "${id}" is already used`, 4, asJson);
    }
    try {
      const item = hub.addItem(dir, {
        lane: where.lane,
        title,
        id,
        project: parsed.opts["--project"],
        due,
        urgent: Boolean(parsed.opts["--urgent"]),
        after,
        profile,
        detail: parsed.opts["--detail"],
      });
      hubOk({ item }, `Added ${item.id} to ${item.lane}: ${item.title}`, asJson);
    } catch (e) {
      hubFail(e.message, 1, asJson);
    }
  } else if (sub === "done") {
    const parsed = parseHubArgs(flags.slice(1), { valueFlags: ["--note"], boolFlags: ["--json"] });
    const asJson = Boolean(parsed.opts["--json"]);
    if (parsed.error) hubFail(parsed.error, 2, asJson);
    if (parsed.pos.length !== 1) hubFail("usage: tracon hub done <id> [--note N] [--json]", 2, asJson);
    const [id] = parsed.pos;
    if (!String(id).trim()) hubFail("id is required", 2, asJson);
    const dir = st.hubDir();
    if (!dir) hubFail("No hub yet. Run: tracon hub init [folder]", 3, asJson);
    const existing = readHub(dir).items.find((i) => i.id === id);
    if (existing?.done || (!existing && hub.logIds(dir).includes(id))) hubFail(`item "${id}" is already done`, 4, asJson);
    if (!existing) hubFail(`no item "${id}"`, 3, asJson);
    try {
      const item = hub.updateItem(dir, id, { done: true, note: parsed.opts["--note"] });
      hubOk({ item }, `Done ${item.id} (logged)`, asJson);
    } catch (e) {
      hubFail(e.message, 1, asJson);
    }
  } else if (sub === "move") {
    const parsed = parseHubArgs(flags.slice(1), { boolFlags: ["--json"] });
    const asJson = Boolean(parsed.opts["--json"]);
    if (parsed.error) hubFail(parsed.error, 2, asJson);
    if (parsed.pos.length !== 2) hubFail("usage: tracon hub move <id> <lane> [--json]", 2, asJson);
    const [id, lane] = parsed.pos;
    if (!String(id).trim()) hubFail("id is required", 2, asJson);
    const where = laneFile(lane);
    if (!where) hubFail(`unknown lane "${lane}"`, 2, asJson);
    const dir = st.hubDir();
    if (!dir) hubFail("No hub yet. Run: tracon hub init [folder]", 3, asJson);
    const existing = readHub(dir).items.find((i) => i.id === id);
    if (existing?.done || (!existing && hub.logIds(dir).includes(id))) hubFail(`item "${id}" is already done`, 4, asJson);
    if (!existing) hubFail(`no item "${id}"`, 3, asJson);
    try {
      const item = hub.updateItem(dir, id, { lane: where.lane });
      hubOk({ item }, `Moved ${item.id} to ${item.lane}`, asJson);
    } catch (e) {
      hubFail(e.message, 1, asJson);
    }
  } else if (sub === "answer") {
    const parsed = parseHubArgs(flags.slice(1), { valueFlags: ["--device"], boolFlags: ["--json"] });
    const asJson = Boolean(parsed.opts["--json"]);
    if (parsed.error) hubFail(parsed.error, 2, asJson);
    if (parsed.pos.length !== 2) hubFail("usage: tracon hub answer <id> <text> [--device D] [--json]", 2, asJson);
    const [id, answer] = parsed.pos;
    const result = validateHubAnswer({
      dir: st.hubDir(),
      answers: st.hubAnswers(),
      id,
      answer,
      device: parsed.opts["--device"],
      defaultDevice: "cli",
    });
    if (!result.ok) {
      const exitCode = result.code === "bad_input" ? 2 : result.code === "no_hub" || result.code === "not_found" ? 3 : 4;
      hubFail(result.error, exitCode, asJson);
    }
    st.appendHubAnswer(result.entry);
    hubOk({ entry: result.entry }, `Queued answer for ${result.entry.id} (${result.entry.device}): ${result.entry.answer}`, asJson);
  }
} else {
  die(EXIT.USAGE, USAGE);
}
