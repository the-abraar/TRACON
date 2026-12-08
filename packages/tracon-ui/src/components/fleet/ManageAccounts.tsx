import { Copy, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Account } from "../../../../avalokita-engine/src/types.ts";
import { accountPaths, deleteCommands } from "../../lib/accounts.ts";
import { post } from "../../lib/remote.ts";

/** POSTs to the engine; resolves to its message or error line. */
async function manage(body: Record<string, string>): Promise<{ ok: boolean; text: string }> {
  try {
    const r = await post("/api/accounts", body);
    const j = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
    return { ok: r.ok, text: (r.ok ? j.message : j.error) ?? `The engine answered ${r.status}` };
  } catch {
    return { ok: false, text: "Could not reach the engine" };
  }
}

/** Creates ~/.claude-NAME or ~/.agy-NAME and its shell alias, the way it is done by hand. */
export function AddAccount() {
  const [kind, setKind] = useState("claude");
  const [name, setName] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await manage({ action: "add", kind, name: name.trim().toLowerCase() });
    setBusy(false);
    setResult(r);
    if (r.ok) setName("");
  };
  return (
    <details className="mt-3 font-mono text-[10px] text-slate-400">
      <summary className="flex cursor-pointer items-center gap-1 text-xs text-slate-200">
        <Plus className="h-3.5 w-3.5" aria-hidden /> Add account
      </summary>
      <form onSubmit={submit} className="mt-2 flex flex-col gap-2">
        <div className="flex gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Account type" className="rounded border border-slate-800 bg-slate-900 px-1 py-1 text-slate-300">
            <option value="claude">claude-</option>
            <option value="agy">agy-</option>
          </select>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Account name"
            placeholder="name, e.g. grr"
            pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{0,23}"
            required
            autoComplete="off"
            className="min-w-0 flex-1 rounded border border-slate-800 bg-slate-900 px-2 py-1 text-slate-200"
          />
        </div>
        <p>
          Creates {kind === "agy" ? "~/.agy-" : "~/.claude-"}
          {name.trim().toLowerCase() || "NAME"} and the alias {kind}-{name.trim().toLowerCase() || "NAME"} in ~/.zshrc (backed up first).
        </p>
        <button type="submit" disabled={busy} className="rounded border border-slate-700 py-1 text-slate-200 hover:border-emerald-500 disabled:opacity-50">
          {busy ? "ADDING..." : "ADD"}
        </button>
        {result && (
          <p role="status" className={`whitespace-pre-line ${result.ok ? "text-emerald-300" : "text-red-300"}`}>
            {result.text}
          </p>
        )}
      </form>
    </details>
  );
}

/** What removing an account does, in plain words, and the three ways to do it. */
export function RemoveDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const { kind, name, dir, alias } = accountPaths(account);
  const cmds = deleteCommands(dir);
  const [view, setView] = useState<"choose" | "commands" | "delete">("choose");
  const [typed, setTyped] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const run = async (mode: "alias" | "dir") => setResult(await manage({ action: "remove", kind, name, mode, ...(mode === "dir" ? { confirm: typed } : {}) }));
  const copy = (t: string) => void navigator.clipboard.writeText(t).catch(() => {});
  const Cmd = ({ text }: { text: string }) => (
    <div className="flex items-center gap-2 rounded bg-slate-950 px-2 py-1">
      <code className="min-w-0 flex-1 break-all text-slate-200">{text}</code>
      <button type="button" onClick={() => copy(text)} aria-label={`Copy ${text}`} className="text-slate-400 hover:text-slate-100">
        <Copy className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current.close()}
      aria-label={`Remove ${alias}`}
      className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-lg border border-slate-700 bg-slate-900 p-0 text-slate-200 backdrop:bg-slate-950/70"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3 py-2">
        <h3 className="truncate font-mono text-sm text-amber-300">Remove {alias}</h3>
        <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="flex flex-col gap-3 p-3 font-mono text-xs text-slate-300">
        {result ? (
          <>
            <p role="status" className={`whitespace-pre-line ${result.ok ? "text-emerald-300" : "text-red-300"}`}>{result.text}</p>
            <button type="button" onClick={() => ref.current?.close()} className="rounded border border-slate-700 py-1.5 hover:border-emerald-500">CLOSE</button>
          </>
        ) : (
          <>
            <p>
              <strong className="text-slate-100">Remove alias, keep folder</strong> takes the alias <code>{alias}</code> out of ~/.zshrc and hides the account here.
              It does <strong className="text-slate-100">not delete</strong> <code>{dir}</code>: the login, session history and memory stay on disk, and adding the account again brings it all back.
            </p>
            <p className="rounded border border-amber-700/60 bg-amber-950/30 p-2 text-amber-200">
              Before you delete the folder for good, back up anything you might need: memory, notes, files from session scratchpads. A deleted folder cannot be recovered.
            </p>
            <button type="button" onClick={() => void run("alias")} className="rounded border border-emerald-700 py-1.5 text-emerald-300 hover:bg-emerald-950">
              REMOVE ALIAS, KEEP FOLDER
            </button>
            <div className="flex gap-2">
              <button type="button" aria-pressed={view === "commands"} onClick={() => setView(view === "commands" ? "choose" : "commands")} className="flex-1 rounded border border-slate-700 py-1.5 hover:border-amber-400">
                SHOW COMMANDS TO DELETE IT
              </button>
              <button type="button" aria-pressed={view === "delete"} onClick={() => setView(view === "delete" ? "choose" : "delete")} className="flex-1 rounded border border-red-900 py-1.5 text-red-300 hover:bg-red-950/40">
                DELETE THE FOLDER TOO…
              </button>
            </div>
            {view === "commands" && (
              <div className="flex flex-col gap-1.5">
                <span className="text-slate-500">1. Back it up (the archive lands on your Desktop)</span>
                <Cmd text={cmds.backup} />
                <span className="text-slate-500">2. Delete it, only once the backup opens</span>
                <Cmd text={cmds.remove} />
                {kind === "agy" && <span className="text-slate-500">Links inside an agy home are removed, not followed: the real folders they point to stay.</span>}
              </div>
            )}
            {view === "delete" && (
              <div className="flex flex-col gap-2">
                <label className="text-red-200">
                  This deletes {dir} for good, and removes the alias. Type <code>{name}</code> to confirm.
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-label="Type the account name to confirm" className="mt-1 w-full rounded border border-red-900 bg-slate-950 px-2 py-1 text-slate-100" />
                </label>
                <button type="button" disabled={typed !== name} onClick={() => void run("dir")} className="rounded border border-red-700 py-1.5 text-red-200 enabled:hover:bg-red-950 disabled:opacity-40">
                  DELETE {dir}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
