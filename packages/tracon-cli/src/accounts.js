// Adds and removes an account the way it is done by hand: a config folder plus a shell alias in ~/.zshrc.
//   claude: ~/.claude-NAME  and  alias claude-NAME="CLAUDE_CONFIG_DIR=$HOME/.claude-NAME claude"
//   agy:    ~/.agy-NAME     and  alias agy-NAME="HOME=$HOME/.agy-NAME agy"  (agy has no config-dir variable, so the
//           account gets its own HOME: its own .gemini, every other home entry symlinked from the real home)
// This is the only code besides hooks.js that writes outside ~/.config/tracon; the engine reaches it through
// EngineOptions.accounts and never writes there itself. ~/.zshrc is backed up before every change.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Lowercase letters, digits and dashes: safe in a path, an alias name and a regex. */
export const NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;

/** Where an account lives, or an error line for a kind or name that is not allowed. */
export function layout(kind, name, home) {
  if (kind !== "claude" && kind !== "agy") return { error: "kind must be claude or agy" };
  if (typeof name !== "string" || !NAME.test(name)) return { error: "name: 1 to 24 characters, lowercase letters, digits and dashes, starting with a letter or digit" };
  return kind === "claude"
    ? { dir: join(home, `.claude-${name}`), alias: `claude-${name}`, line: `alias claude-${name}="CLAUDE_CONFIG_DIR=$HOME/.claude-${name} claude"` }
    : { dir: join(home, `.agy-${name}`), alias: `agy-${name}`, line: `alias agy-${name}="HOME=$HOME/.agy-${name} agy"` };
}

const stampNow = () => new Date().toISOString().replace(/[:.]/g, "-");
const hasAlias = (text, alias) => new RegExp(`^\\s*alias ${alias}=`, "m").test(text);

function backupRc(rc, backupDir, stamp) {
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  copyFileSync(rc, join(backupDir, `zshrc-${stamp}`));
}

/** Creates the folder (kept as is when it already exists) and appends the alias unless one by that name is there. */
export function addAccount({ home, kind, name, backupDir, stamp = stampNow() }) {
  const l = layout(kind, name, home);
  if (l.error) return { ok: false, error: l.error };
  const steps = [];
  const existed = existsSync(l.dir);
  if (kind === "claude") {
    mkdirSync(join(l.dir, "projects"), { recursive: true });
  } else {
    mkdirSync(join(l.dir, ".gemini", "antigravity-cli", "brain"), { recursive: true });
    if (!existed)
      for (const entry of readdirSync(home)) {
        if (entry === ".gemini" || entry.startsWith(".agy-")) continue; // its own .gemini; no links between agy homes
        try {
          symlinkSync(join(home, entry), join(l.dir, entry));
        } catch {
          /* an entry that vanished or cannot be linked: the account works without it */
        }
      }
  }
  steps.push(existed ? `Kept the existing folder ${l.dir}` : `Created ${l.dir}`);

  const rc = join(home, ".zshrc");
  const text = existsSync(rc) ? readFileSync(rc, "utf8") : "";
  if (hasAlias(text, l.alias)) {
    steps.push(`The alias ${l.alias} was already in ~/.zshrc`);
  } else {
    if (text) backupRc(rc, backupDir, stamp);
    writeFileSync(rc, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${l.line}\n`);
    steps.push(`Added the alias ${l.alias} to ~/.zshrc (backup in ${backupDir})`);
  }
  steps.push(`Open a new terminal, then run ${l.alias} once to log in.`);
  return { ok: true, message: steps.join("\n") };
}

/**
 * mode "alias": removes the alias line(s) and leaves the folder, with its login, history and memory, untouched.
 * mode "dir": also deletes the folder. A symlink inside an agy home is removed, never followed.
 */
export function removeAccount({ home, kind, name, mode, backupDir, stamp = stampNow() }) {
  const l = layout(kind, name, home);
  if (l.error) return { ok: false, error: l.error };
  if (mode !== "alias" && mode !== "dir") return { ok: false, error: "mode must be alias or dir" };
  const steps = [];
  const rc = join(home, ".zshrc");
  const text = existsSync(rc) ? readFileSync(rc, "utf8") : "";
  if (hasAlias(text, l.alias)) {
    backupRc(rc, backupDir, stamp);
    const keep = text.split("\n").filter((line) => !new RegExp(`^\\s*alias ${l.alias}=`).test(line));
    writeFileSync(rc, keep.join("\n"));
    steps.push(`Removed the alias ${l.alias} from ~/.zshrc (backup in ${backupDir})`);
  } else {
    steps.push(`No alias ${l.alias} in ~/.zshrc`);
  }
  if (mode === "alias") {
    steps.push(`Kept ${l.dir}: its login, session history and memory are still on disk.`);
  } else if (!existsSync(l.dir)) {
    steps.push(`${l.dir} was already gone`);
  } else if (!lstatSync(l.dir).isDirectory()) {
    return { ok: false, error: `${l.dir} is not a plain folder, left alone` };
  } else {
    rmSync(l.dir, { recursive: true, force: true });
    steps.push(`Deleted ${l.dir}`);
  }
  return { ok: true, message: steps.join("\n") };
}
