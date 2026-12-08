import type { Account } from "../../../avalokita-engine/src/types.ts";

/** Where an account lives and how its alias is named; the default ~/.claude and ~/.gemini accounts are not removable. */
export function accountPaths(a: Pick<Account, "profile" | "kind">) {
  const kind = a.kind ?? "claude";
  const name = a.profile.toLowerCase();
  const dir = kind === "agy" ? (name ? `~/.agy-${name}` : "~/.gemini") : name ? `~/.claude-${name}` : "~/.claude";
  return { kind, name, dir, alias: `${kind}-${name}`, removable: name !== "" };
}

/** Shell lines to back a folder up and then delete it, for the user to run themselves. */
export function deleteCommands(dir: string) {
  const stem = dir.replace(/^~\/\./, "");
  return { backup: `tar czf ~/Desktop/${stem}-backup.tgz -C ~ ${dir.replace(/^~\//, "")}`, remove: `rm -rf ${dir}` };
}
