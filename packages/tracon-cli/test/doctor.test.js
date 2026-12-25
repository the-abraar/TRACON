import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { configProblems, doctor } from "../src/doctor.js";
import { hookCommand, withHooks } from "../src/hooks.js";
import { plist, plistPath, SYNC_LABEL, syncLogPath, syncPlist, syncPlistPath } from "../src/service.js";

// `tracon doctor` on a fake HOME, with tailscale and launchctl stubbed on PATH; real git and plutil (macOS) read the fakes.
const mac = process.platform === "darwin";
const tmp = mkdtempSync(join(tmpdir(), "tracon-doctor-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const CLI = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
const SECRET = "s3cr3t-local-value", TOKEN = "t0ken-device-value", ENDPOINT = "https://push.example/endp0int-value";
const write = (f, s) => (mkdirSync(dirname(f), { recursive: true }), writeFileSync(f, s));
const serve = (status) =>
  new Promise((ok) => {
    const s = createServer((_q, r) => r.writeHead(status).end("{}")).listen(0, "127.0.0.1", () => ok(s));
  });
const stub = (dir, name, body) => (write(join(dir, name), `#!/bin/sh\n${body}\n`), chmodSync(join(dir, name), 0o755));

/** A fake HOME. healthy: every check passes; otherwise each check has something wrong. */
async function world(name, healthy) {
  const root = join(tmp, name), home = join(root, "home"), state = join(root, "state"), bin = join(root, "bin"), repo = join(root, "repo");
  const servers = healthy ? [await serve(200), await serve(401)] : [];
  const [port, remotePort] = healthy ? servers.map((s) => s.address().port) : [1, 2]; // nothing listens on 1 or 2
  after(() => servers.forEach((s) => s.close()));

  const git = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
  mkdirSync(repo, { recursive: true });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "a");
  git("commit", "-q", "--allow-empty", "-m", "b");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  if (!healthy) git("checkout", "-q", "HEAD~1"); // one commit behind origin/main
  const prog = join(repo, "packages", "tracon-cli", "bin", "tracon.js");
  write(prog, "");

  const good = withHooks({}, hookCommand([process.execPath, prog]));
  write(join(home, ".claude", "settings.json"), JSON.stringify(good));
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  for (const [p, settings] of [
    ["A", healthy ? good : { hooks: { PreToolUse: [{ hooks: [{ type: "http", url: "http://127.0.0.1:4040/hook/pre-tool-use", headers: { "x-tracon-secret": SECRET } }] }] } }],
    ["B", healthy ? good : withHooks({}, hookCommand(["/gone/node", "/gone/tracon.js"]))],
  ]) {
    write(join(home, `.claude-${p.toLowerCase()}`, "settings.json"), JSON.stringify(settings));
    mkdirSync(join(home, `.claude-${p.toLowerCase()}`, "projects"), { recursive: true });
  }

  const mirror = join(root, "usage-a.md");
  if (healthy) write(mirror, `**5-hour window: 17% used.** Resets 2099-01-01 00:00 +06\n(epoch ${Math.floor(Date.now() / 1000) - 300})\n`);
  const vars = {
    TRACON_PORT: String(port),
    TRACON_REMOTE_PORT: String(remotePort),
    TRACON_STATE: state,
    TRACON_TIERS: healthy ? "A=max,B=team_100" : "A=max,B=platinum",
    TRACON_QUOTA: `A=${mirror}`,
  };
  write(plistPath(home), plist([process.execPath, prog, "start", "--no-open"], join(root, "log"), vars));
  write(join(state, "devices.json"), JSON.stringify([{ id: "ab12cd34", name: "phone", hash: TOKEN, createdAt: "2026-12-24T00:00:00.000Z" }]));
  if (healthy) {
    write(join(state, "secret"), SECRET + "\n");
    write(join(state, "subscriptions.json"), JSON.stringify([{ endpoint: ENDPOINT, keys: { auth: SECRET, p256dh: TOKEN } }]));
  }

  stub(bin, "launchctl", healthy ? 'printf "\\tstate = running\\n\\tpid = 42\\n"' : "exit 113");
  stub(bin, "tailscale", healthy ? `[ "$1" = status ] && echo '{"BackendState":"Running"}' || echo "|-- / proxy http://127.0.0.1:${remotePort}"` : `[ "$1" = status ] && echo '{"BackendState":"Stopped"}' || echo "No serve config"`);

  // the shell running doctor: no CLAUDE_CONFIG_DIR, and (when broken) a TRACON_PORT the plist doesn't have
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, ...vars, ...(healthy ? {} : { TRACON_PORT: "5999" }) };
  // async: the fake engine ports are served by this process
  const r = await new Promise((ok) => execFile(process.execPath, [CLI, "doctor"], { env, timeout: 30_000 }, (e, stdout, stderr) => ok({ status: e ? e.code : 0, stdout, stderr })));
  return { ...r, line: (check) => r.stdout.split("\n").find((l) => l.slice(5).startsWith(`${check}:`)) ?? `(no ${check} line)` };
}

test("doctor: a healthy setup is all ok and exits 0", { skip: !mac && "reads the plist with plutil" }, async () => {
  const r = await world("healthy", true);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const check of ["service", "plist env", "engine local", "engine remote", "engine code", "hooks ~/.claude", "hooks ~/.claude-a", "hooks ~/.claude-b", "secret", "pairing", "push", "tailscale", "tailscale serve", "usage ~/.claude-a", "tiers"])
    assert.match(r.line(check), /^ok /, check);
  assert.match(r.line("tiers"), /~\/\.claude-a=max, ~\/\.claude-b=team_100/);
  assert.match(r.line("pairing"), /1 device/);
  assert.match(r.line("push"), /1 device/);
  assert.match(r.line("usage ~/.claude"), /^warn .*no mirror/);
  assert.match(r.line("hub sync"), /^warn .*no sync LaunchAgent/);
  for (const s of [SECRET, TOKEN, ENDPOINT]) assert.ok(!r.stdout.includes(s), "no secret, token or push endpoint in the output");
});

test("doctor: each broken part gets a FAIL line saying what to do, and exit 1", { skip: !mac && "reads the plist with plutil" }, async () => {
  const r = await world("broken", false);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const want = {
    service: /not loaded/,
    "plist env": /TRACON_PORT/,
    "engine local": /127\.0\.0\.1:1: /,
    "engine remote": /127\.0\.0\.1:2: /,
    "engine code": /1 commit\(s\) behind origin\/main/,
    "hooks ~/.claude-a": /old HTTP hook.*tracon hooks install/,
    "hooks ~/.claude-b": /\/gone\/node, which does not exist/,
    secret: /missing/,
    push: /no device subscribed/,
    tailscale: /Stopped/,
    "tailscale serve": /tailscale serve --bg/,
    "usage ~/.claude-a": /missing/,
    tiers: /B=platinum/,
  };
  for (const [check, re] of Object.entries(want)) assert.match(r.line(check), new RegExp(`^FAIL .*${re.source}`), check);
  assert.match(r.line("hooks ~/.claude"), /^ok /);
  assert.ok(!r.stdout.includes(SECRET), "the secret in an old settings.json is not echoed");
});

test("configProblems: missing hook scripts (settings and plugins) and MCP commands, never a whole command line", () => {
  const home = join(tmp, "config"), dir = join(home, ".claude-x"), plug = join(dir, "plugins", "cache", "p");
  const bin = join(home, "bin");
  stub(bin, "on-path", "true");
  stub(plug, "ok.sh", "true");
  const cmd = (command) => [{ hooks: [{ type: "command", command }] }];
  write(join(dir, "settings.json"), JSON.stringify({
    enabledPlugins: { "p@m": true, "off@m": false },
    hooks: {
      Stop: cmd(`'${join(home, "gone.sh")}' --token=${SECRET}`),
      SessionStart: cmd("echo hi"), // a bare name: nothing to check
      PreToolUse: cmd(`'${process.execPath}' '/gone/tracon.js' hook pre-tool-use`), // TRACON's own: the hooks check owns it
    },
  }));
  write(join(dir, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "p@m": [{ installPath: plug }], "off@m": [{ installPath: "/nowhere" }] } }));
  write(join(plug, ".claude-plugin", "plugin.json"), JSON.stringify({ hooks: "./extra.json", mcpServers: { e: { command: "${CLAUDE_PLUGIN_ROOT}/gone-server" } } }));
  write(join(plug, ".mcp.json"), JSON.stringify({ mcpServers: { f: { command: "${CLAUDE_PLUGIN_ROOT}/ok.sh" } } }));
  const proj = join(home, "proj");
  write(join(proj, ".mcp.json"), JSON.stringify({ mcpServers: { g: { command: "not-on-path-either" } } }));
  write(join(plug, "extra.json"), JSON.stringify({ hooks: { Stop: cmd('node "${CLAUDE_PLUGIN_ROOT}/missing.js"'), SessionEnd: cmd("${CLAUDE_PLUGIN_ROOT}/ok.sh") } }));
  write(join(dir, ".claude.json"), JSON.stringify({
    mcpServers: { a: { command: "on-path" }, b: { command: "not-on-path" }, web: { type: "http", url: "https://x" } },
    projects: { "/p": { mcpServers: { c: { command: "/gone/server" }, d: { command: "$HOME/x" } } }, [proj]: {}, "/deleted/project": {} },
  }));
  const { problems, checked } = configProblems(dir, home, [bin]);
  assert.deepEqual(problems, [
    `a settings.json hook runs ${join(home, "gone.sh")}, which does not exist`,
    `plugin p@m's hook runs ${join(plug, "missing.js")}, which does not exist`,
    `plugin p@m's MCP server e runs ${join(plug, "gone-server")}, which is not there or not executable`,
    "MCP server b runs not-on-path, which is not on PATH",
    "MCP server c runs /gone/server, which is not there or not executable",
    `${proj}/.mcp.json's MCP server g runs not-on-path-either, which is not on PATH`,
  ]);
  assert.equal(checked, 2 + 2 + 2 + 3 + 1);
  assert.ok(!problems.join().includes(SECRET));
});

test("doctor plugin check: ok when enabled with installPath, warn when uninstalled, FAIL when broken", async () => {
  const home = join(tmp, "plugin-home");
  const state = join(tmp, "plugin-state");
  const installDir = join(tmp, "plugin-cache");
  mkdirSync(installDir, { recursive: true });

  // default ~/.claude: not installed -> warn
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  // ~/.claude-a: enabled and installPath exists -> ok
  mkdirSync(join(home, ".claude-a", "projects"), { recursive: true });
  write(join(home, ".claude-a", "settings.json"), JSON.stringify({ enabledPlugins: { "tracon@tracon": true } }));
  write(join(home, ".claude-a", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "tracon@tracon": [{ installPath: installDir }] } }));
  // ~/.claude-b: enabled without installed_plugins.json entry -> FAIL
  mkdirSync(join(home, ".claude-b", "projects"), { recursive: true });
  write(join(home, ".claude-b", "settings.json"), JSON.stringify({ enabledPlugins: { "tracon@tracon": true } }));
  // ~/.claude-c: recorded with missing installPath -> FAIL
  mkdirSync(join(home, ".claude-c", "projects"), { recursive: true });
  write(join(home, ".claude-c", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "tracon@tracon": [{ installPath: join(tmp, "gone") }] } }));
  // ~/.claude-d: valid installPath but explicitly disabled -> warn disabled
  mkdirSync(join(home, ".claude-d", "projects"), { recursive: true });
  write(join(home, ".claude-d", "settings.json"), JSON.stringify({ enabledPlugins: { "tracon@tracon": false } }));
  write(join(home, ".claude-d", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "tracon@tracon": [{ installPath: installDir }] } }));

  const lines = await doctor({
    home,
    env: { PATH: process.env.PATH, TRACON_PORT: "1", TRACON_REMOTE_PORT: "2", TRACON_STATE: state },
    uid: 501,
    run: () => undefined,
    tailscale: () => undefined,
  });
  const line = (check) => lines.find((l) => l.slice(5).startsWith(`${check}:`)) ?? `(no ${check} line)`;
  // no paired device: phone access is optional, so none of its lines fail
  for (const check of ["pairing", "push", "tailscale", "tailscale serve"]) assert.match(line(check), /^warn .*optional \(phone access\)/, check);
  assert.match(line("plugin ~/.claude"), /^warn .*not installed: run tracon setup/);
  assert.match(line("plugin ~/.claude-a"), /^ok .*tracon@tracon installed/);
  assert.match(line("plugin ~/.claude-b"), /^FAIL .*tracon@tracon enabled\/recorded but missing installPath/);
  assert.match(line("plugin ~/.claude-c"), /^FAIL .*tracon@tracon enabled\/recorded but missing installPath/);
  assert.match(line("plugin ~/.claude-d"), /^warn .*tracon@tracon installed but disabled/);
});

test("doctor hub check: warn unconfigured, ok parsed, FAIL missing or corrupt", async () => {
  const runDoctor = async (home, state, hub) => {
    const lines = await doctor({
      home,
      env: { PATH: process.env.PATH, TRACON_PORT: "1", TRACON_REMOTE_PORT: "2", TRACON_STATE: state, ...(hub ? { TRACON_HUB: hub } : {}) },
      uid: 501,
      run: () => undefined,
      tailscale: () => undefined,
    });
    return lines.find((l) => l.slice(5).startsWith("hub:")) ?? "(no hub line)";
  };

  const home = join(tmp, "hub-home");
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });

  // 1. Unconfigured
  assert.match(await runDoctor(home, join(tmp, "hub-state-none")), /^warn hub: not configured \(run \/tracon:setup in Claude Code, or tracon hub init\)/);

  // 2. Configured via hub.json and valid (counts only open items, ignores [x])
  const state2 = join(tmp, "hub-state-ok");
  const hubOk = join(tmp, "hub-ok");
  write(join(state2, "hub.json"), JSON.stringify({ dir: hubOk }));
  write(join(hubOk, "OWNER_WORKS.md"), "# Owner\n\n## Setup\n\n- [ ] `a` **Do thing**\n- [x] `b` **Done thing**\n");
  write(join(hubOk, "AGENT_WORKS.md"), "# Agent\n\n## Ready\n\n- [ ] `c` **Agent thing**\n");
  write(join(hubOk, "projects.json"), JSON.stringify({ projects: [{ name: "p", path: "/tmp/p", cadence: "manual" }] }));
  assert.equal(await runDoctor(home, state2), `ok   hub: ${hubOk} (2 open item(s), 1 project(s))`);

  // 3. Missing hub folder -> FAIL
  assert.match(await runDoctor(home, join(tmp, "hub-state-missing"), join(tmp, "does-not-exist")), /^FAIL hub: .*does not exist/);

  // 4. Hub folder without OWNER_WORKS.md or AGENT_WORKS.md -> FAIL
  const hubEmpty = join(tmp, "hub-empty");
  mkdirSync(hubEmpty, { recursive: true });
  assert.match(await runDoctor(home, join(tmp, "hub-state-empty"), hubEmpty), /^FAIL hub: .*neither OWNER_WORKS\.md nor AGENT_WORKS\.md/);

  // 5. Corrupt projects.json -> FAIL
  const hubBadJson = join(tmp, "hub-bad-json");
  write(join(hubBadJson, "OWNER_WORKS.md"), "# Owner\n");
  write(join(hubBadJson, "projects.json"), "{oops");
  assert.match(await runDoctor(home, join(tmp, "hub-state-badjson"), hubBadJson), /^FAIL hub: .*not valid JSON/);

  // 6. projects.json without projects array -> FAIL
  const hubNoArray = join(tmp, "hub-no-array");
  write(join(hubNoArray, "AGENT_WORKS.md"), "# Agent\n");
  write(join(hubNoArray, "projects.json"), JSON.stringify({ projects: "nope" }));
  assert.match(await runDoctor(home, join(tmp, "hub-state-noarray"), hubNoArray), /^FAIL hub: .*missing a projects array/);

  // 7. Corrupt hub.json -> FAIL
  const stateBadHub = join(tmp, "hub-state-badhubjson");
  write(join(stateBadHub, "hub.json"), "{oops");
  assert.match(await runDoctor(home, stateBadHub), /^FAIL hub: .*hub\.json is not valid JSON/);
});

test("doctor hub sync check: warn when missing, ok when loaded (including not running), FAIL when unloaded or corrupt", async () => {
  const runCheck = async (home, run) => {
    const lines = await doctor({
      home,
      env: { PATH: process.env.PATH, TRACON_PORT: "1", TRACON_REMOTE_PORT: "2", TRACON_STATE: join(tmp, "sync-doc-state") },
      uid: 501,
      run,
      tailscale: () => undefined,
    });
    return lines.find((l) => l.slice(5).startsWith("hub sync:")) ?? "(no hub sync line)";
  };

  const home = join(tmp, "sync-doc-home");
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });

  // 1. Missing syncPlist -> warn
  assert.match(
    await runCheck(home, () => undefined),
    /^warn hub sync: no sync LaunchAgent .*tracon service install$/,
  );

  // 2. Valid syncPlist + launchctl print `state = not running` -> ok
  const file = syncPlistPath(home);
  write(file, syncPlist([process.execPath, CLI, "hub", "sync", "--due"], syncLogPath(home)));
  const plutilOr = (lctlOut) => (bin, ...args) => {
    if (bin === "plutil") return mac ? execFileSync("plutil", args, { encoding: "utf8" }) : JSON.stringify({ Label: SYNC_LABEL });
    if (bin === "launchctl" && args[1] === `gui/501/${SYNC_LABEL}`) return lctlOut;
    return undefined;
  };
  assert.match(
    await runCheck(home, plutilOr("\tstate = not running\n")),
    new RegExp(`^ok   hub sync: ${SYNC_LABEL} not running$`),
  );

  // 3. Valid syncPlist + unloaded launchctl -> FAIL
  assert.match(
    await runCheck(home, plutilOr(undefined)),
    new RegExp(`^FAIL hub sync: ${SYNC_LABEL} not loaded`),
  );

  // 4. Corrupt syncPlist -> FAIL
  write(file, "<not valid plist");
  assert.match(
    await runCheck(home, (bin) => (bin === "plutil" ? undefined : undefined)),
    /^FAIL hub sync: .*is not a readable plist$/,
  );
});
