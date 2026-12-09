// macOS LaunchAgent that starts the engine at login and restarts it if it dies (`tracon service install`).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// The label the hand-copied plist used before `tracon service` existed, so an install replaces that one instead of racing it for the port.
export const LABEL = "com.blackbird.tracon";

export const plistPath = (home) => join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
export const logPath = (home) => join(home, "Library", "Logs", "tracon.log");

/** `name` as the shell finds it on PATH (Homebrew's stable symlink, not the versioned Cellar path that an upgrade deletes), else `fallback`. */
export const onPath = (name, PATH, fallback) =>
  (PATH ?? "").split(":").filter((d) => d.startsWith("/")).map((d) => join(d, name)).find((f) => existsSync(f)) ?? fallback;

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The TRACON_* settings of `env`, so the agent runs on the ports and state dir of the shell that installed it.
 * A relative TRACON_STATE is made absolute: launchd starts the agent in another directory. */
export const traconEnv = (env, cwd = process.cwd()) =>
  Object.fromEntries(
    Object.entries(env)
      .filter(([k, v]) => k.startsWith("TRACON_") && v !== undefined)
      .map(([k, v]) => [k, k === "TRACON_STATE" ? resolve(cwd, v) : v]),
  );

/** The plist for `program` (absolute argv), with KeepAlive, RunAtLoad, stdout/stderr to `log` and `env` as its environment. */
export function plist(program, log, env = {}) {
  const vars = Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by tracon service install. Remove with: tracon service uninstall -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${program.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
${vars.length ? `  <key>EnvironmentVariables</key>\n  <dict>\n${vars.join("\n")}\n  </dict>\n` : ""}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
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

/**
 * Installs or reloads the macOS LaunchAgent plist and bootstraps it into launchd.
 * In `dryRun` mode, logs the plist and launchctl commands without modifying files or launchd.
 */
export async function installService({
  home,
  uid = process.getuid(),
  env = process.env,
  program,
  dryRun = false,
  launchctl = (...args) => runLaunchctl(args, env),
  log = console.log,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  cwd = process.cwd(),
}) {
  const file = plistPath(home);
  const domain = `gui/${uid}`;
  const run = (...args) => (dryRun ? void log(`would run: launchctl ${args.join(" ")}`) : launchctl(...args));
  run("bootout", `${domain}/${LABEL}`); // stop the old one; fails harmlessly if none is loaded
  const body = plist(program, logPath(home), traconEnv(env, cwd));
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
  if (!dryRun) {
    log(`Installed ${file}: the engine starts at login and restarts if it dies. Log: ${logPath(home)}. Check: tracon service status`);
  }
  return { file, domain };
}
