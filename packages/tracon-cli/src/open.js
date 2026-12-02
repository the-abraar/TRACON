// Opens a URL in the default browser. The caller has already printed the URL, so a missing opener is not an error.
import { spawn } from "node:child_process";

/** The opener command for a platform, or null where we don't open one. */
export const opener = (platform = process.platform) =>
  ({ darwin: "open", linux: "xdg-open" })[platform] ?? null;

/** Returns whether an opener was started. Never throws: ENOENT etc. are swallowed. */
export function openUrl(url, platform = process.platform) {
  const cmd = opener(platform);
  if (!cmd) return false;
  try {
    const child = spawn(cmd, [url], { stdio: "ignore", detached: true });
    child.on("error", () => {}); // e.g. no xdg-open on a headless box
    child.unref();
    return true;
  } catch {
    return false;
  }
}
