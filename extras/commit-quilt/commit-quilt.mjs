#!/usr/bin/env node
// Commit quilt: turns your git history into a kantha-style poster, one stitch per commit.
// Writes quilt-story.svg (1080x1920, Instagram story) and quilt-post.svg (1080x1350, LinkedIn),
// plus PNGs when rsvg-convert is installed. Reads only `git log` hashes, dates and author emails.
//
// node commit-quilt.mjs [folders...] [--months 6] [--author you@x.com | --all-authors] [--hide-names] [--out .]
import { execFileSync } from "node:child_process";
import { readdirSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve, relative, sep } from "node:path";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const optVals = new Set(["--months", "--author", "--out"].map((n) => opt(n)).filter(Boolean));
const roots = args.filter((a) => !a.startsWith("--") && !optVals.has(a)).map((r) => resolve(r));
if (!roots.length) roots.push(process.cwd());
const MONTHS = Number(opt("--months", 6));
const OUT = resolve(opt("--out", "."));
const git = (dir, ...a) => { try { return execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", maxBuffer: 1 << 28 }); } catch { return ""; } };
const AUTHOR = flag("--all-authors") ? null : (opt("--author") || git(process.cwd(), "config", "--global", "user.email").trim() || null);

const END = new Date(); END.setHours(0, 0, 0, 0);
const START = new Date(END.getFullYear(), END.getMonth() - MONTHS + 1, 1);
const PRUNE = new Set(["node_modules", ".git", "build", "dist", ".next", ".dart_tool", "Pods", ".venv", "venv", "worktrees", ".tmp.driveupload", "vendor"]);

function findRepos(dir, depth = 0, out = []) {
  if (existsSync(join(dir, ".git"))) out.push(dir);
  if (depth >= 4) return out;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) if (e.isDirectory() && !PRUNE.has(e.name) && !e.name.startsWith(".")) findRepos(join(dir, e.name), depth + 1, out);
  return out;
}

// One thread per top-level folder under each root; commits deduplicated by hash across forks and clones.
const seen = new Set(), threads = new Map(), repos = new Set();
for (const root of roots) for (const repo of findRepos(root)) {
  const label = relative(root, repo).split(sep)[0] || repo.split(sep).pop();
  for (const line of git(repo, "log", "--all", `--since=${START.toISOString().slice(0, 10)}`, "--format=%H %as %ae").split("\n")) {
    const [h, day, email] = line.split(" ");
    if (!h || seen.has(h) || (AUTHOR && email?.toLowerCase() !== AUTHOR.toLowerCase())) continue;
    const d = new Date(day + "T00:00:00");
    if (d < START || d > END) continue;
    seen.add(h); repos.add(repo);
    (threads.get(label) || threads.set(label, []).get(label)).push(d);
  }
}
let cats = [...threads].sort((a, b) => b[1].length - a[1].length);
if (cats.length > 5) cats = [...cats.slice(0, 4), ["other", cats.slice(4).flatMap(([, d]) => d)]];
if (flag("--hide-names")) cats = cats.map(([, d], i) => [`thread ${i + 1}`, d]);
cats.forEach(([, d]) => d.sort((a, b) => a - b));
const all = cats.flatMap(([, d]) => d);
if (!all.length) { console.error(`No commits since ${START.toDateString()}${AUTHOR ? ` by ${AUTHOR} (try --all-authors)` : ""}.`); process.exit(1); }

// Stats
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; // local date, not UTC
const perDay = new Map(); all.forEach((d) => perDay.set(key(d), (perDay.get(key(d)) || 0) + 1));
const days = [...perDay.keys()].sort();
let streak = 0, best = 0, prev = null;
for (const k of days) { const t = new Date(k).getTime(); streak = prev !== null && t - prev === 864e5 ? streak + 1 : 1; best = Math.max(best, streak); prev = t; }
const busiest = days.reduce((a, b) => (perDay.get(b) > perDay.get(a) ? b : a));
const perMonth = new Map(); all.forEach((d) => perMonth.set(d.getMonth() + 12 * d.getFullYear(), (perMonth.get(d.getMonth() + 12 * d.getFullYear()) || 0) + 1));
const monthName = (m, style = "long") => new Date(Math.floor(m / 12), m % 12, 1).toLocaleString("en", { month: style });
const months = [...perMonth.keys()].sort((a, b) => a - b);
const peak = months.reduce((a, b) => (perMonth.get(b) > perMonth.get(a) ? b : a));
const fmt = (n) => n.toLocaleString("en");

const COLORS = ["#b5352b", "#2c4a7e", "#3d7a4c", "#c48a22", "#6e3b6e"];
const SERIF = `font-family="'Iowan Old Style','Palatino','Georgia',serif"`;
const INK = "#2a241c", MUTED = "#7a6c56";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const rand = (seed) => { let x = [...seed].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7); return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32); };
const short = (d) => d.toLocaleString("en", { day: "2-digit", month: "short" });

function render(W, H) {
  const story = H > 1500, L = 80, R = W - 80;
  const [TOP, BOT] = story ? [580, 1440] : [520, 1010];
  const lane = (BOT - TOP) / cats.length, span = (END - START) / 864e5 || 1;
  const xof = (d) => L + (d - START) / 864e5 / span * (R - L);
  const ty = story ? 190 : 140;
  const o = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="#f2ead8"/>`,
    `<rect x="28" y="28" width="${W - 56}" height="${H - 56}" fill="none" stroke="#8a7a62" stroke-width="2" stroke-dasharray="11 8" stroke-linecap="round"/>`,
    `<text x="${L}" y="${ty}" ${SERIF} font-size="34" fill="${MUTED}" letter-spacing="4">${esc(monthName(months[0], "short").toUpperCase())} – ${esc(END.toLocaleString("en", { month: "short", year: "numeric" }).toUpperCase())}</text>`,
    `<text x="${L}" y="${ty + 110}" ${SERIF} font-size="118" fill="${INK}">${fmt(all.length)}</text>`,
    `<text x="${L}" y="${ty + 170}" ${SERIF} font-size="44" fill="${INK}" font-style="italic">commits in ${MONTHS} months, stitched.</text>`,
    `<text x="${L}" y="${ty + 232}" ${SERIF} font-size="30" fill="${MUTED}">From ${fmt(perMonth.get(months[0]))} in ${monthName(months[0])} to ${fmt(perMonth.get(peak))} in ${monthName(peak)}.</text>`];
  for (let m = new Date(START); m <= END; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
    const x = xof(m).toFixed(1);
    o.push(`<line x1="${x}" y1="${TOP - 30}" x2="${x}" y2="${BOT}" stroke="#d8ccb4" stroke-width="1.5"/>`,
      `<text x="${+x + 6}" y="${TOP - 38}" ${SERIF} font-size="24" fill="${MUTED}">${m.toLocaleString("en", { month: "short" })}</text>`);
  }
  let drawn = 0;
  cats.forEach(([name, ds], i) => {
    const rnd = rand(name), yb = TOP + lane * (i + 0.5), col = COLORS[i];
    const amp = lane * 0.08, freq = 0.008 + rnd() * 0.006, ph = rnd() * 6.28;
    const yof = (x) => yb + amp * Math.sin(x * freq + ph);
    const counts = new Map(); ds.forEach((d) => counts.set(+d, (counts.get(+d) || 0) + 1));
    const step = Math.min(2.6, lane * 0.86 / Math.max(...counts.values()));
    const pts = []; for (let x = L; x <= R; x += 6) pts.push(`${x},${yof(x).toFixed(1)}`);
    o.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${col}" stroke-opacity="0.25" stroke-width="1.2"/>`,
      `<text x="${L}" y="${(yb - lane * 0.36).toFixed(1)}" ${SERIF} font-size="22" fill="${col}" letter-spacing="3">${esc(name.toUpperCase())} · ${fmt(ds.length)}</text>`);
    const stack = new Map();
    for (const d of ds) {
      const k = stack.get(+d) || 0; stack.set(+d, k + 1);
      const x = xof(d) + (rnd() * 2 - 1), y = yof(x) + (k % 2 * 2 - 1) * Math.floor((k + 1) / 2) * step;
      const sl = amp * freq * Math.cos(x * freq + ph), dx = 2.4;
      o.push(`<line x1="${(x - dx).toFixed(1)}" y1="${(y - sl * dx).toFixed(1)}" x2="${(x + dx).toFixed(1)}" y2="${(y + sl * dx).toFixed(1)}" stroke="${col}" stroke-width="1.7" stroke-linecap="round" stroke-opacity="0.85"/>`);
      drawn++;
    }
  });
  const tiles = [[days.length, "days with commits"], [best, "day longest streak"],
    [perDay.get(busiest), `commits on ${short(new Date(busiest + "T00:00:00"))}`], [repos.size, "repos touched"]];
  const cols = story ? 2 : 4, tw = (R - L) / cols, sy = BOT + (story ? 120 : 95);
  tiles.forEach(([big, small], j) => {
    const x = (L + (j % cols) * tw).toFixed(0), y = sy + Math.floor(j / cols) * 170;
    o.push(`<text x="${x}" y="${y}" ${SERIF} font-size="${story ? 72 : 58}" fill="${INK}">${fmt(big)}</text>`,
      `<text x="${x}" y="${y + 40}" ${SERIF} font-size="${story ? 26 : 22}" fill="${MUTED}">${esc(small)}</text>`);
  });
  o.push(`<text x="${L}" y="${H - 62}" ${SERIF} font-size="22" fill="${MUTED}" font-style="italic">every stitch is one commit · made with TRACON · github.com/the-abraar/TRACON</text>`, "</svg>");
  console.assert(drawn === all.length, "every commit is one stitch");
  if (drawn !== all.length) process.exit(2);
  return o.join("\n");
}

mkdirSync(OUT, { recursive: true });
let png = true;
try { execFileSync("rsvg-convert", ["--version"], { stdio: "ignore" }); } catch { png = false; }
for (const [name, W, H] of [["quilt-story", 1080, 1920], ["quilt-post", 1080, 1350]]) {
  const file = join(OUT, `${name}.svg`);
  writeFileSync(file, render(W, H));
  if (png) execFileSync("rsvg-convert", ["-o", file.replace(/svg$/, "png"), file]);
  console.log("wrote", png ? file.replace(/svg$/, "png") : file);
}
if (!png) console.log("For PNGs: brew install librsvg, then run again (or open the SVGs in a browser and screenshot).");
console.log(`${fmt(all.length)} commits, ${repos.size} repos, ${days.length} active days, best streak ${best}${AUTHOR ? `, author ${AUTHOR}` : ""}`);
