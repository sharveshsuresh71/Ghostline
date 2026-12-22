import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ActionListSchema,
  apiGet,
  apiSend,
  FindingDetailSchema,
  SessionSchema,
  ActionSchema,
  currentUser,
  ApiError,
  type Action,
  type FindingDetail,
} from "../lib/api";
import { affordances, explainResult, groupByStatus, STATUS_GROUPS } from "../lib/actions";
import { Empty, ErrorState, Loading } from "../components/States";
import { safeHref } from "../lib/security";

type Pending = { kind: "approve" | "execute" | "reject"; action: Action } | null;

function describeChange(a: Action): string {
  const p = a.payload;
  const change = (p["change"] ?? {}) as Record<string, unknown>;
  if (p["operation"] === "ADD_EVIDENCE_COMMENT") return `Add a comment to ${String(p["issueKey"])} (${String(p["projectKey"])}).`;
  return `Create a Blocks link so ${String(change["blockerIssueKey"] ?? "?")} blocks ${String(p["issueKey"])}.`;
}

export function Approvals() {
  const [items, setItems] = useState<Action[] | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [confirm, setConfirm] = useState<Pending>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [details, setDetails] = useState<Record<string, FindingDetail>>({});
  const [open, setOpen] = useState<string | null>(null);
  const viewer = currentUser();

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    Promise.all([apiGet("/api/actions", ActionListSchema), apiGet("/api/session", SessionSchema)])
      .then(([list, session]) => {
        setItems(list.items);
        setRoles(session.roles);
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const groups = useMemo(() => groupByStatus(items ?? []), [items]);

  const toggle = async (a: Action) => {
    setOpen(open === a.id ? null : a.id);
    if (!details[a.findingId]) {
      try {
        const d = await apiGet(`/api/findings/${encodeURIComponent(a.findingId)}`, FindingDetailSchema);
        setDetails((prev) => ({ ...prev, [a.findingId]: d }));
      } catch {
        /* evidence panel shows its own error state */
      }
    }
  };

  const run = async (kind: "approve" | "execute" | "reject", a: Action) => {
    // Busy state is keyed per action, so a second click cannot start the same operation twice.
    if (busy) return;
    setBusy(a.id);
    setNotice(null);
    try {
      const path = `/api/actions/${encodeURIComponent(a.id)}/${kind}`;
      const body = kind === "reject" ? { reason: reason.trim() } : undefined;
      const updated = await apiSend("POST", path, body, ActionSchema);
      setNotice({ tone: "ok", text: `Action ${updated.approvalStatus.toLowerCase()}.` });
      load();
    } catch (e) {
      const msg = e instanceof ApiError ? `${e.message} (${e.code})` : "The request failed.";
      setNotice({ tone: "err", text: msg });
    } finally {
      setBusy(null);
      setConfirm(null);
      setReason("");
    }
  };

  if (loading && !items) return <Loading label="Loading actions" />;
  if (error) return <ErrorState error={error} retry={load} />;
  if (!items) return <Empty title="No action data returned" />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-100">Action Approvals</h1>
        <p className="text-sm text-slate-500">
          Proposed changes to the synthetic source. Approval never writes; execution re-checks evidence and re-runs detection first.
          <span className="ml-1 text-amber-300">Synthetic: these are not real Jira operations.</span>
        </p>
      </div>

      {notice && (
        <p
          role="status"
          className={`rounded-md border px-3 py-2 text-sm ${notice.tone === "ok" ? "border-emerald-800 bg-emerald-950/40 text-emerald-200" : "border-red-900 bg-red-950/40 text-red-200"}`}
        >
          {notice.text}
        </p>
      )}

      {items.length === 0 && (
        <Empty title="No proposals yet">Open a finding in the Findings Explorer and propose a change from its investigation page.</Empty>
      )}

      {STATUS_GROUPS.map((g) => {
        const list = groups[g.status] ?? [];
        if (list.length === 0) return null;
        return (
          <section key={g.status} aria-label={g.label} className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-300">
              {g.label} <span className="text-slate-500">({list.length})</span>
            </h2>
            {list.map((a) => {
              const aff = affordances(
                a.approvalStatus,
                roles,
                viewer,
                typeof a.payload["proposedBy"] === "string" ? (a.payload["proposedBy"] as string) : undefined,
              );
              const explanation = explainResult(a.approvalStatus, a.executionResult);
              const isOpen = open === a.id;
              const detail = details[a.findingId];
              return (
                <article key={a.id} className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
                  <header className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100">{describeChange(a)}</p>
                      <p className="mt-1 text-xs text-slate-500">
                        <span className="font-mono">{a.actionType}</span> · target{" "}
                        <span className="font-mono">{String(a.payload["issueKey"] ?? a.targetId)}</span>
                        {" · "}finding{" "}
                        <Link to={`/findings/${encodeURIComponent(a.findingId)}`} className="text-sky-300 hover:underline">
                          {a.findingId}
                        </Link>
                      </p>
                    </div>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-200">{a.approvalStatus}</span>
                  </header>

                  <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-slate-500 md:grid-cols-4">
                    <div>
                      <dt>Proposed by</dt>
                      <dd className="text-slate-300">{String(a.payload["proposedBy"] ?? "—")}</dd>
                    </div>
                    <div>
                      <dt>Created</dt>
                      <dd className="text-slate-300">{String(a.payload["createdAt"] ?? "—")}</dd>
                    </div>
                    <div>
                      <dt>Expires</dt>
                      <dd className="text-slate-300">{String(a.payload["expiresAt"] ?? "—")}</dd>
                    </div>
                    <div>
                      <dt>Approved by</dt>
                      <dd className="text-slate-300">{a.approvedBy ?? "—"}</dd>
                    </div>
                  </dl>

                  {explanation && <p className="mt-3 text-sm text-slate-300">{explanation}</p>}
                  {a.executedAt && <p className="text-xs text-slate-500">Executed {a.executedAt}</p>}

                  <button onClick={() => toggle(a)} className="mt-3 text-xs text-sky-300 hover:underline" aria-expanded={isOpen}>
                    {isOpen ? "Hide exact operation and evidence" : "Show exact operation and evidence"}
                  </button>
                  {isOpen && (
                    <div className="mt-3 space-y-3 rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs">
                      <pre className="overflow-x-auto whitespace-pre-wrap text-slate-300">
                        {JSON.stringify(
                          {
                            operation: a.payload["operation"],
                            target: { projectKey: a.payload["projectKey"], issueKey: a.payload["issueKey"], issueId: a.payload["issueId"] },
                            change: a.payload["change"],
                            idempotencyKey: a.idempotencyKey,
                          },
                          null,
                          2,
                        )}
                      </pre>
                      <div>
                        <p className="mb-1 text-slate-500">Evidence the proposal relies on</p>
                        {!detail ? (
                          <p className="text-slate-600">Loading evidence…</p>
                        ) : (
                          <ul className="space-y-1">
                            {detail.evidence.map((ev) => (
                              <li key={ev.id} className="text-slate-400">
                                <span className="font-mono text-slate-500">
                                  {ev.sourceType} {ev.sourceId}
                                </span>{" "}
                                {safeHref(ev.sourceUrl) && (
                                  <a
                                    href={safeHref(ev.sourceUrl)}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    className="text-sky-300 hover:underline"
                                  >
                                    source ↗
                                  </a>
                                )}
                                {ev.excerpt && <span className="block text-slate-300">“{ev.excerpt}”</span>}
                                <span className="text-slate-600">source updated {ev.sourceUpdatedAt ?? "unknown"}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  )}

                  {(aff.canApprove || aff.canReject || aff.canExecute || aff.reason) && (
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      {aff.canApprove && (
                        <button
                          disabled={busy !== null}
                          onClick={() => setConfirm({ kind: "approve", action: a })}
                          className="rounded-md bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-600 disabled:opacity-40"
                        >
                          Approve…
                        </button>
                      )}
                      {aff.canReject && (
                        <button
                          disabled={busy !== null}
                          onClick={() => setConfirm({ kind: "reject", action: a })}
                          className="rounded-md border border-red-800 px-3 py-1.5 text-sm text-red-200 hover:bg-red-950/40 disabled:opacity-40"
                        >
                          Reject…
                        </button>
                      )}
                      {aff.canExecute && (
                        <button
                          disabled={busy !== null}
                          onClick={() => setConfirm({ kind: "execute", action: a })}
                          className="rounded-md bg-sky-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-600 disabled:opacity-40"
                        >
                          Execute in demo…
                        </button>
                      )}
                      {aff.reason && <p className="text-xs text-slate-500">{aff.reason}</p>}
                    </div>
                  )}
                </article>
              );
            })}
          </section>
        );
      })}

      {confirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm action"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-slate-100">
              {confirm.kind === "approve"
                ? "Approve this change?"
                : confirm.kind === "execute"
                  ? "Execute in the synthetic demo?"
                  : "Reject this proposal?"}
            </h3>
            <p className="mt-3 text-sm text-slate-300">{describeChange(confirm.action)}</p>
            <p className="mt-2 text-xs text-slate-500">
              {confirm.kind === "approve" && "Approval records your decision only. Nothing is written until the action is executed."}
              {confirm.kind === "execute" &&
                "Execution re-fetches the evidence, re-runs detection, and refuses the write if anything has changed. This writes to the synthetic source only."}
              {confirm.kind === "reject" && "A rejected proposal can never be executed."}
            </p>
            {confirm.kind === "reject" && (
              <label className="mt-4 flex flex-col gap-1 text-xs text-slate-400">
                Reason (required)
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={500}
                  rows={3}
                  className="rounded-md border border-slate-700 bg-slate-950 p-2 text-sm text-slate-200"
                />
              </label>
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => {
                  setConfirm(null);
                  setReason("");
                }}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                disabled={busy !== null || (confirm.kind === "reject" && reason.trim().length === 0)}
                onClick={() => run(confirm.kind, confirm.action)}
                className="rounded-md bg-sky-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-600 disabled:opacity-40"
              >
                {busy ? "Working…" : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
