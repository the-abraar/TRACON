// `tracon doctor`: one pass/fail line per thing that keeps the inbox and the phone working. Read-only: it reads files,
// asks the engine's ports, git, launchctl, plutil and tailscale, and never prints a secret, token or push endpoint.
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseTiers, TIERS } from "../../avalokita-engine/src/airspace.ts";
import { FILES, parseList } from "../../avalokita-engine/src/hub.ts";
import { parseQuotaFiles, readUsage } from "../../avalokita-engine/src/quota.ts";
import { claudeProfiles } from "../../avalokita-engine/src/scanners/claude.ts";
import { State } from "../../avalokita-engine/src/state.ts";
import { LABEL, plistPath, serviceState, SYNC_LABEL, syncPlistPath } from "./service.js";

const USAGE_STALE_MS = 60 * 60_000;
const EVENTS = { PreToolUse: "pre-tool-use", PermissionRequest: "permission-request" };
const show = (name) => (name ? `~/.claude-${name.toLowerCase()}` : "~/.claude");

/** Any HTTP answer from 127.0.0.1:<port><path>, or the error. */
async function ask(port, path) {
  try {
    return (await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(2000) })).status;
  } catch (e) {
    return e.cause?.code ?? e.name;
  }
}

/** The settings.json hooks problem for one profile, or undefined when both TRACON command hooks are there and runnable. */
function hookProblem(dir) {
  let settings;
  try {
    settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
  } catch (e) {
    return e.code === "ENOENT" ? "no settings.json: run tracon hooks install" : "settings.json is not valid JSON";
  }
  for (const [ev, path] of Object.entries(EVENTS)) {
    const hooks = (settings.hooks?.[ev] ?? []).flatMap((g) => g.hooks ?? []);
    const cmd = hooks.find((h) => h.type === "command" && /tracon/.test(h.command ?? "") && (h.command ?? "").endsWith(` hook ${path}`));
    if (!cmd) {
      const http = hooks.some((h) => h.type === "http" && /\/hook\//.test(h.url ?? ""));
      return `${ev}: ${http ? "old HTTP hook, which the engine no longer serves" : "no TRACON hook"}: run tracon hooks install`;
    }
    // hookCommand quotes each argv word; a moved checkout or an uninstalled binary breaks every prompt silently
    const missing = [...cmd.command.matchAll(/(?:^|\s)'(\/[^']*)'/g)].map((m) => m[1]).find((p) => !existsSync(p));
    if (missing) return `${ev}: the hook runs ${missing}, which does not exist: run tracon hooks install`;
  }
  return undefined;
}

const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return undefined;
  }
};
const unquote = (w) => w.replace(/"([^"]*)"|'([^']*)'|\\(.)/g, (_m, a, b, c) => a ?? b ?? c);
const runnable = (f) => {
  try {
    accessSync(f, constants.X_OK);
    return statSync(f).isFile();
  } catch {
    return false;
  }
};

/** The file a shell word names, or undefined when that can't be known here (a bare name, or a variable we don't have). */
function pathOf(word, home, pluginRoot) {
  let t = word.startsWith("~/") ? join(home, unquote(word.slice(2))) : unquote(word);
  if (pluginRoot) t = t.replace(/^\$\{?CLAUDE_PLUGIN_ROOT\}?(?=\/)/, pluginRoot);
  return isAbsolute(t) && !t.includes("$") ? t : undefined;
}

/** The program and quoted absolute arguments a hook command runs that do not exist, first one only. */
function missingInHook(command, home, pluginRoot) {
  const first = /^[\s(]*((?:"[^"]*"|'[^']*'|\\.|[^\s"'\\;&|<>()])+)/.exec(command)?.[1] ?? "";
  // only quoted or plugin-rooted arguments: an unquoted one may be a redirect target that need not exist yet
  const args = [...command.matchAll(/\s(?:(['"])((?:\/|\$\{?CLAUDE_PLUGIN_ROOT)[^'"]*)\1|(\$\{?CLAUDE_PLUGIN_ROOT\}?\/[^\s;&|<>()]+))/g)].map((m) => m[2] ?? m[3]);
  return [first, ...args].map((w) => pathOf(w, home, pluginRoot)).find((f) => f && !existsSync(f));
}

const hookCommands = (hooks) =>
  Object.values(hooks ?? {})
    .flat()
    .flatMap((g) => g?.hooks ?? [])
    .filter((h) => h?.type === "command" && typeof h.command === "string")
    .map((h) => h.command);

/**
 * What else a Claude profile runs that is not there: hook scripts (its settings' and its enabled plugins') and MCP server
 * commands. Ported from claude-storehouse's checkHooks/checkMcp (MIT, Sumonta Saha Mridul, src/scan/doctor.js).
 * Names and paths only: a command line can carry a token, so it is never printed whole.
 */
export function configProblems(dir, home, pathDirs) {
  const problems = [];
  let checked = 0;
  const settings = readJson(join(dir, "settings.json")) ?? {};
  const hook = (command, where, root) => {
    if (/tracon/.test(command) && / hook [a-z-]+$/.test(command)) return; // the "hooks" check owns TRACON's own
    checked++;
    const gone = missingInHook(command, home, root);
    if (gone) problems.push(`${where} hook runs ${gone}, which does not exist`);
  };
  for (const c of hookCommands(settings.hooks)) hook(c, "a settings.json");
  // [where, name, server, plugin root] for every MCP server this profile can start
  const servers = [];
  const addServers = (where, map, root) => {
    const m = map?.mcpServers ?? map; // .mcp.json wraps its map in mcpServers; .claude.json and plugin.json may not
    if (m && typeof m === "object" && !Array.isArray(m)) for (const [name, srv] of Object.entries(m)) servers.push([where, name, srv, root]);
  };
  const installed = readJson(join(dir, "plugins", "installed_plugins.json"))?.plugins ?? {};
  for (const [id, on] of Object.entries(settings.enabledPlugins ?? {})) {
    const root = on === true && Array.isArray(installed[id]) ? installed[id].find((i) => typeof i?.installPath === "string")?.installPath : undefined;
    if (!root) continue;
    // hooks/hooks.json, plus whatever plugin.json's "hooks" names: a file, a list of files, or the hooks inline
    const manifest = readJson(join(root, ".claude-plugin", "plugin.json")) ?? {};
    const declared = manifest.hooks;
    const files = new Set([join(root, "hooks", "hooks.json"), ...[declared].flat().filter((f) => typeof f === "string").map((f) => resolve(root, f))]);
    const sets = [...[...files].map((f) => readJson(f)?.hooks), declared && typeof declared === "object" && !Array.isArray(declared) ? (declared.hooks ?? declared) : undefined]; // inline: with or without the hooks.json wrapper
    for (const c of sets.flatMap(hookCommands)) hook(c, `plugin ${id}'s`, root);
    // MCP servers: .mcp.json, plus plugin.json's "mcpServers" (a file, a list of files, or the servers inline)
    const mcp = manifest.mcpServers;
    const mcpFiles = new Set([join(root, ".mcp.json"), ...[mcp].flat().filter((f) => typeof f === "string").map((f) => resolve(root, f))]);
    for (const f of mcpFiles) addServers(`plugin ${id}'s`, readJson(f), root);
    if (mcp && typeof mcp === "object" && !Array.isArray(mcp)) addServers(`plugin ${id}'s`, mcp, root);
  }

  // ~/.claude keeps its MCP servers in ~/.claude.json; a CLAUDE_CONFIG_DIR profile in its own .claude.json
  const cfg = readJson(resolve(dir) === join(home, ".claude") ? join(home, ".claude.json") : join(dir, ".claude.json")) ?? {};
  addServers("", cfg.mcpServers);
  for (const [path, project] of Object.entries(cfg.projects ?? {})) {
    addServers("", project?.mcpServers);
    // a project's checked-in .mcp.json; projects deleted since leave nothing to read
    addServers(`${path}/.mcp.json's`, readJson(join(path, ".mcp.json")));
  }
  const seen = new Set();
  for (const [where, name, srv, root] of servers) {
    let cmd = typeof srv?.command === "string" ? srv.command : "";
    if (root) cmd = cmd.replace(/^\$\{?CLAUDE_PLUGIN_ROOT\}?(?=\/)/, root);
    if (!cmd || (srv.type ?? "stdio") !== "stdio" || cmd.includes("$") || seen.has(`${name}\0${cmd}`)) continue;
    seen.add(`${name}\0${cmd}`);
    checked++;
    const label = `${where ? where + " " : ""}MCP server ${name}`;
    const file = cmd.startsWith("~/") ? join(home, cmd.slice(2)) : cmd;
    if (file.includes("/")) {
      if (isAbsolute(file) && !runnable(file)) problems.push(`${label} runs ${file}, which is not there or not executable`);
    } else if (!pathDirs.some((d) => runnable(join(d, file)))) problems.push(`${label} runs ${file}, which is not on PATH`);
  }
  return { problems, checked };
}

/** Plugin status `[level, msg]` for one profile: checks `enabledPlugins` and `plugins/installed_plugins.json`. */
function pluginStatus(dir) {
  let settings;
  const settingsFile = join(dir, "settings.json");
  if (existsSync(settingsFile)) {
    try {
      settings = JSON.parse(readFileSync(settingsFile, "utf8"));
    } catch {
      return ["FAIL", "settings.json is not valid JSON"];
    }
  }
  const enabled = settings?.enabledPlugins?.["tracon@tracon"];
  let installedFile;
  const installedPath = join(dir, "plugins", "installed_plugins.json");
  if (existsSync(installedPath)) {
    try {
      installedFile = JSON.parse(readFileSync(installedPath, "utf8"));
    } catch {
      return ["FAIL", "plugins/installed_plugins.json is not valid JSON"];
    }
  }
  const installed = installedFile?.plugins?.["tracon@tracon"];
  const recorded = Array.isArray(installed) ? installed.length > 0 : Boolean(installed);
  const hasInstall = Array.isArray(installed) && installed.some((i) => typeof i?.installPath === "string" && existsSync(i.installPath));
  if (enabled === true && hasInstall) return ["ok", "tracon@tracon installed"];
  if ((enabled === true || recorded) && !hasInstall) return ["FAIL", "tracon@tracon enabled/recorded but missing installPath: run tracon setup"];
  if (hasInstall) return ["warn", "tracon@tracon installed but disabled in settings.json"];
  return ["warn", "not installed: run tracon setup"];
}

/** Hub status `[level, msg]` for a configured hub folder (or warn when unconfigured). */
function hubStatus(hubDir) {
  if (!hubDir) return ["warn", "not configured (run /tracon:setup in Claude Code, or tracon hub init)"];
  try {
    if (!existsSync(hubDir) || !statSync(hubDir).isDirectory()) return ["FAIL", `${hubDir} does not exist: run tracon hub init`];
    const listFiles = ["owner", "agent"].map((f) => [f, join(hubDir, FILES[f])]).filter(([, p]) => existsSync(p) && statSync(p).isFile());
    if (!listFiles.length) return ["FAIL", `${hubDir} has neither ${FILES.owner} nor ${FILES.agent}: run tracon hub init`];
    const projectsFile = join(hubDir, "projects.json");
    let projects = [];
    if (existsSync(projectsFile)) {
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(projectsFile, "utf8"));
      } catch {
        return ["FAIL", `${projectsFile} is not valid JSON`];
      }
      if (!Array.isArray(parsed?.projects)) return ["FAIL", `${projectsFile} is missing a projects array`];
      projects = parsed.projects;
    }
    const items = listFiles.flatMap(([f, p]) => parseList(readFileSync(p, "utf8"), f).filter((i) => !i.done));
    return ["ok", `${hubDir} (${items.length} open item(s), ${projects.length} project(s))`];
  } catch (e) {
    return ["FAIL", `${hubDir}: ${e.message}`];
  }
}

/**
 * The doctor's lines ("ok   <check>: ...", "warn ...", "FAIL ...").
 * run(bin, ...args) returns stdout or undefined; tailscale(...args) the same for the tailscale CLI.
 * The engine's settings come from the LaunchAgent's EnvironmentVariables when it has one (that is what the engine runs with), else `env`.
 */
export async function doctor({ home, env, uid, run, tailscale, here, now = Date.now() }) {
  const out = [];
  const say = (level, check, msg) => out.push(`${level.padEnd(4)} ${check}: ${msg}`);

  // launchd agent and the environment it gives the engine
  const file = plistPath(home);
  let plist;
  if (existsSync(file)) {
    try {
      plist = JSON.parse(run("plutil", "-convert", "json", "-o", "-", file) ?? "");
    } catch {
      say("FAIL", "service", `${file} is not a readable plist`);
    }
  }
  const state = serviceState(run("launchctl", "print", `gui/${uid}/${LABEL}`));
  if (!plist) say("warn", "service", `no LaunchAgent (${file}): the engine stops at logout. Install with: tracon service install`);
  else say(state?.startsWith("running") ? "ok" : "FAIL", "service", state ? `${LABEL} ${state}` : `${LABEL} not loaded: launchctl bootstrap gui/${uid} ${file}`);
  const shellVars = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("TRACON_")));
  const cfg = plist ? (plist.EnvironmentVariables ?? {}) : shellVars;
  if (plist) {
    // names only: values are paths and specs, but a doctor that prints nothing it reads can be pasted anywhere
    const differ = [...new Set([...Object.keys(shellVars), ...Object.keys(cfg).filter((k) => k.startsWith("TRACON_"))])].filter((k) => shellVars[k] !== cfg[k]);
    say(differ.length ? "FAIL" : "ok", "plist env", differ.length ? `differs from this shell for ${differ.join(", ")}: re-run tracon service install from the shell you want` : "matches this shell's TRACON_* variables");
  }

  // the engine on both ports
  const port = Number(cfg.TRACON_PORT ?? 4040), remote = Number(cfg.TRACON_REMOTE_PORT ?? 4041);
  const local = await ask(port, "/api/flights");
  say(local === 200 ? "ok" : "FAIL", "engine local", local === 200 ? `127.0.0.1:${port} answers` : `127.0.0.1:${port}: ${local}`);
  const far = await ask(remote, "/api/flights");
  say(far === 401 ? "ok" : "FAIL", "engine remote", far === 401 ? `127.0.0.1:${remote} answers and asks for the device token` : `127.0.0.1:${remote}: ${far}`);

  // the code the engine runs vs origin/main (as of the last git fetch: the doctor doesn't touch the network)
  const arg = plist?.ProgramArguments?.find((a) => /tracon\.js$/.test(a)); // the hand-copied plist gives it relative to WorkingDirectory
  const prog = arg ? resolve(plist.WorkingDirectory ?? "/", arg) : plist ? undefined : here;
  if (!prog) say("warn", "engine code", "compiled binary: no checkout to compare");
  else {
    const repo = resolve(dirname(prog), "../../..");
    const git = (...a) => run("git", "-C", repo, ...a)?.trim();
    const head = git("rev-parse", "--short", "HEAD"), behind = git("rev-list", "--count", "HEAD..origin/main");
    if (!head || behind === undefined) say("warn", "engine code", `${repo}: not a git checkout with origin/main`);
    else say(behind === "0" ? "ok" : "FAIL", "engine code", behind === "0" ? `${repo} at ${head}, has origin/main` : `${repo} at ${head} is ${behind} commit(s) behind origin/main: git pull --ff-only, then restart the engine`);
    // shortcut: an engine started before the last pull still runs the old code; compare its start time to HEAD's if that bites
  }

  // hooks in every Claude profile
  const profiles = claudeProfiles(home, env);
  if (!profiles.length) say("FAIL", "hooks", `no Claude profile with a projects/ folder under ${home}`);
  for (const p of profiles) {
    const bad = hookProblem(p.dir);
    say(bad ? "FAIL" : "ok", `hooks ${show(p.name)}`, bad ?? "both command hooks installed");
  }

  // everything else each profile runs: hook scripts (settings and plugins) and MCP server commands
  const pathDirs = (env.PATH ?? "").split(":").filter(Boolean);
  for (const p of profiles) {
    const { problems, checked } = configProblems(p.dir, home, pathDirs);
    say(problems.length ? "warn" : "ok", `config ${show(p.name)}`, problems.length ? problems.join("; ") : `${checked} hook and MCP command(s) checked`);
  }
  for (const p of profiles) {
    const [level, msg] = pluginStatus(p.dir);
    say(level, `plugin ${show(p.name)}`, msg);
  }

  // state dir: secret, pairing, push
  const dir = cfg.TRACON_STATE ?? join(home, ".config", "tracon");
  say(existsSync(join(dir, "secret")) ? "ok" : "FAIL", "secret", existsSync(join(dir, "secret")) ? `present in ${dir}` : `missing in ${dir}: start the engine once`);
  const paired = new State(dir).devices().length;
  let subs = 0;
  try {
    const s = JSON.parse(readFileSync(join(dir, "subscriptions.json"), "utf8"));
    subs = Array.isArray(s) ? s.length : 0;
  } catch {
    /* none yet */
  }
  // phone access is optional: its parts are broken only once a device is paired
  const phoneBad = paired ? "FAIL" : "warn", optional = paired ? "" : "optional (phone access): ";
  say(paired ? "ok" : "warn", "pairing", paired ? `${paired} device(s): tracon devices list` : `${optional}no paired device: run tracon pair`);
  say(subs ? "ok" : phoneBad, "push", subs ? `${subs} device(s) subscribed` : `${optional}no device subscribed: open the paired app and allow notifications`);
  const hubFile = join(dir, "hub.json");
  let hubJson;
  let hubJsonError = false;
  if (existsSync(hubFile)) {
    try {
      hubJson = JSON.parse(readFileSync(hubFile, "utf8"));
    } catch {
      hubJsonError = true;
    }
  }
  const hubDir = cfg.TRACON_HUB || env.TRACON_HUB || (typeof hubJson?.dir === "string" && hubJson.dir ? hubJson.dir : undefined);
  const [hubLevel, hubMsg] = hubJsonError ? ["FAIL", `${hubFile} is not valid JSON`] : hubStatus(hubDir);
  say(hubLevel, "hub", hubMsg);

  const syncFile = syncPlistPath(home);
  if (!existsSync(syncFile)) {
    say("warn", "hub sync", `no sync LaunchAgent (${syncFile}): scheduled exit/daily/weekly syncs will not run automatically; run tracon service install`);
  } else {
    let syncPlistObj;
    try {
      syncPlistObj = JSON.parse(run("plutil", "-convert", "json", "-o", "-", syncFile) ?? "");
    } catch {
      syncPlistObj = undefined;
    }
    if (!syncPlistObj) {
      say("FAIL", "hub sync", `${syncFile} is not a readable plist`);
    } else {
      const syncState = serviceState(run("launchctl", "print", `gui/${uid}/${SYNC_LABEL}`));
      say(
        syncState !== undefined ? "ok" : "FAIL",
        "hub sync",
        syncState !== undefined ? `${SYNC_LABEL} ${syncState}` : `${SYNC_LABEL} not loaded: launchctl bootstrap gui/${uid} ${syncFile}`,
      );
    }
  }

  // Tailscale and the serve mapping to the remote port
  const ts = tailscale("status", "--json");
  let backend;
  try {
    backend = JSON.parse(ts ?? "").BackendState;
  } catch {
    /* not installed or not answering */
  }
  say(backend === "Running" ? "ok" : phoneBad, "tailscale", backend === "Running" ? "running" : optional + (ts === undefined ? "not installed or not running" : `state ${backend ?? "unknown"}: open Tailscale and sign in`));
  const served = (tailscale("serve", "status") ?? "").includes(`127.0.0.1:${remote}`);
  say(served ? "ok" : phoneBad, "tailscale serve", served ? `publishes 127.0.0.1:${remote}` : `${optional}not publishing 127.0.0.1:${remote}: tailscale serve --bg --https=443 http://127.0.0.1:${remote}`);

  // usage mirrors (TRACON_QUOTA) and plans (TRACON_TIERS)
  const mirrors = parseQuotaFiles(cfg.TRACON_QUOTA);
  for (const p of profiles) {
    const f = mirrors.get(p.name);
    if (f === undefined) {
      say("warn", `usage ${show(p.name)}`, "no mirror in TRACON_QUOTA: QUOTA shows n/a");
      continue;
    }
    const u = readUsage(f, now);
    if (!u) say("FAIL", `usage ${show(p.name)}`, `${f} is missing or has no (epoch ...) reading`);
    else {
      const age = Math.round((now - Date.parse(u.updatedAt)) / 60_000);
      say(now - Date.parse(u.updatedAt) > USAGE_STALE_MS ? "warn" : "ok", `usage ${show(p.name)}`, `read ${age} min ago`);
    }
  }
  const spec = (cfg.TRACON_TIERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = spec.filter((s) => !TIERS.has(s.split("=")[1]?.trim()));
  const tiers = parseTiers(cfg.TRACON_TIERS);
  const names = new Set(profiles.map((p) => p.name));
  const orphan = [...tiers.keys()].filter((k) => !names.has(k));
  if (unknown.length) say("FAIL", "tiers", `not a plan: ${unknown.join(", ")} (use ${[...TIERS].join(", ")})`);
  else if (orphan.length) say("warn", "tiers", `no such profile: ${orphan.map(show).join(", ")}`);
  else say("ok", "tiers", profiles.map((p) => `${show(p.name)}=${tiers.get(p.name) ?? "pro_20 (default)"}`).join(", ") || "none");
  return out;
}
