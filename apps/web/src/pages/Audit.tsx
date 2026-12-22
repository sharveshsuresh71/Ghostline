import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiGet, AuditListSchema, type AuditEntry } from "../lib/api";
import { filterAudit } from "../lib/actions";
import { Empty, ErrorState, Loading } from "../components/States";

export function Audit() {
  const [items, setItems] = useState<AuditEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [text, setText] = useState("");
  const [actionType, setActionType] = useState("");
  const [outcome, setOutcome] = useState("");
  const [actor, setActor] = useState("");
  const [order, setOrder] = useState<"newest" | "oldest">("newest");

  useEffect(() => {
    setLoading(true);
    setError(null);
    apiGet("/api/audit?limit=500", AuditListSchema)
      .then((r) => {
        setItems(r.items);
        setTotal(r.total);
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, [reload]);

  const types = useMemo(() => [...new Set((items ?? []).map((e) => e.actionType))].sort(), [items]);
  const actors = useMemo(() => [...new Set((items ?? []).map((e) => e.actorId))].sort(), [items]);
  const rows = useMemo(
    () => filterAudit(items ?? [], { text, actionType, outcome, actor, order }),
    [items, text, actionType, outcome, actor, order],
  );

  if (loading && !items) return <Loading label="Loading audit history" />;
  if (error) return <ErrorState error={error} retry={() => setReload((r) => r + 1)} />;
  if (!items) return <Empty title="No audit data returned" />;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-slate-100">Audit Timeline</h1>
        <p className="text-sm text-slate-500">
          Read-only record of every proposal, decision, execution attempt and configuration change. {total} event(s) stored; showing up to
          500.
          <span className="ml-1 text-amber-300">Synthetic workspace.</span>
        </p>
      </div>

      <form
        role="search"
        aria-label="Filter audit"
        onSubmit={(e) => e.preventDefault()}
        className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4 md:grid-cols-5"
      >
        <label className="flex flex-col gap-1 text-xs text-slate-400 md:col-span-2">
          Search
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Operation, target or actor"
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Operation
          <select
            aria-label="Operation"
            value={actionType}
            onChange={(e) => setActionType(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
          >
            <option value="">All operations</option>
            {types.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          Result
          <select
            aria-label="Result"
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
          >
            <option value="">All results</option>
            {["SUCCESS", "FAILURE", "REJECTED", "DENIED"].map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Actor
            <select
              aria-label="Actor"
              value={actor}
              onChange={(e) => setActor(e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
            >
              <option value="">Anyone</option>
              {actors.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Order
            <select
              aria-label="Order"
              value={order}
              onChange={(e) => setOrder(e.target.value as "newest" | "oldest")}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>
      </form>

      {rows.length === 0 ? (
        <Empty title="No audit events match these filters" />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="min-w-full divide-y divide-slate-800 text-sm">
            <thead className="bg-slate-900/80 text-left text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3">Time</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Operation</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Result</th>
                <th className="px-4 py-3">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 bg-slate-950">
              {rows.map((e) => {
                const findingId = typeof e.metadata["findingId"] === "string" ? (e.metadata["findingId"] as string) : null;
                const actionId = typeof e.metadata["actionId"] === "string" ? (e.metadata["actionId"] as string) : null;
                const reason =
                  typeof e.metadata["reason"] === "string"
                    ? (e.metadata["reason"] as string)
                    : typeof e.metadata["ref"] === "string"
                      ? `ref ${e.metadata["ref"] as string}`
                      : "";
                return (
                  <tr key={e.id} className="align-top">
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">{new Date(e.timestamp).toLocaleString()}</td>
                    <td className="px-4 py-3 text-slate-300">{e.actorId}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-200">{e.actionType}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-400">{String(e.metadata["issueKey"] ?? e.targetId)}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded px-2 py-0.5 text-xs ${e.outcome === "SUCCESS" ? "bg-emerald-950 text-emerald-300" : e.outcome === "FAILURE" ? "bg-red-950 text-red-300" : "bg-amber-950 text-amber-300"}`}
                      >
                        {e.outcome}
                      </span>
                    </td>
                    <td className="max-w-xs px-4 py-3 text-xs text-slate-400">
                      {reason && <p className="truncate">{reason}</p>}
                      {findingId && (
                        <Link to={`/findings/${encodeURIComponent(findingId)}`} className="text-sky-300 hover:underline">
                          finding
                        </Link>
                      )}
                      {actionId && <span className="ml-2 font-mono text-slate-600">action {actionId.slice(0, 8)}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-slate-600">Audit events cannot be edited or deleted through the API or the database (SQLite triggers).</p>
    </div>
  );
}
