import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { addAccount, layout, removeAccount } from "../src/accounts.js";

const tmp = mkdtempSync(join(tmpdir(), "tracon-accounts-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

function fakeHome() {
  const home = mkdtempSync(join(tmp, "home-"));
  mkdirSync(join(home, ".gemini"));
  mkdirSync(join(home, "Documents"));
  mkdirSync(join(home, ".agy-old"));
  writeFileSync(join(home, ".zshrc"), 'alias other="echo hi"');
  return { home, backupDir: join(home, "backups") };
}

test("layout refuses names that could escape the home or break the alias line", () => {
  for (const bad of ["", "../x", "a b", "A", "x;rm", "-x", "a".repeat(25), undefined]) assert.ok(layout("claude", bad, "/h").error, String(bad));
  assert.ok(layout("codex", "x", "/h").error);
  assert.equal(layout("agy", "ssh", "/h").line, 'alias agy-ssh="HOME=$HOME/.agy-ssh agy"');
});

test("addAccount (claude): folder with projects/, one alias, rc backed up, second add changes nothing", () => {
  const h = fakeHome();
  const r = addAccount({ ...h, kind: "claude", name: "grr" });
  assert.equal(r.ok, true);
  assert.ok(existsSync(join(h.home, ".claude-grr", "projects")));
  const rc = readFileSync(join(h.home, ".zshrc"), "utf8");
  assert.equal(rc, 'alias other="echo hi"\nalias claude-grr="CLAUDE_CONFIG_DIR=$HOME/.claude-grr claude"\n');
  assert.equal(readdirSync(h.backupDir).length, 1);
  assert.match(addAccount({ ...h, kind: "claude", name: "grr" }).message, /already in ~\/.zshrc/);
  assert.equal(readFileSync(join(h.home, ".zshrc"), "utf8"), rc);
});

test("addAccount (agy): own .gemini brain, every other home entry symlinked, no links to other agy homes", () => {
  const h = fakeHome();
  assert.equal(addAccount({ ...h, kind: "agy", name: "ssh" }).ok, true);
  const dir = join(h.home, ".agy-ssh");
  assert.ok(existsSync(join(dir, ".gemini", "antigravity-cli", "brain")));
  assert.ok(lstatSync(join(dir, "Documents")).isSymbolicLink());
  assert.ok(!existsSync(join(dir, ".agy-old")));
  assert.ok(lstatSync(join(dir, ".zshrc")).isSymbolicLink());
});

test("removeAccount alias: drops only that alias, keeps the folder and its files", () => {
  const h = fakeHome();
  addAccount({ ...h, kind: "claude", name: "grr" });
  writeFileSync(join(h.home, ".claude-grr", "keep.txt"), "x");
  const r = removeAccount({ ...h, kind: "claude", name: "grr", mode: "alias" });
  assert.equal(r.ok, true);
  assert.equal(readFileSync(join(h.home, ".zshrc"), "utf8"), 'alias other="echo hi"\n');
  assert.ok(existsSync(join(h.home, ".claude-grr", "keep.txt")));
  assert.match(r.message, /Kept .*claude-grr/);
});

test("removeAccount dir: deletes the folder; an agy home's links go, their targets stay", () => {
  const h = fakeHome();
  writeFileSync(join(h.home, "Documents", "precious.txt"), "x");
  addAccount({ ...h, kind: "agy", name: "ssh" });
  assert.equal(removeAccount({ ...h, kind: "agy", name: "ssh", mode: "dir" }).ok, true);
  assert.ok(!existsSync(join(h.home, ".agy-ssh")));
  assert.ok(existsSync(join(h.home, "Documents", "precious.txt")));
  assert.ok(!readFileSync(join(h.home, ".zshrc"), "utf8").includes("agy-ssh"));
});

test("removeAccount dir leaves a symlinked 'folder' alone and rejects an unknown mode", () => {
  const h = fakeHome();
  mkdirSync(join(h.home, "real"));
  symlinkSync(join(h.home, "real"), join(h.home, ".claude-ln"));
  assert.equal(removeAccount({ ...h, kind: "claude", name: "ln", mode: "dir" }).ok, false);
  assert.ok(existsSync(join(h.home, "real")));
  assert.equal(removeAccount({ ...h, kind: "claude", name: "ln", mode: "nuke" }).ok, false);
});
