#!/usr/bin/env bash
# One command for all checks. Usage: scripts/check.sh [--fast]  (--fast = lint + guards only)
set -euo pipefail
cd "$(dirname "$0")/.."
FAST=0; [ "${1:-}" = "--fast" ] && FAST=1

node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>23||(a===23&&b>=6)?0:1)' \
  || { echo "Node >= 23.6 required (the engine runs TypeScript via Node type stripping)" >&2; exit 1; }

NAMES=(); RESULTS=()
step() { # name cmd...
  local n=$1; shift
  echo "=== $n"
  if "$@"; then RESULTS+=(pass); else RESULTS+=(FAIL); fi
  NAMES+=("$n")
}

install() { [ -d node_modules ] || npm ci --no-audit --no-fund; }
stray() { ! find . \( -name node_modules -o -name .git -o -name dist -o -name .tmp.driveupload \) -prune -o \
  -type f \( -name '*-e' -o -name '*.orig' -o -name '*.rej' -o -name '*.bak' \) -print | grep .; }
read_only() { # the engine must never write, move, lock or delete anything in ~/.claude* or ~/.gemini; state.ts writes only ~/.config/tracon
  ! grep -n -E '\b(writeFile|appendFile|mkdir|rmSync|rm\(|unlink|rename|copyFile|ftruncate|truncateSync|chmod|chown|createWriteStream|utimes|symlink)' \
    -r --exclude=state.ts packages/avalokita-engine/src
}
one_writer() { # every TRACON-written file has a single writer module across packages/*/src and packages/*/bin
  node - <<'EOF'
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const OWNERS = [
  { owner: "packages/avalokita-engine/src/state.ts", files: ["devices.json", "vapid.json", "subscriptions.json", "accounts.json", "hub.json", "hub-answers.jsonl", "rule-answers.jsonl", "rules.json", "engine.sock"], pathNames: ["token", "secret"] },
  { owner: "packages/tracon-cli/src/hub.js", files: ["OWNER_WORKS.md", "AGENT_WORKS.md", "LOG.md", "projects.json", "inbox.jsonl", "hub-sync.lock"] },
  { owner: "packages/tracon-cli/src/hooks.js", files: ["settings.json"] },
  { owner: "packages/tracon-cli/src/accounts.js", files: [".zshrc"] },
  { owner: "packages/tracon-cli/src/messages.js", files: ["messages.jsonl"] },
  { owner: "packages/tracon-cli/src/service.js", files: [".plist", "com.blackbird.tracon.plist", "com.blackbird.tracon.sync.plist"], idents: ["LABEL", "SYNC_LABEL"] },
];

const WRITE_CALL = /\b(writeFileSync|writeFile|appendFileSync|appendFile|mkdirSync|mkdir|renameSync|rename|copyFileSync|copyFile|rmSync|rm|unlinkSync|unlink|ftruncate|truncateSync|chmodSync|chmod|chownSync|chown|createWriteStream|utimesSync|utimes|symlinkSync|symlink|openSync)\s*\(/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

const roots = readdirSync("packages").flatMap((p) => ["src", "bin"].map((s) => join("packages", p, s))).filter((d) => {
  try { return statSync(d).isDirectory(); } catch { return false; }
});

const bad = [];
for (const file of roots.flatMap((r) => walk(r))) {
  const src = readFileSync(file, "utf8");
  if (!WRITE_CALL.test(src)) continue;
  const lines = src.split("\n");
  for (const rule of OWNERS) {
    if (file === rule.owner) continue;
    const patterns = [
      ...rule.files.map((f) => ({ name: f, re: new RegExp(`["'\`][^"'\`]*${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'\`]`) })),
      ...(rule.pathNames ?? []).map((pn) => ({ name: pn, re: new RegExp(`(?:join|resolve)\\([^)]*["'\`]${pn}["'\`]|["'\`][^"'\`]*\\/${pn}["'\`]`) })),
      ...(rule.idents ?? []).map((id) => ({ name: id, re: new RegExp(`\\b${id}\\b`) })),
    ];
    for (const { name, re } of patterns) {
      lines.forEach((line, idx) => {
        if (!re.test(line)) return;
        // Exempt only direct read calls without assignment or write primitives on the line
        const isDirectRead = /\b(read|readFileSync)\s*\(/.test(line) && !/=/.test(line) && !WRITE_CALL.test(line);
        if (!isDirectRead) {
          bad.push(`${file}:${idx + 1} has write calls and references owned file ${name} (owner: ${rule.owner})`);
        }
      });
    }
  }
}

if (bad.length) {
  console.error(bad.join("\n"));
  process.exit(1);
}
EOF
}

step "install" install
step "typecheck-engine" npx tsc --noEmit -p packages/avalokita-engine
step "typecheck-ui" npx tsc --noEmit -p packages/tracon-ui
step "stray-files" stray
step "engine-read-only" read_only
step "one-writer" one_writer
if [ $FAST = 0 ]; then
  step "engine-tests" npm test
  step "ui-build" npm run build -w tracon-ui
fi

echo; printf '%-26s | %s\n' step result; printf -- '---------------------------+-------\n'
rc=0
for i in "${!NAMES[@]}"; do printf '%-26s | %s\n' "${NAMES[$i]}" "${RESULTS[$i]}"; [ "${RESULTS[$i]}" = FAIL ] && rc=1; done
exit $rc
