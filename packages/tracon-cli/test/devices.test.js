import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { State } from "../../avalokita-engine/src/state.ts";

// `tracon pair` and `tracon devices` on a temp HOME and state dir, with tailscale stubbed on PATH.
const CLI = fileURLToPath(new URL("../bin/tracon.js", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "tracon-devices-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
writeFileSync(join(tmp, "tailscale"), `#!/bin/sh\n[ "$1" = status ] && echo '{"BackendState":"Running","Self":{"DNSName":"mac.tail0.ts.net."}}'\nexit 0\n`);
chmodSync(join(tmp, "tailscale"), 0o755);
const stateDir = join(tmp, "state");
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { PATH: `${tmp}:${process.env.PATH}`, HOME: tmp, TRACON_STATE: stateDir } });
const pair = (...args) => {
  const r = run("pair", ...args);
  assert.equal(r.status, 0, r.stderr);
  return /https:\/\/mac\.tail0\.ts\.net\/#pair=([0-9a-f]{64})\n/.exec(r.stdout)[1];
};

test("pair makes one token per device; devices lists and revokes them", () => {
  const st = new State(stateDir);
  assert.match(run("devices", "list").stdout, /No paired devices/);
  const phone = pair("--name", "my phone"), tablet = pair();
  assert.notEqual(phone, tablet);
  const { id } = st.deviceFor(phone);
  const list = run("devices", "list").stdout;
  assert.match(list, new RegExp(`^${id}  paired \\d{4}-\\d\\d-\\d\\d  my phone\\n.*unnamed device\\n$`));
  for (const s of [phone, tablet, st.deviceFor(phone).hash]) assert.ok(!list.includes(s), "no token or hash in the list");

  assert.match(run("devices", "revoke", id).stdout, new RegExp(`Revoked ${id} \\(my phone\\)`));
  assert.equal(st.deviceFor(phone), undefined);
  assert.equal(st.deviceFor(tablet)?.name, "unnamed device");
  assert.equal(run("devices", "revoke", id).status, 3, "already gone");

  const only = pair("--rotate", "--name", "new phone");
  assert.equal(st.deviceFor(tablet), undefined);
  assert.deepEqual(st.devices().map((d) => d.name), ["new phone"]);
  assert.ok(st.deviceFor(only));

  const before = readFileSync(join(stateDir, "devices.json"), "utf8");
  for (const bad of [["pair", "--name"], ["pair", "--name", " "], ["pair", "--name", "--rotate"], ["pair", "phone"], ["devices"], ["devices", "revoke"], ["devices", "list", "x"]])
    assert.equal(run(...bad).status, 2, bad.join(" "));
  assert.equal(readFileSync(join(stateDir, "devices.json"), "utf8"), before);
});

test("pair with Tailscale signed out prints no link and leaves the paired devices alone", () => {
  const phone = pair("--name", "phone");
  const before = readFileSync(join(stateDir, "devices.json"), "utf8");
  const signedOut = join(tmp, "signed-out");
  mkdirSync(signedOut);
  writeFileSync(join(signedOut, "tailscale"), `#!/bin/sh\necho '{"BackendState":"NeedsLogin","Self":{"DNSName":""}}'\n`);
  chmodSync(join(signedOut, "tailscale"), 0o755);
  for (const args of [["pair"], ["pair", "--rotate"]]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { PATH: `${signedOut}:${process.env.PATH}`, HOME: tmp, TRACON_STATE: stateDir } });
    assert.deepEqual([r.status, r.stdout], [4, ""]);
    assert.match(r.stderr, /Open Tailscale and sign in, then run tracon pair again/);
  }
  assert.equal(readFileSync(join(stateDir, "devices.json"), "utf8"), before);
  assert.ok(new State(stateDir).deviceFor(phone));
});

test("pair warns while the engine still has to migrate the old shared token", () => {
  writeFileSync(join(stateDir, "token"), "ab".repeat(32) + "\n");
  assert.match(run("pair").stdout, /restart it before you open this link/);
  assert.match(run("devices", "list").stdout, /^shared {4}paired/);
});
