import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  installService, LABEL, logPath, onPath, plist, plistPath, serviceState, serviceStatusLines, SYNC_INTERVAL_SECONDS, SYNC_LABEL, syncEnv, syncLogPath, syncPlist, syncPlistPath, traconEnv, uninstallService,
} from "../src/service.js";

const tmp = mkdtempSync(join(tmpdir(), "tracon-service-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const mac = process.platform === "darwin";

test("the plist keeps the engine alive, starts at login, logs, and escapes paths", () => {
  const body = plist(["/a&b/node", "/x/tracon.js", "start", "--no-open"], "/L<og>/tracon.log");
  for (const key of ["KeepAlive", "RunAtLoad"]) assert.match(body, new RegExp(`<key>${key}</key>\\s*<true/>`));
  assert.match(body, /<string>\/a&amp;b\/node<\/string>\s*<string>\/x\/tracon.js<\/string>\s*<string>start<\/string>\s*<string>--no-open<\/string>/);
  assert.match(body, /<key>StandardErrorPath<\/key>\s*<string>\/L&lt;og&gt;\/tracon.log<\/string>/);
  assert.equal(plistPath("/h"), `/h/Library/LaunchAgents/${LABEL}.plist`);
  if (mac) {
    writeFileSync(join(tmp, "t.plist"), body);
    execFileSync("plutil", ["-lint", join(tmp, "t.plist")]); // throws if launchd couldn't parse it
  }
});

test("the plist carries the shell's TRACON_* settings, and only those", () => {
  const env = traconEnv({ TRACON_PORT: "5050", TRACON_STATE: "/s&t", HOME: "/h", CLAUDE_CONFIG_DIR: "/c" });
  assert.deepEqual(env, { TRACON_PORT: "5050", TRACON_STATE: "/s&t" });
  assert.deepEqual(traconEnv({ TRACON_STATE: "st" }, "/w"), { TRACON_STATE: "/w/st" }, "launchd runs the agent elsewhere");
  const body = plist(["/node"], "/log", env);
  assert.match(body, /<key>EnvironmentVariables<\/key>\s*<dict>\s*<key>TRACON_PORT<\/key>\s*<string>5050<\/string>\s*<key>TRACON_STATE<\/key>\s*<string>\/s&amp;t<\/string>\s*<\/dict>/);
  assert.doesNotMatch(plist(["/node"], "/log"), /EnvironmentVariables/);
  if (mac) {
    writeFileSync(join(tmp, "e.plist"), body);
    execFileSync("plutil", ["-lint", join(tmp, "e.plist")]);
  }
});

test("onPath prefers the PATH entry over the fallback and skips relative entries, dirs, and non-executables", () => {
  const bad = join(tmp, "bad-bin");
  const bin = join(tmp, "bin");
  mkdirSync(join(bad, "node"), { recursive: true });
  writeFileSync(join(bad, "other"), "");
  chmodSync(join(bad, "other"), 0o644);
  mkdirSync(bin);
  writeFileSync(join(bin, "node"), "");
  chmodSync(join(bin, "node"), 0o755);
  assert.equal(onPath("node", `relative:${bad}:${bin}`, "/fallback"), join(bin, "node"));
  assert.equal(onPath("other", bad, "/fallback"), "/fallback");
  assert.equal(onPath("node", "", "/fallback"), "/fallback");
  assert.equal(onPath("node", undefined, "/fallback"), "/fallback");
});

test("serviceState reads launchctl print", () => {
  assert.equal(serviceState("gui/501/x = {\n\tpath = /p\n\tstate = running\n\tpid = 709\n\t\tstate = active\n}"), "running, pid 709");
  assert.equal(serviceState("x = {\n\tstate = not running\n}"), "not running");
  assert.equal(serviceState(undefined), undefined);
});

test("service install --dry-run on a temp HOME prints the plist and writes nothing", { skip: !mac && "launchd is macOS only" }, () => {
  const home = join(tmp, "home");
  mkdirSync(home);
  const cli = join(import.meta.dirname, "../bin/tracon.js");
  // PATH without launchctl: even if --dry-run broke, this test could never boot out the owner's running engine
  const env = { HOME: home, PATH: join(tmp, "no-bin"), TRACON_PORT: "5050" };
  const out = execFileSync(process.execPath, [cli, "service", "install", "--dry-run"], { encoding: "utf8", env });
  assert.match(out, new RegExp(`would write ${plistPath(home)}`));
  assert.match(out, new RegExp(`would write ${syncPlistPath(home)}`));
  assert.match(out, /<key>KeepAlive<\/key>/);
  assert.match(out, /<key>StartInterval<\/key>\s*<integer>300<\/integer>/);
  assert.match(out, /<key>TRACON_PORT<\/key>\s*<string>5050<\/string>/, "the shell's port reaches the agent");
  assert.match(out, /would run: launchctl bootstrap gui\/\d+ /);
  assert.equal(existsSync(join(home, "Library")), false);
});

test("syncPlist and syncEnv configure periodic StartInterval sync with RunAtLoad=false, PATH, and CLAUDE_CONFIG_DIR", () => {
  const rawEnv = { TRACON_PORT: "5050", TRACON_STATE: "st", PATH: "/opt/homebrew/bin:/usr/bin", HOME: "/h", CLAUDE_CONFIG_DIR: "cfg" };
  assert.deepEqual(traconEnv(rawEnv, "/w"), { TRACON_PORT: "5050", TRACON_STATE: "/w/st" }, "traconEnv stays TRACON_*-only");
  const sEnv = syncEnv(rawEnv, "/w");
  assert.deepEqual(sEnv, { TRACON_PORT: "5050", TRACON_STATE: "/w/st", PATH: "/opt/homebrew/bin:/usr/bin", CLAUDE_CONFIG_DIR: "/w/cfg" });
  assert.deepEqual(syncEnv({ TRACON_PORT: "5050" }, "/w"), { TRACON_PORT: "5050" });

  const body = syncPlist(["/a&b/node", "/x/tracon.js", "hub", "sync", "--due"], "/L<og>/tracon-sync.log", sEnv, 120);
  assert.match(body, new RegExp(`<key>Label</key>\\s*<string>${SYNC_LABEL}</string>`));
  assert.match(body, /<key>RunAtLoad<\/key>\s*<false\/>/);
  assert.match(body, /<key>StartInterval<\/key>\s*<integer>120<\/integer>/);
  assert.doesNotMatch(body, /<key>KeepAlive<\/key>/);
  assert.match(body, /<string>hub<\/string>\s*<string>sync<\/string>\s*<string>--due<\/string>/);
  assert.match(body, /<key>PATH<\/key>\s*<string>\/opt\/homebrew\/bin:\/usr\/bin<\/string>/);
  assert.match(body, /<key>StandardErrorPath<\/key>\s*<string>\/L&lt;og&gt;\/tracon-sync\.log<\/string>/);
  assert.equal(syncPlistPath("/h"), `/h/Library/LaunchAgents/${SYNC_LABEL}.plist`);
  assert.equal(syncLogPath("/h"), "/h/Library/Logs/tracon-sync.log");
  assert.equal(SYNC_INTERVAL_SECONDS, 300);

  if (mac) {
    const p = join(tmp, "sync.plist");
    writeFileSync(p, body);
    execFileSync("plutil", ["-lint", p]);
  }
});

test("installService, serviceStatusLines, and uninstallService manage both engine and sync LaunchAgents", async () => {
  const home = join(tmp, "svc-home");
  mkdirSync(home, { recursive: true });
  const calls = [];
  const logs = [];
  const launchctl = (...args) => {
    calls.push(args);
    if (args[0] === "print") {
      if (args[1] === `gui/501/${LABEL}`) return "\tstate = running\n\tpid = 42\n";
      if (args[1] === `gui/501/${SYNC_LABEL}`) return "\tstate = not running\n";
    }
    return "";
  };

  const res = await installService({
    home,
    uid: 501,
    env: { PATH: "/opt/homebrew/bin:/usr/bin", TRACON_STATE: join(tmp, "svc-state") },
    program: ["/opt/homebrew/bin/node", "/x/tracon.js", "start", "--no-open"],
    launchctl,
    log: (m) => logs.push(m),
    sleep: async () => {},
  });
  assert.equal(res.file, plistPath(home));
  assert.equal(res.syncFile, syncPlistPath(home));
  assert.ok(existsSync(plistPath(home)));
  assert.ok(existsSync(syncPlistPath(home)));
  assert.match(readFileSync(syncPlistPath(home), "utf8"), /<string>hub<\/string>\s*<string>sync<\/string>\s*<string>--due<\/string>/);
  assert.deepEqual(
    calls.filter((c) => c[0] === "bootout" || c[0] === "bootstrap"),
    [
      ["bootout", `gui/501/${LABEL}`],
      ["bootstrap", "gui/501", plistPath(home)],
      ["bootout", `gui/501/${SYNC_LABEL}`],
      ["bootstrap", "gui/501", syncPlistPath(home)],
    ],
  );
  if (mac) {
    execFileSync("plutil", ["-lint", plistPath(home)]);
    execFileSync("plutil", ["-lint", syncPlistPath(home)]);
  }

  const loadedLines = serviceStatusLines({ home, uid: 501, launchctl });
  assert.equal(loadedLines.length, 2);
  assert.match(loadedLines[0], new RegExp(`^${LABEL}: running, pid 42 \\(${plistPath(home)}; log ${logPath(home)}\\)$`));
  assert.match(loadedLines[1], new RegExp(`^${SYNC_LABEL}: not running \\(${syncPlistPath(home)}; log ${syncLogPath(home)}\\)$`));

  const unloadedLines = serviceStatusLines({ home, uid: 501, launchctl: () => undefined });
  assert.match(unloadedLines[0], new RegExp(`^${LABEL}: not loaded`));
  assert.match(unloadedLines[1], new RegExp(`^${SYNC_LABEL}: not loaded`));

  const dryLogs = [];
  uninstallService({
    home,
    uid: 501,
    dryRun: true,
    launchctl: () => {
      throw new Error("dryRun must not call launchctl");
    },
    log: (m) => dryLogs.push(m),
  });
  assert.ok(existsSync(plistPath(home)) && existsSync(syncPlistPath(home)));
  assert.ok(dryLogs.some((l) => l.includes(`bootout gui/501/${LABEL}`)));
  assert.ok(dryLogs.some((l) => l.includes(`bootout gui/501/${SYNC_LABEL}`)));

  const unCalls = [];
  uninstallService({
    home,
    uid: 501,
    launchctl: (...args) => unCalls.push(args),
    log: () => {},
  });
  assert.deepEqual(unCalls, [
    ["bootout", `gui/501/${LABEL}`],
    ["bootout", `gui/501/${SYNC_LABEL}`],
  ]);
  assert.equal(existsSync(plistPath(home)), false);
  assert.equal(existsSync(syncPlistPath(home)), false);
});
