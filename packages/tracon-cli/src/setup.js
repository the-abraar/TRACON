// `tracon setup [--dry-run]`: installs the Claude Code plugin across all profiles, installs TRACON's held-prompt
// hooks, and (on macOS) installs/reloads the LaunchAgent.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeProfiles } from "../../avalokita-engine/src/scanners/claude.ts";
import { State } from "../../avalokita-engine/src/state.ts";
import { applyHooks, backupProfileSettings, hookCommand } from "./hooks.js";
import { installService, onPath } from "./service.js";

const DEFAULT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const DEFAULT_MARKETPLACE = "the-abraar/TRACON";

const say = (stream, line) => (typeof stream === "function" ? stream(line) : stream.write(`${line}\n`));

function failReported(stderr, msg) {
  say(stderr, msg);
  throw Object.assign(new Error(msg), { reported: true });
}

function uniqueBackupPath(backupDir, profileDir, stamp) {
  const base = join(backupDir, `${basename(profileDir)}-settings-${stamp}.json`);
  if (!existsSync(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = join(backupDir, `${basename(profileDir)}-${i}-settings-${stamp}.json`);
    if (!existsSync(candidate)) return candidate;
  }
}

/** Marketplace source: TRACON_MARKETPLACE, else local checkout if it holds .claude-plugin/marketplace.json, else GitHub. */
export function marketplaceSource(env = process.env, repoRoot = DEFAULT_REPO_ROOT) {
  if (env.TRACON_MARKETPLACE) return env.TRACON_MARKETPLACE;
  if (repoRoot && existsSync(join(repoRoot, ".claude-plugin", "marketplace.json"))) return repoRoot;
  return DEFAULT_MARKETPLACE;
}

/** Non-empty `--config key=value` pairs for `claude plugin install` (empty values cause Claude Code to reject all options). */
export function pluginConfigArgs(program, env = process.env, cwd = process.cwd()) {
  const args = [];
  if (program[0]) args.push("--config", `tracon_bin=${program[0]}`);
  if (program[1]) args.push("--config", `tracon_entry=${program[1]}`);
  if (env.TRACON_STATE) args.push("--config", `tracon_state=${resolve(cwd, env.TRACON_STATE)}`);
  return args;
}

function invokeClaude(claudeFn, args, childEnv, stderr) {
  let res;
  try {
    res = claudeFn(args, { env: childEnv });
  } catch (e) {
    const msg = e?.code === "ENOENT"
      ? "claude CLI not found on PATH. Install Claude Code, then re-run: tracon setup"
      : `claude ${args.join(" ")} failed: ${e?.stderr?.trim() || e?.message || e}`;
    failReported(stderr, msg);
  }
  if (!res || typeof res !== "object") return res;
  if (res.error) {
    const msg = res.error.code === "ENOENT"
      ? "claude CLI not found on PATH. Install Claude Code, then re-run: tracon setup"
      : `claude ${args.join(" ")} failed: ${res.error.message}`;
    failReported(stderr, msg);
  }
  if ("status" in res && res.status !== 0) {
    const detail = [res.stderr?.trim(), res.stdout?.trim()].filter(Boolean).join("\n");
    failReported(stderr, `claude ${args.join(" ")} failed (exit ${res.status})${detail ? `: ${detail}` : ""}`);
  }
  return res;
}

/**
 * Installs TRACON across all discovered Claude Code profiles: plugin marketplace + user plugin, held-prompt hooks,
 * and (on macOS) the LaunchAgent service.
 */
export async function setup({
  home = homedir(),
  env = process.env,
  dryRun = false,
  program,
  stateDir,
  rotateSecret,
  claude,
  launchctl,
  stdout = process.stdout,
  stderr = process.stderr,
  repoRoot = DEFAULT_REPO_ROOT,
  platform = process.platform,
  uid = process.getuid(),
  cwd = process.cwd(),
  stamp = new Date().toISOString().replace(/[:.]/g, "-"),
  sleep,
} = {}) {
  const resolvedProgram = program ?? [onPath("node", env.PATH, process.execPath), fileURLToPath(new URL("../bin/tracon.js", import.meta.url))];
  const resolvedStateDir = resolve(cwd, stateDir ?? (env.TRACON_STATE || join(home, ".config", "tracon")));
  const backupDir = join(resolvedStateDir, "backups");
  const rotate = rotateSecret ?? (() => new State(resolvedStateDir).rotateSecret());
  const runClaude = claude ?? ((args, opts) => spawnSync("claude", args, { env: opts.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));

  const profiles = claudeProfiles(home, env);
  const dirs = profiles.map((p) => p.dir);
  const source = marketplaceSource(env, repoRoot);
  const configArgs = pluginConfigArgs(resolvedProgram, env, cwd);
  const stateEnv = env.TRACON_STATE ? { TRACON_STATE: resolve(cwd, env.TRACON_STATE) } : {};

  say(stdout, `Marketplace source: ${source}`);
  if (!profiles.length) {
    say(stdout, `No Claude Code profiles with a projects/ directory found under ${home}; skipping plugin and hook installation.`);
  }

  for (const p of profiles) {
    const settingsFile = join(p.dir, "settings.json");
    const backupFile = uniqueBackupPath(backupDir, p.dir, stamp);
    const addArgs = ["plugin", "marketplace", "add", source];
    const installArgs = ["plugin", "install", "tracon@tracon", "--scope", "user", "-y", ...configArgs];
    say(stdout, `Profile ${p.dir}:`);
    if (dryRun) {
      if (existsSync(settingsFile)) say(stdout, `  would back up ${settingsFile} to ${backupFile}`);
      say(stdout, `  would run: CLAUDE_CONFIG_DIR=${p.dir} claude ${addArgs.join(" ")}`);
      say(stdout, `  would run: CLAUDE_CONFIG_DIR=${p.dir} claude ${installArgs.join(" ")}`);
    } else {
      if (backupProfileSettings(p.dir, backupFile)) {
        say(stdout, `  backed up settings.json to ${backupFile}`);
      }
      const childEnv = { ...env, CLAUDE_CONFIG_DIR: p.dir };
      invokeClaude(runClaude, addArgs, childEnv, stderr);
      invokeClaude(runClaude, installArgs, childEnv, stderr);
      say(stdout, `  installed plugin tracon@tracon`);
    }
  }

  if (dirs.length) {
    const cmd = hookCommand(resolvedProgram, stateEnv);
    if (dryRun) {
      say(stdout, `would rotate local secret in ${resolvedStateDir}`);
      for (const dir of dirs) say(stdout, `would install TRACON hooks in ${join(dir, "settings.json")}: ${cmd}`);
    } else {
      rotate();
      for (const line of applyHooks(dirs, cmd, backupDir, `${stamp}-hooks`)) say(stdout, line);
      say(stdout, `Backups of changed files: ${backupDir}. Local secret rotated.`);
    }
  }

  if (platform === "darwin") {
    try {
      await installService({
        home,
        uid,
        env,
        program: [...resolvedProgram, "start", "--no-open"],
        syncProgram: [...resolvedProgram, "hub", "sync", "--due"],
        dryRun,
        launchctl,
        log: (line) => say(stdout, line),
        sleep,
        cwd,
      });
    } catch (e) {
      failReported(stderr, e.message);
    }
  } else {
    say(stdout, "Skipping LaunchAgent installation: tracon service is macOS only.");
  }

  say(stdout, "Note: Session capture (SessionEnd) and nudges (SessionStart) are free (0 tokens). Automatic hub sync cadences (exit, daily, weekly) spend your tokens; manual is the default.");
  // the compiled binary embeds the deck (TRACON_UI_FILES); a checkout has to build it
  if (!globalThis.TRACON_UI_FILES && !existsSync(join(repoRoot, "packages", "tracon-ui", "dist", "index.html"))) {
    say(stdout, "Warning: the Flight Deck is not built, so the engine has no page to serve. Run in the checkout: npm run build -w tracon-ui");
  }
  say(stdout, profiles.length ? "Next step: Run /tracon:setup in Claude Code" : "Next step: start Claude Code once, then run tracon setup again");
  return { profiles: dirs, marketplace: source };
}
