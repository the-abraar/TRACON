import assert from "node:assert/strict";
import { test } from "node:test";
import { opener, openUrl } from "../src/open.js";

test("opener picks the command per platform", () => {
  assert.equal(opener("darwin"), "open");
  assert.equal(opener("linux"), "xdg-open");
  assert.equal(opener("win32"), null);
  assert.equal(opener("freebsd"), null);
});

test("openUrl does nothing on an unsupported platform", () => {
  assert.equal(openUrl("http://127.0.0.1:1/", "win32"), false);
});

test("a missing opener does not crash the process", async () => {
  const path = process.env.PATH;
  process.env.PATH = "/nonexistent"; // spawn reports ENOENT asynchronously via 'error'
  try {
    assert.equal(openUrl("http://127.0.0.1:1/", "linux"), true);
    await new Promise((r) => setTimeout(r, 100));
  } finally {
    process.env.PATH = path;
  }
});
