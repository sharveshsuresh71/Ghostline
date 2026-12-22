import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiGet, OverviewSchema, type Overview } from "../lib/api";
import { Empty, ErrorState, Loading } from "../components/States";

const SEVERITY_ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
const SEVERITY_STYLE: Record<string, string> = {
  CRITICAL: "bg-red-500",
  HIGH: "bg-orange-500",
  MEDIUM: "bg-amber-400",
  LOW: "bg-sky-500",
};
const DETECTOR_LABEL: Record<string, string> = {
  REALITY_GAP: "Reality Gap",
  HIDDEN_DEPENDENCY: "Hidden Dependency",
  KNOWLEDGE_ISLAND: "Knowledge Island",
  SILENT_RISK: "Silent Risk",
};

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <p className="text-xs uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-1 text-3xl font-semibold tabular-nums text-slate-100">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

function Bars({ data, labels, colors }: { data: Record<string, number>; labels: Record<string, string>; colors?: Record<string, string> }) {
  const max = Math.max(1, ...Object.values(data));
  return (
    <ul className="space-y-2">
      {Object.entries(data).map(([k, v]) => (
        <li key={k} className="grid grid-cols-[9rem_1fr_3rem] items-center gap-3 text-sm">
          <span className="text-slate-400">{labels[k] ?? k}</span>
          <div className="h-2.5 overflow-hidden rounded-full bg-slate-800">
            <div className={`h-full rounded-full ${colors?.[k] ?? "bg-sky-500"}`} style={{ width: `${(v / max) * 100}%` }} />
          </div>
          <span className="text-right tabular-nums text-slate-300">{v}</span>
        </li>
      ))}
    </ul>
  );
}

export function CommandCenter() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    apiGet("/api/overview", OverviewSchema)
      .then(setData)
      .catch(setError)
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  if (loading && !data) return <Loading label="Loading workspace metrics" />;
  if (error) return <ErrorState error={error} retry={load} />;
  if (!data) return <Empty title="No overview data returned" />;

  const noFindings = data.findingsTotal === 0;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-100">Command Center</h1>
        <p className="text-sm text-slate-500">
          Metrics computed by the API from stored findings and actions · dataset{" "}
          <span className="font-medium text-amber-300">{data.dataset}</span>
        </p>
      </div>

      <section aria-label="Key metrics" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Findings" value={data.findingsTotal} hint="stored, deterministic" />
        <Stat label="Cross-project chains" value={data.crossProjectChains} hint="HD-003 findings" />
        <Stat label="Open issues" value={data.openIssues} hint={`of ${data.issues} in ${data.projects} projects`} />
        <Stat label="Dependency links" value={data.dependencyLinks} hint="explicit Blocks links" />
      </section>

      {noFindings ? (
        <Empty title="No findings yet">Run the synthetic seed from the Integrations page to populate the demo.</Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5" aria-label="Findings by severity">
            <h2 className="mb-4 text-sm font-semibold text-slate-300">Findings by severity</h2>
            <Bars
              data={Object.fromEntries(SEVERITY_ORDER.map((s) => [s, data.findingsBySeverity[s] ?? 0]))}
              labels={{}}
              colors={SEVERITY_STYLE}
            />
          </section>
          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5" aria-label="Findings by detector">
            <h2 className="mb-4 text-sm font-semibold text-slate-300">Findings by detector</h2>
            <Bars data={data.findingsByDetector} labels={DETECTOR_LABEL} />
          </section>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 lg:col-span-2" aria-label="Top findings">
          <h2 className="mb-3 text-sm font-semibold text-slate-300">Highest severity findings</h2>
          {data.topFindings.length === 0 ? (
            <p className="text-sm text-slate-500">None.</p>
          ) : (
            <ul className="divide-y divide-slate-800">
              {data.topFindings.map((f) => (
                <li key={f.id} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <Link
                      to={`/findings/${encodeURIComponent(f.id)}`}
                      className="block truncate text-sm font-medium text-sky-300 hover:underline"
                    >
                      {f.summary}
                    </Link>
                    <p className="text-xs text-slate-500">
                      {f.ruleId} · {f.status}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 text-xs font-semibold text-slate-950 ${SEVERITY_STYLE[f.severity] ?? "bg-slate-600"}`}
                  >
                    {f.severity}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5" aria-label="Activity">
          <h2 className="mb-3 text-sm font-semibold text-slate-300">Actions and audit</h2>
          <ul className="space-y-2 text-sm">
            {Object.entries(data.actionsByStatus).map(([k, v]) => (
              <li key={k} className="flex justify-between text-slate-400">
                <span>{k.toLowerCase()}</span>
                <span className="tabular-nums text-slate-200">{v}</span>
              </li>
            ))}
            <li className="flex justify-between border-t border-slate-800 pt-2 text-slate-400">
              <span>audit events</span>
              <span className="tabular-nums text-slate-200">{data.auditEvents}</span>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
