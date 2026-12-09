// The hub's writes: the lists, LOG.md, projects.json and inbox.jsonl. The format and every read are in the engine's
// hub.ts (the engine itself never writes). Used by `tracon hub ...`, the SessionEnd/SessionStart hooks and `tracon mcp`.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  addLogEntry, CADENCES, FILES, filterOpenAnswers, formatItem, ID, insertInLane, LANES, laneFile, parseHubAnswers, parseList, pendingEvents, projectFor, readHub, readProjects,
} from "../../avalokita-engine/src/hub.ts";

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
// shortcut: write-then-rename stops torn files, not lost updates from two writers at once; add a lock file if that bites
const save = (p, text) => (writeFileSync(`${p}.tmp`, text), renameSync(`${p}.tmp`, p));
const day = (now = new Date()) => now.toISOString().slice(0, 10);

const TEMPLATES = {
  "OWNER_WORKS.md": `# Owner works\n\nOnly what needs you: a decision, an account, money, a device or a person. Agents add items here and never tick them.\n\n${LANES.owner.map((l) => `## ${l}\n`).join("\n")}`,
  "AGENT_WORKS.md": `# Agent works\n\nWhat agents can do. "Needs go" waits for your word; "Together" is started by an agent and finished by you.\n\n${LANES.agent.map((l) => `## ${l}\n`).join("\n")}`,
  "LOG.md": "# Log\n\nDone items, newest first.\n",
  "projects.json": `${JSON.stringify({ projects: [] }, null, 2)}\n`,
};

/** Makes the hub folder and its files (existing files are left alone), and a git repo unless there is one. */
export function initHub(dir, git) {
  mkdirSync(dir, { recursive: true });
  const made = Object.entries(TEMPLATES).filter(([name]) => !existsSync(join(dir, name)));
  for (const [name, text] of made) writeFileSync(join(dir, name), text);
  if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "*.tmp\n");
  if (!existsSync(join(dir, ".git"))) git(dir, "init", "-q");
  return made.map(([name]) => name);
}

const LOG_ITEM = /^- (?:\[(?: |x|X)\] )?`([^`]+)` \*\*/;
const logIds = (dir) =>
  read(join(dir, "LOG.md"))
    .split("\n")
    .flatMap((l) => {
      const m = LOG_ITEM.exec(l.trimEnd());
      return m ? [m[1]] : [];
    });
const allIds = (dir) => new Set([...readHub(dir).items.map((i) => i.id), ...logIds(dir)]);

/** A short id from the title, unique in the hub. */
export function newId(title, taken) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").split("-").slice(0, 4).join("-").slice(0, 40) || "item";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Adds an item to a lane; returns it as written. */
export function addItem(dir, { lane, title, id, project, due, urgent = false, detail }) {
  const where = laneFile(String(lane ?? ""));
  if (!where) throw new Error(`unknown lane "${lane}"; lanes: ${[...LANES.owner, ...LANES.agent].join(", ")}`);
  if (!String(title ?? "").trim()) throw new Error("title is required");
  const taken = allIds(dir);
  if (id !== undefined && (!ID.test(id) || taken.has(id))) throw new Error(`id "${id}" is invalid or already used`);
  const item = { id: id ?? newId(title, taken), title, done: false, project, due, urgent: Boolean(urgent), detail };
  const file = join(dir, FILES[where.file]);
  save(file, insertInLane(read(file), where.lane, formatItem(item)));
  return { ...item, ...where };
}

/** Changes an item: moves lane, edits fields, or with done=true takes it off its list and logs it. */
export function updateItem(dir, id, patch, now = new Date()) {
  for (const f of ["owner", "agent"]) {
    const file = join(dir, FILES[f]);
    const md = read(file);
    const hit = parseList(md, f).find((i) => i.id === id);
    if (!hit) continue;
    const lines = md.split("\n");
    lines.splice(hit.line, 1);
    const rest = lines.join("\n");
    const fields = ["title", "done", "project", "due", "urgent", "detail"];
    const item = { ...hit, ...Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && fields.includes(k))) };
    if (patch.done) {
      save(file, rest);
      const log = join(dir, "LOG.md");
      const note = patch.note ? `: ${patch.note}` : item.detail ? `: ${item.detail}` : "";
      save(log, addLogEntry(read(log) || TEMPLATES["LOG.md"], day(now), formatItem({ ...item, detail: undefined }).replace(/^- \[x\] /, "- ") + note.replace(/\s+/g, " ")));
      return { ...item, logged: true };
    }
    const where = patch.lane ? laneFile(patch.lane) : { file: f, lane: hit.lane };
    if (!where) throw new Error(`unknown lane "${patch.lane}"`);
    if (where.file === f) save(file, insertInLane(rest, where.lane, formatItem(item)));
    else {
      const other = join(dir, FILES[where.file]);
      save(other, insertInLane(read(other) || TEMPLATES[FILES[where.file]], where.lane, formatItem(item)));
      save(file, rest);
    }
    return { ...item, ...where };
  }
  throw new Error(`no item "${id}"`);
}

const saveProjects = (dir, projects) => save(join(dir, "projects.json"), `${JSON.stringify({ projects }, null, 2)}\n`);

/** Registers a project folder (or changes its cadence); names stay unique. */
export function register(dir, path, { name, cadence = "manual" } = {}) {
  const abs = resolve(path);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`not a folder: ${abs}`);
  if (!CADENCES.includes(cadence)) throw new Error(`cadence must be one of ${CADENCES.join(", ")}`);
  const projects = readProjects(dir);
  const old = projects.find((p) => p.path === abs);
  if (old) Object.assign(old, { cadence }, name ? { name } : {});
  else {
    let n = name ?? basename(abs);
    for (let i = 2; projects.some((p) => p.name === n); i++) n = `${name ?? basename(abs)}-${i}`;
    projects.push({ name: n, path: abs, cadence });
  }
  saveProjects(dir, projects);
  return old ?? projects.at(-1);
}

/** Records the sync of a project: events up to now are no longer pending. */
export function markSynced(dir, name, head, now = new Date()) {
  const projects = readProjects(dir);
  const p = projects.find((x) => x.name === name);
  if (!p) throw new Error(`no project "${name}"`);
  Object.assign(p, { lastSync: now.toISOString() }, head ? { lastHead: head } : {});
  saveProjects(dir, projects);
  return p;
}

/** SessionEnd: one line in inbox.jsonl if the session ran in a registered project. No prompt text is kept. */
export function capture(dir, hook, git, now = new Date()) {
  const cwd = typeof hook.cwd === "string" ? resolve(hook.cwd) : undefined;
  const p = cwd && projectFor(readProjects(dir), cwd);
  if (!p) return undefined;
  const event = {
    time: now.toISOString(),
    project: p.name,
    session: typeof hook.session_id === "string" ? hook.session_id : undefined,
    cwd,
    branch: git(cwd, "rev-parse", "--abbrev-ref", "HEAD")?.trim(),
    head: git(cwd, "rev-parse", "HEAD")?.trim(),
  };
  appendFileSync(join(dir, "inbox.jsonl"), `${JSON.stringify(event)}\n`);
  return event;
}

/** SessionStart: one line of context when the session's project has unsynced sessions, else nothing. */
export function nudge(dir, cwd) {
  const p = projectFor(readProjects(dir), resolve(cwd));
  const n = p ? pendingEvents(dir, p).length : 0;
  return n ? `TRACON hub: ${n} session${n > 1 ? "s" : ""} in ${p.name} not synced into the hub at ${dir}. Run /tracon-sync when convenient.` : "";
}

/** What a sync needs: the project's captured sessions, the commits since its last sync (tags show in --decorate), and queued UI answers. */
export function inbox(dir, name, git, stateDir) {
  const p = readProjects(dir).find((x) => x.name === name);
  if (!p) throw new Error(`no project "${name}"`);
  const range = p.lastHead ? [`${p.lastHead}..HEAD`] : ["-20"];
  const answers = stateDir
    ? filterOpenAnswers(readHub(dir).items, parseHubAnswers(read(join(stateDir, "hub-answers.jsonl"))), name)
    : [];
  return {
    project: p,
    events: pendingEvents(dir, p),
    commits: (git(p.path, "log", "--oneline", "--decorate", ...range) ?? "").trim().split("\n").filter(Boolean),
    head: git(p.path, "rev-parse", "HEAD")?.trim(),
    answers,
  };
}
