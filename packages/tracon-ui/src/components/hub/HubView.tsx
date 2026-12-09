import { useState, type FormEvent } from "react";
import type { Decision, HubAnswer, HubItem, HubProject, HubSnapshot } from "../../../../avalokita-engine/src/types.ts";
import { isLocal, post } from "../../lib/remote.ts";
import { DecisionCard, DecisionInbox } from "../decisions/DecisionInbox.tsx";
import { ago } from "../fleet/FlightCard.tsx";
import { AGENT_LANES, OWNER_LANES, buildHubLanes, isOverdue, isUrgentItem, localDate } from "./hubLanes.ts";

function ItemBadges({ item, today, showLane = false }: { item: HubItem; today: string; showLane?: boolean }) {
  const overdue = isOverdue(item, today);
  const urgent = isUrgentItem(item, today);
  return (
    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
      {showLane && item.lane !== "Urgent" && (
        <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-slate-300">
          {item.file === "owner" ? "OWNER" : "AGENT"} · {item.lane}
        </span>
      )}
      {item.project && (
        <span className="rounded border border-indigo-800/70 bg-indigo-950/60 px-1.5 py-0.5 text-indigo-200">{item.project}</span>
      )}
      {(item.urgent || item.lane === "Urgent") && (
        <span className="rounded bg-red-900/70 px-1.5 py-0.5 font-semibold text-red-200">URGENT</span>
      )}
      {item.due && (
        <span
          className={`rounded px-1.5 py-0.5 ${
            overdue
              ? "bg-red-900/70 font-semibold text-red-200"
              : urgent
                ? "bg-amber-900/60 font-semibold text-amber-200"
                : "bg-slate-800 text-slate-400"
          }`}
        >
          {overdue ? `OVERDUE · ${item.due}` : `DUE ${item.due}`}
        </span>
      )}
      <span className="text-slate-500">{item.id}</span>
    </div>
  );
}

function HubItemCard({
  item,
  today,
  showLane = false,
  queued,
}: {
  item: HubItem;
  today: string;
  showLane?: boolean;
  queued?: HubAnswer;
}) {
  const overdue = isOverdue(item, today);
  const urgent = isUrgentItem(item, today);
  const border = overdue || item.urgent || item.lane === "Urgent" ? "border-red-700/70" : urgent ? "border-amber-600/70" : "border-slate-800";
  return (
    <article className={`min-w-0 rounded-lg border bg-slate-900/70 p-3 ${border}`}>
      <ItemBadges item={item} today={today} showLane={showLane} />
      <h3 className="mt-1.5 break-words text-sm font-semibold text-slate-100">{item.title}</h3>
      {item.detail && <p className="mt-1 break-words text-xs text-slate-400">{item.detail}</p>}
      {queued && (
        <div className="mt-2 rounded border border-emerald-700/70 bg-emerald-950/40 px-2.5 py-1.5 font-mono text-xs text-emerald-200">
          <span className="font-semibold text-emerald-300">Answered (queued for sync):</span> {queued.answer}
        </div>
      )}
    </article>
  );
}

function QueuedDecisionCard({ item, queued, today }: { item: HubItem; queued?: HubAnswer; today: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [submitted, setSubmitted] = useState<HubAnswer>();
  const answer = queued ?? submitted;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || busy || answer) return;
    setBusy(true);
    setError(undefined);
    const device = isLocal() ? "local-deck" : "paired-device";
    const r = await post("/api/hub/answer", { id: item.id, answer: trimmed, device }).catch(() => undefined);
    setBusy(false);
    if (!r) {
      setError("Engine unreachable. Check connection and that tracon is running.");
      return;
    }
    if (r.status === 409) {
      setError("Already answered from another device.");
      return;
    }
    if (r.status === 404) {
      setError("This item is no longer open in the hub.");
      return;
    }
    if (!r.ok) {
      setError("The engine did not accept this answer.");
      return;
    }
    try {
      const data = (await r.json()) as { entry?: HubAnswer };
      if (data.entry) setSubmitted(data.entry);
    } catch {
      /* /ws snapshot will deliver the entry */
    }
    setText("");
  };

  return (
    <article className="min-w-0 rounded-lg border border-sky-700/70 bg-slate-900/80 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded border border-sky-700/70 bg-sky-950/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-200">
          QUEUED · FROM FILE
        </span>
        <ItemBadges item={item} today={today} />
      </div>
      <h3 className="mt-2 break-words text-sm font-semibold text-slate-100">{item.title}</h3>
      {item.detail && <p className="mt-1 break-words text-xs text-slate-400">{item.detail}</p>}
      {answer ? (
        <div className="mt-3 rounded border border-emerald-700/70 bg-emerald-950/40 px-3 py-2 font-mono text-xs text-emerald-200">
          <div>
            <span className="font-semibold text-emerald-300">Answered (queued for sync):</span> {answer.answer}
          </div>
          <div className="mt-1 text-[10px] text-emerald-300/80">
            via {answer.device} · {ago(answer.time)}
          </div>
        </div>
      ) : (
        <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={submit}>
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={busy}
            maxLength={4000}
            aria-label={`Answer for ${item.title}`}
            placeholder="Type your answer..."
            className="min-h-11 min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={busy || !text.trim()}
            className="min-h-11 shrink-0 rounded border border-sky-400 bg-sky-500 px-4 py-2 font-mono text-xs font-semibold text-black hover:bg-sky-400 disabled:opacity-40"
          >
            {busy ? "SAVING..." : "QUEUE ANSWER"}
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 font-mono text-xs text-red-300">
          {error}
        </p>
      )}
    </article>
  );
}

function ProjectsStrip({ projects, pending, dir }: { projects: HubProject[]; pending: Record<string, number>; dir: string }) {
  return (
    <section aria-label="Registered projects" className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-xs tracking-widest text-slate-400">PROJECTS · {projects.length}</h2>
        <span className="max-w-full truncate font-mono text-[10px] text-slate-500" title={dir}>
          {dir}
        </span>
      </div>
      {projects.length === 0 ? (
        <p className="mt-2 font-mono text-xs text-slate-500">No projects registered yet.</p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-2">
          {projects.map((p) => {
            const count = pending[p.name] ?? 0;
            return (
              <li
                key={p.name}
                className="flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 font-mono text-xs"
              >
                <span className="font-semibold text-slate-100">{p.name}</span>
                <span className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300">{p.cadence}</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] ${count > 0 ? "bg-amber-900/60 text-amber-200" : "bg-slate-800 text-slate-400"}`}>
                  {count} pending
                </span>
                {p.lastSync && (
                  <span className="text-[10px] text-slate-500" title={p.lastSync}>
                    synced {ago(p.lastSync)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function LaneBlock({
  title,
  items,
  today,
  emptyText = "No items.",
}: {
  title: string;
  items: HubItem[];
  today: string;
  emptyText?: string;
}) {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border border-slate-800/80 bg-slate-900/40 p-3">
      <h3 className="font-mono text-xs tracking-widest text-slate-400">
        {title.toUpperCase()} · {items.length}
      </h3>
      {items.length === 0 ? (
        <p className="mt-2 font-mono text-xs text-slate-600">{emptyText}</p>
      ) : (
        <div className="mt-2 grid gap-2">
          {items.map((item) => (
            <HubItemCard key={item.id} item={item} today={today} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Shared owner/agent hub view: projects, dynamic Urgent lane, merged Live + Queued Decisions, and workflow lanes. */
export function HubView({ hub, decisions, focus, today }: { hub?: HubSnapshot; decisions: Decision[]; focus?: string; today?: string }) {
  if (!hub?.dir) {
    return (
      <div className="grid gap-4">
        <DecisionInbox decisions={decisions} focus={focus} />
        <section aria-label="Hub unconfigured" className="mt-12 rounded-lg border border-slate-800 bg-slate-900/70 p-6 text-center font-mono">
          <p className="text-sm text-slate-300">
            No hub configured yet. Run <code className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">tracon hub init</code> to create one.
          </p>
        </section>
      </div>
    );
  }

  const day = today ?? localDate();
  const lanes = buildHubLanes(hub.items, day);
  const answerById = new Map(hub.answers.map((a) => [a.id, a]));
  const totalDecisions = decisions.length + lanes.decisions.length;

  return (
    <div className="grid min-w-0 gap-6">
      <ProjectsStrip projects={hub.projects} pending={hub.pending} dir={hub.dir} />

      <section aria-label="Urgent" className="grid min-w-0 gap-3">
        <h2 className="font-mono text-xs tracking-widest text-red-300">URGENT · {lanes.urgent.length}</h2>
        {lanes.urgent.length === 0 ? (
          <p className="rounded-lg border border-slate-800/80 bg-slate-900/40 p-3 font-mono text-xs text-slate-500">Nothing urgent right now.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {lanes.urgent.map((item) => (
              <HubItemCard key={item.id} item={item} today={day} showLane queued={answerById.get(item.id)} />
            ))}
          </div>
        )}
      </section>

      <section aria-label="Decisions" className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-mono text-xs tracking-widest text-amber-300">DECISIONS · {totalDecisions}</h2>
          <span className="font-mono text-[10px] text-slate-500">
            {decisions.length} live · {lanes.decisions.length} queued
          </span>
        </div>
        {totalDecisions === 0 ? (
          <p className="rounded-lg border border-slate-800/80 bg-slate-900/40 p-3 font-mono text-xs text-slate-500">No open decisions.</p>
        ) : (
          <div className="grid min-w-0 gap-3">
            {decisions.map((d) => (
              <DecisionCard key={d.id} d={d} focused={d.id === focus} sourceBadge="LIVE · HELD PROMPT" />
            ))}
            {lanes.decisions.map((item) => (
              <QueuedDecisionCard key={item.id} item={item} queued={answerById.get(item.id)} today={day} />
            ))}
          </div>
        )}
      </section>

      <section aria-label="Owner lanes" className="grid min-w-0 gap-3">
        <h2 className="font-mono text-xs tracking-widest text-cyan-300">OWNER WORKS</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {OWNER_LANES.map((lane) => (
            <LaneBlock key={lane} title={lane} items={lanes.owner[lane]} today={day} />
          ))}
        </div>
      </section>

      <section aria-label="Agent lanes" className="grid min-w-0 gap-3">
        <h2 className="font-mono text-xs tracking-widest text-emerald-300">AGENT WORKS</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {AGENT_LANES.map((lane) => (
            <LaneBlock key={lane} title={lane} items={lanes.agent[lane]} today={day} />
          ))}
        </div>
      </section>
    </div>
  );
}
