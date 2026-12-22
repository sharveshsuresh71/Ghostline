import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { z } from "zod";
import {
  ActionSchema,
  ApiError,
  apiGet,
  apiSend,
  DETECTOR_LABEL,
  FindingDetailSchema,
  STATUS_OPTIONS,
  type FindingDetail,
} from "../lib/api";
import { Empty, ErrorState, Loading } from "../components/States";
import { safeHref } from "../lib/security";

async function setStatus(id: string, status: string): Promise<void> {
  const res = await fetch(`${import.meta.env.VITE_API_BASE_URL ?? ""}/api/findings/${encodeURIComponent(id)}/status`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-ghostline-user": localStorage.getItem("ghostline.user") ?? "demo-alice" },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new ApiError(res.status, body.error ?? "HTTP_ERROR", body.message ?? `Status change failed (${res.status})`);
  }
}

function evidenceAge(iso?: string): string {
  if (!iso) return "timestamp not recorded";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "updated today" : `updated ${days} day(s) ago`;
}

export function Investigation() {
  const { id = "" } = useParams();
  const [data, setData] = useState<FindingDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [proposing, setProposing] = useState(false);
  const [proposal, setProposal] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const propose = async (issueId: string, issueKey: string, projectKey: string) => {
    if (proposing) return;
    setProposing(true);
    setProposal(null);
    try {
      const body = { findingId: id, operation: "ADD_EVIDENCE_COMMENT", target: { issueId, issueKey, projectKey } };
      const created = await apiSend("POST", "/api/actions", body, z.object({ action: ActionSchema, created: z.boolean() }));
      setProposal({
        tone: "ok",
        text: created.created
          ? `Proposal created for ${issueKey}. Review it on the Approvals screen.`
          : `A matching proposal for ${issueKey} already exists.`,
      });
      load();
    } catch (e) {
      setProposal({ tone: "err", text: e instanceof ApiError ? `${e.message} (${e.code})` : "The proposal could not be created." });
    } finally {
      setProposing(false);
    }
  };

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    apiGet(`/api/findings/${encodeURIComponent(id)}`, FindingDetailSchema)
      .then(setData)
      .catch(setError)
      .finally(() => setLoading(false));
  }, [id]);
  useEffect(load, [load]);

  if (loading && !data) return <Loading label="Loading investigation" />;
  if (error) {
    if (error instanceof ApiError && error.status === 404)
      return <Empty title="Finding not found">It may have been removed or belongs to another workspace.</Empty>;
    return <ErrorState error={error} retry={load} />;
  }
  if (!data) return <Empty title="No finding data returned" />;

  const { finding, evidence, cited, actions, rule } = data;
  const changeStatus = async (next: string) => {
    setSaving(true);
    setNotice(null);
    try {
      await setStatus(finding.id, next);
      setNotice(`Status changed to ${next}. The change is recorded in the audit timeline.`);
      load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Status change failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <nav className="text-sm text-slate-500">
        <Link to="/findings" className="hover:text-slate-300">
          Findings
        </Link>{" "}
        / <span className="text-slate-300">{finding.ruleId}</span>
      </nav>

      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-slate-800 px-2 py-0.5 text-xs font-semibold text-slate-200">{finding.severity}</span>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-400">
            {DETECTOR_LABEL[finding.detectorType] ?? finding.detectorType}
          </span>
          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-400">
            {rule.id} v{rule.version}
          </span>
          <span className="text-xs text-amber-300">SYNTHETIC DATA</span>
        </div>
        <h1 className="text-2xl font-semibold text-slate-100">{finding.summary}</h1>
        <p className="font-mono text-xs text-slate-500">{finding.id}</p>
      </header>

      <div className="grid gap-4 lg:grid-cols-3">
        <section aria-label="Rule and explanation" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 lg:col-span-2">
          <h2 className="mb-2 text-sm font-semibold text-slate-300">Detection rule and explanation</h2>
          <p className="text-sm leading-relaxed text-slate-300">{finding.explanation}</p>
          <dl className="mt-4 grid grid-cols-2 gap-3 text-xs text-slate-500 md:grid-cols-4">
            <div>
              <dt>Confidence</dt>
              <dd className="text-slate-300">{finding.confidence}</dd>
            </div>
            <div>
              <dt>Detected</dt>
              <dd className="text-slate-300">{new Date(finding.createdAt).toLocaleString()}</dd>
            </div>
            <div>
              <dt>Last verified</dt>
              <dd className="text-slate-300">{finding.lastVerifiedAt ? new Date(finding.lastVerifiedAt).toLocaleString() : "never"}</dd>
            </div>
            <div>
              <dt>Evidence freshness</dt>
              <dd className={finding.status === "NEEDS_RECHECK" ? "text-amber-300" : "text-slate-300"}>
                {finding.status === "NEEDS_RECHECK" ? "stale: needs recheck" : "current at last run"}
              </dd>
            </div>
          </dl>
        </section>

        <section aria-label="Investigation status" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <h2 className="mb-2 text-sm font-semibold text-slate-300">Investigation status</h2>
          <p className="mb-3 text-sm text-slate-400">
            Current: <span className="text-slate-100">{finding.status}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {STATUS_OPTIONS.filter((s) => s !== finding.status).map((s) => (
              <button
                key={s}
                disabled={saving}
                onClick={() => changeStatus(s)}
                className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40"
              >
                {s}
              </button>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-500">Moves follow the finding state machine. Invalid moves are refused by the API.</p>
          {notice && (
            <p role="status" className="mt-3 text-xs text-sky-300">
              {notice}
            </p>
          )}
        </section>
      </div>

      <section aria-label="Evidence" className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-300">Original evidence ({evidence.length})</h2>
        {evidence.length === 0 ? (
          <Empty title="No evidence recorded" />
        ) : (
          evidence.map((ev) => (
            <article key={ev.id} className="rounded-xl border border-slate-800 bg-slate-950 p-4">
              <header className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">{ev.sourceType}</span>
                <span className="font-mono">{ev.sourceId}</span>
                <span>· {evidenceAge(ev.sourceUpdatedAt)}</span>
                {ev.location && (
                  <span>
                    · {ev.location.field} [{ev.location.start}–{ev.location.end}]
                  </span>
                )}
                {safeHref(ev.sourceUrl) && (
                  <a href={safeHref(ev.sourceUrl)} target="_blank" rel="noreferrer noopener" className="text-sky-300 hover:underline">
                    source ↗
                  </a>
                )}
              </header>
              {ev.excerpt && (
                <blockquote className="mt-3 border-l-2 border-slate-600 pl-3 text-sm text-slate-300">
                  {ev.excerpt}
                  {ev.truncated ? " […]" : ""}
                </blockquote>
              )}
              <p className="mt-2 text-xs text-slate-600">Captured {new Date(ev.capturedAt).toLocaleString()}</p>
            </article>
          ))
        )}
      </section>

      <section aria-label="Cited records" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h2 className="mb-3 text-sm font-semibold text-slate-300">Related Jira issues and records</h2>
        <ul className="divide-y divide-slate-800 text-sm">
          {cited.map((c) => (
            <li key={c.id} className="flex items-center justify-between py-2">
              <span className="font-mono text-slate-200">{c.key ?? "record not in current source"}</span>
              <span className="text-xs text-slate-500">
                {c.projectKey ? `${c.projectKey} · ` : ""}
                {c.status ?? "—"}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Propose a change" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h2 className="mb-2 text-sm font-semibold text-slate-300">Propose a change</h2>
        <p className="mb-3 text-xs text-slate-500">
          A proposal is stored for review. It does not write to any source. Approval and execution happen on the Approvals screen.
        </p>
        <div className="flex flex-wrap gap-2">
          {cited
            .filter((c) => c.key && c.projectKey)
            .map((c) => (
              <button
                key={c.id}
                disabled={proposing}
                onClick={() => propose(c.id, c.key as string, c.projectKey as string)}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
              >
                Propose evidence comment on {c.key}
              </button>
            ))}
        </div>
        {proposal && (
          <p role="status" className={`mt-3 text-xs ${proposal.tone === "ok" ? "text-emerald-300" : "text-red-300"}`}>
            {proposal.text}
          </p>
        )}
      </section>

      <section aria-label="Related actions" className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h2 className="mb-3 text-sm font-semibold text-slate-300">Actions for this finding</h2>
        {actions.length === 0 ? (
          <p className="text-sm text-slate-500">No proposals yet. Proposals are created from the Approvals screen.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {actions.map((a) => (
              <li key={a.id} className="flex justify-between text-slate-300">
                <span>
                  {a.actionType} on {String(a.payload["issueKey"] ?? a.targetId)}
                </span>
                <span className="text-slate-500">{a.approvalStatus}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
