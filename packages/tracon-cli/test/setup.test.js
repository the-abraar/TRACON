import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { capture, initHub, register } from "../src/hub.js";
import { plistPath, syncPlistPath } from "../src/service.js";
import { DEFAULT_MARKETPLACE, marketplaceSource, pluginConfigArgs, setup } from "../src/setup.js";

const tmp = mkdtempSync(join(tmpdir(), "tracon-setup-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const mac = process.platform === "darwin";
const CLI = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
const REPO_ROOT = resolve(dirname(CLI), "../../..");
const TRACON_RUN = join(REPO_ROOT, "plugin", "scripts", "tracon-run");
const write = (f, s) => (mkdirSync(dirname(f), { recursive: true }), writeFileSync(f, s));
const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));
const captureStream = () => {
  let text = "";
  return { write: (c) => (text += String(c)), text: () => text };
};

test("tracon setup --dry-run writes nothing, prints marketplace/plugin/hooks/service steps, token warning, and /tracon:setup", () => {
  const root = join(tmp, "dry");
  const home = join(root, "home");
  const state = join(root, "state");
  const originalSettings = JSON.stringify({ model: "sonnet" }) + "\n";
  write(join(home, ".claude", "settings.json"), originalSettings);
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  mkdirSync(join(home, ".claude-work", "projects"), { recursive: true });

  // Strip claude and launchctl from PATH to prove --dry-run executes neither.
  const out = execFileSync(process.execPath, [CLI, "setup", "--dry-run"], {
    encoding: "utf8",
    env: { PATH: join(root, "no-bin"), HOME: home, TRACON_STATE: state },
  });

  assert.match(out, new RegExp(REPO_ROOT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(out, /claude plugin marketplace add /);
  assert.match(out, /claude plugin install tracon@tracon --scope user -y/);
  assert.match(out, new RegExp(`--config tracon_bin=${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(out, new RegExp(`--config tracon_entry=${CLI.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(out, new RegExp(`--config tracon_state=${state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.doesNotMatch(out, /--config \w+=(?:\s|$)/, "never passes an empty --config value");
  assert.match(out, /would rotate local secret/);
  assert.match(out, /would install TRACON hooks/);
  if (mac) {
    assert.match(out, new RegExp(`would write ${plistPath(home)}`));
    assert.match(out, new RegExp(`would write ${syncPlistPath(home)}`));
    assert.match(out, /would run: launchctl bootstrap/);
  } else {
    assert.match(out, /macOS only/);
  }
  assert.match(out, /exit, daily, weekly.*spend.*tokens/i);
  assert.match(out, /manual is the default/i);
  assert.match(out, /Run \/tracon:setup in Claude Code/);

  assert.equal(existsSync(state), false);
  assert.equal(existsSync(join(home, "Library")), false);
  assert.equal(readFileSync(join(home, ".claude", "settings.json"), "utf8"), originalSettings);
  assert.equal(existsSync(join(home, ".claude-work", "settings.json")), false);
});

test("tracon setup installs marketplace, plugin, hooks, and plist across HOME and CLAUDE_CONFIG_DIR profiles", () => {
  const root = join(tmp, "full");
  const home = join(root, "home");
  const state = join(root, "state");
  const customProfile = join(root, "custom-claude");
  const bin = join(root, "bin");
  const logFile = join(root, "invocations.jsonl");

  const origSettings = JSON.stringify({ env: { KEEP: "yes" } }, null, 2) + "\n";
  write(join(home, ".claude", "settings.json"), origSettings);
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  mkdirSync(join(customProfile, "projects"), { recursive: true });

  const stubHelper = join(root, "stub.mjs");
  write(
    stubHelper,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ tool: process.argv[2], dir: process.env.CLAUDE_CONFIG_DIR ?? null, args: process.argv.slice(3) }) + "\\n");\n`,
  );
  for (const name of ["claude", "launchctl"]) {
    const p = join(bin, name);
    write(p, `#!/bin/sh\nexec "${process.execPath}" "${stubHelper}" "${name}" "$@"\n`);
    chmodSync(p, 0o755);
  }

  const out = execFileSync(process.execPath, [CLI, "setup"], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, TRACON_STATE: state, CLAUDE_CONFIG_DIR: customProfile },
  });

  const backups = readdirSync(join(state, "backups"));
  const preBackup = backups.find((f) => /^\.claude-settings-\d{4}-.*\.json$/.test(f) && !f.endsWith("-hooks.json"));
  assert.ok(preBackup, `expected pre-plugin backup in ${backups.join(", ")}`);
  assert.equal(readFileSync(join(state, "backups", preBackup), "utf8"), origSettings);
  assert.equal(statSync(join(state, "backups")).mode & 0o777, 0o700);
  assert.ok(existsSync(join(state, "secret")));

  const calls = readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const claudeCalls = calls.filter((c) => c.tool === "claude");
  assert.equal(claudeCalls.length, 4);
  for (const dir of [join(home, ".claude"), customProfile]) {
    const profileCalls = claudeCalls.filter((c) => c.dir === dir);
    assert.deepEqual(profileCalls[0].args, ["plugin", "marketplace", "add", REPO_ROOT]);
    assert.equal(profileCalls[1].args[0], "plugin");
    assert.equal(profileCalls[1].args[1], "install");
    assert.equal(profileCalls[1].args[2], "tracon@tracon");
    assert.ok(profileCalls[1].args.includes("--scope") && profileCalls[1].args.includes("user") && profileCalls[1].args.includes("-y"));
    const cfgVals = [];
    for (let i = 0; i < profileCalls[1].args.length; i++) {
      if (profileCalls[1].args[i] === "--config") cfgVals.push(profileCalls[1].args[i + 1]);
    }
    assert.equal(cfgVals.length, 3);
    for (const kv of cfgVals) {
      const idx = kv.indexOf("=");
      assert.ok(idx > 0 && kv.slice(idx + 1).length > 0, `non-empty --config required, got: ${kv}`);
    }
    assert.ok(cfgVals.some((kv) => kv === `tracon_entry=${CLI}`));
    assert.ok(cfgVals.some((kv) => kv === `tracon_state=${state}`));

    const s = readJson(join(dir, "settings.json"));
    assert.ok(s.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command?.includes(`TRACON_STATE='${state}'`));
    assert.ok(s.hooks?.PermissionRequest?.[0]?.hooks?.[0]?.command?.includes("hook permission-request"));
  }
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).env, { KEEP: "yes" });

  if (mac) {
    assert.ok(existsSync(plistPath(home)));
    const plistText = readFileSync(plistPath(home), "utf8");
    assert.match(plistText, /<key>KeepAlive<\/key>/);
    assert.match(plistText, new RegExp(`<key>TRACON_STATE</key>\\s*<string>${state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</string>`));
    execFileSync("plutil", ["-lint", plistPath(home)]);

    assert.ok(existsSync(syncPlistPath(home)));
    const syncText = readFileSync(syncPlistPath(home), "utf8");
    assert.match(syncText, /<key>RunAtLoad<\/key>\s*<false\/>/);
    assert.match(syncText, /<key>StartInterval<\/key>\s*<integer>300<\/integer>/);
    assert.match(syncText, /<string>hub<\/string>\s*<string>sync<\/string>\s*<string>--due<\/string>/);
    assert.match(syncText, new RegExp(`<key>TRACON_STATE</key>\\s*<string>${state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</string>`));
    assert.match(syncText, /<key>PATH<\/key>/);
    execFileSync("plutil", ["-lint", syncPlistPath(home)]);

    const lctlCalls = calls.filter((c) => c.tool === "launchctl");
    assert.ok(lctlCalls.some((c) => c.args[0] === "bootout"));
    assert.ok(lctlCalls.some((c) => c.args[0] === "bootstrap"));
  }

  assert.match(out, /exit, daily, weekly.*spend.*tokens/i);
  assert.match(out, /Run \/tracon:setup in Claude Code/);
});

test("setup omits empty --config options, handles 0 profiles, and fails loudly when claude is missing or fails", async () => {
  assert.deepEqual(pluginConfigArgs(["/usr/local/bin/tracon"], {}), ["--config", "tracon_bin=/usr/local/bin/tracon"]);
  assert.equal(marketplaceSource({ TRACON_MARKETPLACE: "my/fork" }, REPO_ROOT), "my/fork");
  assert.equal(marketplaceSource({}, join(tmp, "no-marketplace")), DEFAULT_MARKETPLACE);

  // 0 profiles + non-macOS skips gracefully
  const emptyHome = join(tmp, "empty-home");
  mkdirSync(emptyHome, { recursive: true });
  const out0 = captureStream();
  const err0 = captureStream();
  await setup({
    home: emptyHome,
    env: {},
    program: ["/usr/local/bin/tracon"],
    stateDir: join(tmp, "empty-state"),
    rotateSecret: () => "x",
    platform: "linux",
    repoRoot: join(tmp, "no-ui-build"),
    stdout: out0,
    stderr: err0,
  });
  assert.match(out0.text(), /No Claude Code profiles/);
  assert.match(out0.text(), /macOS only/);
  assert.match(out0.text(), /Next step: start Claude Code once, then run tracon setup again/);
  assert.doesNotMatch(out0.text(), /\/tracon:setup/, "the plugin was not installed");
  assert.match(out0.text(), /Flight Deck is not built.*npm run build -w tracon-ui/);

  // Compiled binary single-arg program + missing TRACON_STATE omits tracon_entry and tracon_state
  const binHome = join(tmp, "bin-home");
  mkdirSync(join(binHome, ".claude", "projects"), { recursive: true });
  const claudeArgs = [];
  await setup({
    home: binHome,
    env: { TRACON_MARKETPLACE: "owner/repo" },
    program: ["/opt/homebrew/bin/tracon"],
    stateDir: join(tmp, "bin-state"),
    rotateSecret: () => "x",
    claude: (args) => {
      claudeArgs.push(args);
      return { status: 0, stdout: "", stderr: "" };
    },
    launchctl: () => "",
    platform: "linux",
    stdout: captureStream(),
    stderr: captureStream(),
  });
  assert.deepEqual(claudeArgs, [
    ["plugin", "marketplace", "add", "owner/repo"],
    ["plugin", "install", "tracon@tracon", "--scope", "user", "-y", "--config", "tracon_bin=/opt/homebrew/bin/tracon"],
  ]);

  // Missing claude binary on PATH fails loudly with exit code 1 via CLI
  const failHome = join(tmp, "fail-home");
  const failState = join(tmp, "fail-state");
  const emptyPath = join(tmp, "empty-path");
  mkdirSync(emptyPath, { recursive: true });
  mkdirSync(join(failHome, ".claude", "projects"), { recursive: true });
  const missingRes = spawnSync(process.execPath, [CLI, "setup"], {
    encoding: "utf8",
    env: { PATH: emptyPath, HOME: failHome, TRACON_STATE: failState },
  });
  assert.equal(missingRes.status, 1);
  assert.match(missingRes.stderr, /claude CLI not found/);
  assert.equal(existsSync(join(failState, "secret")), false, "hooks must not run if claude failed");
  assert.equal(existsSync(plistPath(failHome)), false, "plist must not be written if claude failed");

  // Failing claude plugin command fails loudly
  const errFail = captureStream();
  await assert.rejects(
    () =>
      setup({
        home: failHome,
        env: {},
        program: ["/opt/homebrew/bin/tracon"],
        stateDir: failState,
        rotateSecret: () => {
          throw new Error("should not rotate");
        },
        claude: () => ({ status: 1, stdout: "", stderr: "marketplace unreachable" }),
        platform: "linux",
        stdout: captureStream(),
        stderr: errFail,
      }),
    /marketplace unreachable/,
  );
  assert.match(errFail.text(), /marketplace unreachable/);

  // Profiles sharing the same basename (e.g. ~/.claude and CLAUDE_CONFIG_DIR=/x/.claude) keep distinct backups
  const dupHome = join(tmp, "dup-home");
  const dupCustom = join(tmp, "dup-custom", ".claude");
  const dupState = join(tmp, "dup-state");
  write(join(dupHome, ".claude", "settings.json"), '{"id":"home"}\n');
  mkdirSync(join(dupHome, ".claude", "projects"), { recursive: true });
  write(join(dupCustom, "settings.json"), '{"id":"custom"}\n');
  mkdirSync(join(dupCustom, "projects"), { recursive: true });
  await setup({
    home: dupHome,
    env: { CLAUDE_CONFIG_DIR: dupCustom },
    program: ["/opt/homebrew/bin/tracon"],
    stateDir: dupState,
    rotateSecret: () => "x",
    claude: () => ({ status: 0, stdout: "", stderr: "" }),
    platform: "linux",
    stamp: "2026-12-09T00-00-00-000Z",
    stdout: captureStream(),
    stderr: captureStream(),
  });
  const dupBackups = readdirSync(join(dupState, "backups")).filter((f) => f.endsWith("-2026-12-09T00-00-00-000Z.json")).sort();
  assert.equal(dupBackups.length, 2);
  const backedContents = dupBackups.map((f) => JSON.parse(readFileSync(join(dupState, "backups", f), "utf8")).id).sort();
  assert.deepEqual(backedContents, ["custom", "home"]);
});

test("plugin/scripts/tracon-run works with stripped PATH across explicit, local repo, fallback, and fail-open branches", () => {
  const root = join(tmp, "run-test");
  const fb = join(root, "fallback-bin");
  const dumpScript = join(root, "dump.mjs");
  write(dumpScript, `console.log(JSON.stringify({ path: process.env.PATH, state: process.env.TRACON_STATE, argv: process.argv.slice(2) }));\n`);
  mkdirSync(fb, { recursive: true });

  // 1a. Explicit TRACON_BIN + TRACON_ENTRY + TRACON_STATE exports fallback PATH dirs before exec
  const r1 = spawnSync(TRACON_RUN, ["hub", "nudge"], {
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      TRACON_RUN_FALLBACK_DIRS: fb,
      CLAUDE_PLUGIN_OPTION_TRACON_BIN: process.execPath,
      CLAUDE_PLUGIN_OPTION_TRACON_ENTRY: dumpScript,
      CLAUDE_PLUGIN_OPTION_TRACON_STATE: "/tmp/custom-tracon-state",
    },
  });
  assert.equal(r1.status, 0, r1.stderr);
  const parsed1 = JSON.parse(r1.stdout);
  assert.equal(parsed1.state, "/tmp/custom-tracon-state");
  assert.deepEqual(parsed1.argv, ["hub", "nudge"]);
  assert.ok(parsed1.path.split(":").includes(fb), "branch 1 exports fallback PATH dirs");

  // 1b. Explicit non-runtime TRACON_BIN ignores stale TRACON_ENTRY; existing TRACON_STATE wins over option
  const directBin = join(root, "direct-tracon");
  write(directBin, `#!/bin/sh\nprintf '%s|%s|%s\\n' "$TRACON_STATE" "$PATH" "$*"\n`);
  chmodSync(directBin, 0o755);
  const r1b = spawnSync(TRACON_RUN, ["mcp"], {
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      TRACON_STATE: "/tmp/already-set",
      TRACON_RUN_FALLBACK_DIRS: fb,
      CLAUDE_PLUGIN_OPTION_TRACON_BIN: directBin,
      CLAUDE_PLUGIN_OPTION_TRACON_ENTRY: dumpScript,
      CLAUDE_PLUGIN_OPTION_TRACON_STATE: "/tmp/ignored-option",
    },
  });
  assert.equal(r1b.status, 0, r1b.stderr);
  const [st1b, path1b, args1b] = r1b.stdout.trim().split("|");
  assert.equal(st1b, "/tmp/already-set");
  assert.ok(path1b.split(":").includes(fb));
  assert.equal(args1b, "mcp");

  // 1c. Broken shebang/binary in explicit TRACON_BIN still fails open on hub capture/nudge
  const brokenBin = join(root, "broken-tracon");
  write(brokenBin, `#!/nonexistent/interpreter\necho never\n`);
  chmodSync(brokenBin, 0o755);
  for (const sub of ["capture", "nudge"]) {
    const rBroken = spawnSync(TRACON_RUN, ["hub", sub], {
      input: "{}",
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        TRACON_RUN_FALLBACK_DIRS: "",
        CLAUDE_PLUGIN_OPTION_TRACON_BIN: brokenBin,
      },
    });
    assert.deepEqual([rBroken.status, rBroken.stdout], [0, ""], `broken binary on hub ${sub} must fail open`);
  }

  // 2. In-place local repo fallback finds node in fallback dir and exports fallback PATH dirs
  const stubNode = join(fb, "node");
  write(stubNode, `#!/bin/sh\nprintf '%s|%s\\n' "$PATH" "$*"\n`);
  chmodSync(stubNode, 0o755);
  const r2 = spawnSync(TRACON_RUN, ["hub", "capture"], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", TRACON_RUN_FALLBACK_DIRS: fb },
  });
  assert.equal(r2.status, 0, r2.stderr);
  const [path2, args2] = r2.stdout.trim().split("|");
  assert.ok(path2.split(":").includes(fb), "branch 2 exports fallback PATH dirs");
  assert.ok(args2.endsWith(" hub capture"));
  assert.equal(resolve(args2.slice(0, -" hub capture".length)), CLI);

  // 2b. Real node via local repo fallback executes `hub nudge` against a temp hub
  const hubDir = join(root, "hub");
  const projDir = join(root, "proj");
  const stateDir = join(root, "state");
  mkdirSync(projDir, { recursive: true });
  const git = (repo, ...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  initHub(hubDir, git);
  git(projDir, "init", "-q");
  git(projDir, "commit", "-q", "--allow-empty", "-m", "init");
  register(hubDir, projDir);
  capture(hubDir, { cwd: projDir, session_id: "s-run" }, git);
  write(join(stateDir, "hub.json"), JSON.stringify({ dir: hubDir }));
  const r2Real = spawnSync(TRACON_RUN, ["hub", "nudge"], {
    input: JSON.stringify({ cwd: projDir }),
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", TRACON_RUN_FALLBACK_DIRS: dirname(process.execPath), TRACON_STATE: stateDir },
  });
  assert.equal(r2Real.status, 0, r2Real.stderr);
  assert.match(r2Real.stdout, /1 session in proj not synced/);

  // 3 & 4. Isolated copy outside repo: fallback `tracon` runs, and missing binary fails open on hooks / exits 1 on mcp
  const isolated = join(root, "isolated-plugin", "scripts", "tracon-run");
  mkdirSync(dirname(isolated), { recursive: true });
  copyFileSync(TRACON_RUN, isolated);
  chmodSync(isolated, 0o755);

  const fbTraconDir = join(root, "fb-tracon");
  write(join(fbTraconDir, "tracon"), `#!/bin/sh\nprintf 'ran:%s:%s\\n' "$PATH" "$*"\n`);
  chmodSync(join(fbTraconDir, "tracon"), 0o755);
  const r3 = spawnSync(isolated, ["hub", "nudge"], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", TRACON_RUN_FALLBACK_DIRS: fbTraconDir },
  });
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(r3.stdout, new RegExp(`^ran:.*${fbTraconDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*:hub nudge`));

  for (const sub of ["capture", "nudge"]) {
    const failOpen = spawnSync(isolated, ["hub", sub], {
      input: "{}",
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", TRACON_RUN_FALLBACK_DIRS: "" },
    });
    assert.deepEqual([failOpen.status, failOpen.stdout], [0, ""], `hub ${sub} must fail open`);
  }
  const failMcp = spawnSync(isolated, ["mcp"], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", TRACON_RUN_FALLBACK_DIRS: "" },
  });
  assert.equal(failMcp.status, 1);
  assert.match(failMcp.stderr, /tracon binary not found.*brew install the-abraar\/tap\/tracon/);
});

test("tracon setup from a checkout without node_modules says to run npm ci and exits 1", () => {
  const checkout = join(tmp, "no-deps");
  for (const p of ["avalokita-engine", "tracon-cli"])
    cpSync(join(REPO_ROOT, "packages", p), join(checkout, "packages", p), { recursive: true, filter: (f) => !f.includes("node_modules") });
  const r = spawnSync(process.execPath, [join(checkout, "packages", "tracon-cli", "bin", "tracon.js"), "setup", "--dry-run"], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: join(tmp, "no-deps-home"), TRACON_STATE: join(tmp, "no-deps-state") },
  });
  assert.deepEqual([r.status, r.stderr], [1, "tracon setup: dependencies missing: run npm ci in the checkout\n"]);
});

test("plugin manifest, marketplace, hooks.json, .mcp.json, and README structure checks", () => {
  const marketplace = readJson(join(REPO_ROOT, ".claude-plugin", "marketplace.json"));
  assert.equal(marketplace.name, "tracon");
  assert.ok(marketplace.plugins.some((p) => p.name === "tracon" && p.source === "./plugin"));

  const pluginJson = readJson(join(REPO_ROOT, "plugin", ".claude-plugin", "plugin.json"));
  assert.equal(pluginJson.name, "tracon");
  assert.deepEqual(Object.keys(pluginJson.userConfig).sort(), ["tracon_bin", "tracon_entry", "tracon_state"]);

  const hooksJson = readJson(join(REPO_ROOT, "plugin", "hooks", "hooks.json"));
  assert.equal(hooksJson.hooks.SessionStart[0].hooks[0].command, '"${CLAUDE_PLUGIN_ROOT}/scripts/tracon-run" hub nudge');
  assert.equal(hooksJson.hooks.SessionEnd[0].hooks[0].command, '"${CLAUDE_PLUGIN_ROOT}/scripts/tracon-run" hub capture');

  const mcpJson = readJson(join(REPO_ROOT, "plugin", ".mcp.json"));
  assert.equal(mcpJson.mcpServers.tracon.command, "${CLAUDE_PLUGIN_ROOT}/scripts/tracon-run");
  assert.deepEqual(mcpJson.mcpServers.tracon.args, ["mcp"]);
  assert.deepEqual(mcpJson.mcpServers.tracon.env, {
    CLAUDE_PLUGIN_OPTION_TRACON_BIN: "${user_config.tracon_bin}",
    CLAUDE_PLUGIN_OPTION_TRACON_ENTRY: "${user_config.tracon_entry}",
    CLAUDE_PLUGIN_OPTION_TRACON_STATE: "${user_config.tracon_state}",
  });

  const readme = readFileSync(join(REPO_ROOT, "plugin", "README.md"), "utf8");
  assert.match(readme, /\/plugin install tracon --marketplace the-abraar\/TRACON/);
  assert.equal(existsSync(join(REPO_ROOT, "plugin", "bin")), false, "plugin/bin must not exist");
  assert.ok((statSync(TRACON_RUN).mode & 0o111) !== 0, "plugin/scripts/tracon-run must be executable");
});
