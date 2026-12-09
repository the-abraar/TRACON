// macOS LaunchAgents: the engine daemon (`com.blackbird.tracon`) and periodic due hub sync (`com.blackbird.tracon.sync`).
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// The label the hand-copied plist used before `tracon service` existed, so an install replaces that one instead of racing it for the port.
export const LABEL = "com.blackbird.tracon";
export const SYNC_LABEL = "com.blackbird.tracon.sync";
export const SYNC_INTERVAL_SECONDS = 300;

export const plistPath = (home) => join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
export const logPath = (home) => join(home, "Library", "Logs", "tracon.log");
export const syncPlistPath = (home) => join(home, "Library", "LaunchAgents", `${SYNC_LABEL}.plist`);
export const syncLogPath = (home) => join(home, "Library", "Logs", "tracon-sync.log");

const runnableFile = (f) => {
  try {
    if (!statSync(f).isFile()) return false;
    accessSync(f, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** `name` as the shell finds it on PATH (Homebrew's stable symlink, not the versioned Cellar path that an upgrade deletes), else `fallback`. */
export const onPath = (name, PATH, fallback) =>
  (PATH ?? "").split(":").filter((d) => d.startsWith("/")).map((d) => join(d, name)).find(runnableFile) ?? fallback;

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The TRACON_* settings of `env`, so the agent runs on the ports and state dir of the shell that installed it.
 * A relative TRACON_STATE is made absolute: launchd starts the agent in another directory. */
export const traconEnv = (env, cwd = process.cwd()) =>
  Object.fromEntries(
    Object.entries(env)
      .filter(([k, v]) => k.startsWith("TRACON_") && v !== undefined)
      .map(([k, v]) => [k, k === "TRACON_STATE" ? resolve(cwd, v) : v]),
  );

/** The TRACON_* settings plus PATH and CLAUDE_CONFIG_DIR (when set) so launchd runs headless syncs reliably. */
export const syncEnv = (env = {}, cwd = process.cwd()) => {
  const out = traconEnv(env, cwd);
  if (env.PATH) out.PATH = env.PATH;
  if (env.CLAUDE_CONFIG_DIR) out.CLAUDE_CONFIG_DIR = resolve(cwd, env.CLAUDE_CONFIG_DIR);
  return out;
};

function renderPlist({ label, program, log, env = {}, body }) {
  const vars = Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by tracon service install. Remove with: tracon service uninstall -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${program.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
${vars.length ? `  <key>EnvironmentVariables</key>\n  <dict>\n${vars.join("\n")}\n  </dict>\n` : ""}${body}
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

/** The plist for `program` (absolute argv), with KeepAlive, RunAtLoad, stdout/stderr to `log` and `env` as its environment. */
export function plist(program, log, env = {}) {
  return renderPlist({
    label: LABEL,
    program,
    log,
    env,
    body: `  <key>RunAtLoad</key>\n  <true/>\n  <key>KeepAlive</key>\n  <true/>\n  <key>ThrottleInterval</key>\n  <integer>10</integer>`,
  });
}

/** Periodic StartInterval plist for `tracon hub sync --due`, with RunAtLoad=false so install does not spike immediately. */
export function syncPlist(program, log, env = {}, interval = SYNC_INTERVAL_SECONDS) {
  return renderPlist({
    label: SYNC_LABEL,
    program,
    log,
    env,
    body: `  <key>RunAtLoad</key>\n  <false/>\n  <key>StartInterval</key>\n  <integer>${interval}</integer>`,
  });
}

/** "running, pid 709" from `launchctl print` output; undefined if launchd doesn't know the label. */
export function serviceState(printed) {
  if (!printed) return undefined;
  const state = printed.match(/^\s*state = (.+)$/m)?.[1] ?? "unknown";
  const pid = printed.match(/^\s*pid = (\d+)$/m)?.[1];
  return pid ? `${state}, pid ${pid}` : state;
}

/** Runs `launchctl` with `args`, returning stdout or undefined on failure. */
export function runLaunchctl(args, env = process.env) {
  try {
    return execFileSync("launchctl", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env });
  } catch {
    return undefined;
  }
}

async function installAgentPlist({ label, file, body, domain, dryRun, launchctl, log, sleep }) {
  const run = (...args) => (dryRun ? void log(`would run: launchctl ${args.join(" ")}`) : launchctl(...args));
  run("bootout", `${domain}/${label}`); // stop the old one; fails harmlessly if none is loaded
  if (dryRun) {
    log(`would write ${file}:\n${body}`);
  } else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  let ok = run("bootstrap", domain, file);
  // a bootout finishes asynchronously, so the first bootstrap can fail with "Input/output error"
  for (let i = 0; !dryRun && ok === undefined && i < 5; i++) {
    await sleep(1000);
    ok = run("bootstrap", domain, file);
  }
  if (!dryRun && ok === undefined) {
    throw new Error(`launchctl bootstrap failed. Try: launchctl bootstrap ${domain} ${file}`);
  }
}

const programBase = (program) => {
  if (program.length >= 2 && program.at(-2) === "start" && program.at(-1) === "--no-open") return program.slice(0, -2);
  if (program.length >= 1 && program.at(-1) === "start") return program.slice(0, -1);
  return program;
};

/**
 * Installs or reloads the engine LaunchAgent and (when `installSync` is true) the periodic hub sync LaunchAgent.
 * In `dryRun` mode, logs the plists and launchctl commands without modifying files or launchd.
 */
export async function installService({
  home,
  uid = process.getuid(),
  env = process.env,
  program,
  syncProgram,
  syncInterval = SYNC_INTERVAL_SECONDS,
  installSync = true,
  dryRun = false,
  launchctl = (...args) => runLaunchctl(args, env),
  log = console.log,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  cwd = process.cwd(),
}) {
  const file = plistPath(home);
  const domain = `gui/${uid}`;
  await installAgentPlist({ label: LABEL, file, body: plist(program, logPath(home), traconEnv(env, cwd)), domain, dryRun, launchctl, log, sleep });
  if (!dryRun) {
    log(`Installed ${file}: the engine starts at login and restarts if it dies. Log: ${logPath(home)}. Check: tracon service status`);
  }

  let syncFile;
  if (installSync) {
    syncFile = syncPlistPath(home);
    const resolvedSyncProgram = syncProgram ?? [...programBase(program), "hub", "sync", "--due"];
    await installAgentPlist({
      label: SYNC_LABEL,
      file: syncFile,
      body: syncPlist(resolvedSyncProgram, syncLogPath(home), syncEnv(env, cwd), syncInterval),
      domain,
      dryRun,
      launchctl,
      log,
      sleep,
    });
    if (!dryRun) {
      log(`Installed ${syncFile}: due hub syncs run every ${syncInterval}s. Log: ${syncLogPath(home)}.`);
    }
  }
  return { file, ...(syncFile ? { syncFile } : {}), domain };
}

/** Unloads and removes both the engine and periodic hub sync LaunchAgents. */
export function uninstallService({
  home,
  uid = process.getuid(),
  env = process.env,
  dryRun = false,
  launchctl = (...args) => runLaunchctl(args, env),
  log = console.log,
}) {
  const domain = `gui/${uid}`;
  const agents = [
    { label: LABEL, file: plistPath(home), msg: (f) => `Removed ${f}. The engine no longer starts at login.` },
    { label: SYNC_LABEL, file: syncPlistPath(home), msg: (f) => `Removed ${f}. Scheduled hub syncs disabled.` },
  ];
  for (const { label, file, msg } of agents) {
    if (dryRun) {
      log(`would run: launchctl bootout ${domain}/${label}`);
      log(`would remove: ${file}`);
    } else {
      launchctl("bootout", `${domain}/${label}`); // stop the old one; fails harmlessly if none is loaded
      rmSync(file, { force: true });
      log(msg(file));
    }
  }
  return agents.map((a) => a.file);
}

/** Status lines for both the engine LaunchAgent and the periodic hub sync LaunchAgent. */
export function serviceStatusLines({ home, uid = process.getuid(), env = process.env, launchctl = (...args) => runLaunchctl(args, env) }) {
  const domain = `gui/${uid}`;
  return [
    { label: LABEL, file: plistPath(home), log: logPath(home) },
    { label: SYNC_LABEL, file: syncPlistPath(home), log: syncLogPath(home) },
  ].map(({ label, file, log }) => {
    const state = serviceState(launchctl("print", `${domain}/${label}`));
    return state ? `${label}: ${state} (${file}; log ${log})` : `${label}: not loaded. Install with: tracon service install`;
  });
}
