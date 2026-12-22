import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from "react";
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

/** Bento card: off-white surface, hairline border, soft shadow, lifts on hover, rises on entry. */
function Card({
  label,
  icon,
  index,
  span = "",
  ariaLabel,
  children,
}: {
  label?: string;
  icon?: ReactNode;
  index: number;
  span?: string;
  ariaLabel: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={ariaLabel}
      className={`bento animate-rise flex flex-col rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-card ${span}`}
      style={{ "--d": `${index * 80}ms` } as CSSProperties}
    >
      {label && (
        <span className="chip mb-4 self-start">
          <span aria-hidden="true" className="text-slate-500">
            {icon}
          </span>
          {label}
        </span>
      )}
      {children}
    </section>
  );
}

const ICON = {
  metrics: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2 13V8M6 13V4M10 13V7M14 13V2" strokeLinecap="round" />
    </svg>
  ),
  severity: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M8 2l6 11H2z" strokeLinejoin="round" />
    </svg>
  ),
  detector: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="1.8" />
    </svg>
  ),
  findings: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M3 4h10M3 8h10M3 12h6" strokeLinecap="round" />
    </svg>
  ),
  activity: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2 8h3l2-4 2 8 2-4h3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
};

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="flex h-full flex-col justify-between">
      <p className="text-[13px] font-medium text-slate-500">{label}</p>
      <div className="mt-3">
        <p className="text-[38px] font-semibold leading-none tracking-tight tabular-nums text-slate-100">{value}</p>
        {hint && <p className="mt-2 text-xs text-slate-500">{hint}</p>}
      </div>
    </div>
  );
}

function Bars({ data, labels, colors }: { data: Record<string, number>; labels: Record<string, string>; colors?: Record<string, string> }) {
  const max = Math.max(1, ...Object.values(data));
  return (
    <ul className="space-y-3">
      {Object.entries(data).map(([k, v], i) => (
        <li key={k} className="grid grid-cols-[8.5rem_1fr_2.5rem] items-center gap-3 text-sm">
          <span className="text-slate-400">{labels[k] ?? k}</span>
          <div className="h-2 overflow-hidden rounded-full bg-slate-800">
            <div
              className={`bar-grow h-full rounded-full ${colors?.[k] ?? "bg-sky-500"}`}
              style={{ width: `${(v / max) * 100}%`, "--d": `${300 + i * 90}ms` } as CSSProperties}
            />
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
    <div className="space-y-8">
      <section className="hero animate-rise" aria-label="Overview banner">
        <div className="hero-copy">
          <p className="hero-kicker">Organizational intelligence</p>
          <h2 className="hero-title">Find the reality gaps before they slow your release.</h2>
          <p className="hero-text">
            GHOSTLINE reads Jira and Confluence evidence, flags risks with their sources, and keeps every action behind an approval.
          </p>
          <Link to="/findings" className="hero-cta">
            View findings
          </Link>
        </div>
      </section>
      <div className="animate-rise">
        <span className="chip mb-4">
          <span className="live-dot !h-[7px] !w-[7px]" aria-hidden="true" />
          Synthetic demo · dataset <span className="font-medium text-amber-300">{data.dataset}</span>
        </span>
        <h1 className="text-[39.5px] font-[520] leading-[46px] text-slate-100">Command Center</h1>
        <p className="mt-2 max-w-2xl text-[17px] leading-7 text-slate-500">Metrics computed by the API from stored findings and actions.</p>
      </div>

      <section aria-label="Key metrics" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card index={0} ariaLabel="Findings total">
          <Stat label="Findings" value={data.findingsTotal} hint="stored, deterministic" />
        </Card>
        <Card index={1} ariaLabel="Cross-project chains">
          <Stat label="Cross-project chains" value={data.crossProjectChains} hint="HD-003 findings" />
        </Card>
        <Card index={2} ariaLabel="Open issues">
          <Stat label="Open issues" value={data.openIssues} hint={`of ${data.issues} in ${data.projects} projects`} />
        </Card>
        <Card index={3} ariaLabel="Dependency links">
          <Stat label="Dependency links" value={data.dependencyLinks} hint="explicit Blocks links" />
        </Card>
      </section>

      {noFindings ? (
        <Empty title="No findings yet">Run the synthetic seed from the Integrations page to populate the demo.</Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          <Card label="By severity" icon={ICON.severity} index={4} span="lg:col-span-4" ariaLabel="Findings by severity">
            <h2 className="mb-5 text-[17px] font-semibold text-slate-100">Findings by severity</h2>
            <Bars
              data={Object.fromEntries(SEVERITY_ORDER.map((s) => [s, data.findingsBySeverity[s] ?? 0]))}
              labels={{}}
              colors={SEVERITY_STYLE}
            />
          </Card>
          <Card label="By detector" icon={ICON.detector} index={5} span="lg:col-span-4" ariaLabel="Findings by detector">
            <h2 className="mb-5 text-[17px] font-semibold text-slate-100">Findings by detector</h2>
            <Bars data={data.findingsByDetector} labels={DETECTOR_LABEL} />
          </Card>
          <Card label="Actions" icon={ICON.activity} index={6} span="lg:col-span-4" ariaLabel="Activity">
            <h2 className="mb-5 text-[17px] font-semibold text-slate-100">Actions and audit</h2>
            <ul className="space-y-3 text-sm">
              {Object.entries(data.actionsByStatus).map(([k, v]) => (
                <li key={k} className="flex justify-between text-slate-400">
                  <span>{k.toLowerCase()}</span>
                  <span className="tabular-nums text-slate-200">{v}</span>
                </li>
              ))}
              <li className="flex justify-between border-t border-slate-800 pt-3 text-slate-400">
                <span>audit events</span>
                <span className="tabular-nums text-slate-200">{data.auditEvents}</span>
              </li>
            </ul>
          </Card>
          <Card label="Top risks" icon={ICON.severity} index={7} span="lg:col-span-12" ariaLabel="Top findings">
            <h2 className="mb-3 text-[17px] font-semibold text-slate-100">Highest severity findings</h2>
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
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold text-slate-100 ${SEVERITY_STYLE[f.severity] ?? "bg-slate-600"}`}
                    >
                      {f.severity}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
