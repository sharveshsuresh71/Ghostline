import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  apiGet,
  apiSend,
  DETECTOR_LABEL,
  FindingListSchema,
  FindingSchema,
  SEVERITY_OPTIONS,
  STATUS_OPTIONS,
  type Finding,
} from "../lib/api";
import { Empty, ErrorState, Loading } from "../components/States";

const PAGE_SIZE = 10;
const SEVERITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

type BulkResult = { ok: string[]; failed: { id: string; message: string }[] };

export function Findings() {
  const [params, setParams] = useSearchParams();
  const detector = params.get("detector") ?? "";
  const severity = params.get("severity") ?? "";
  const status = params.get("status") ?? "";
  const q = params.get("q") ?? "";
  const sort = params.get("sort") === "freshness" ? "freshness" : "severity";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);

  const [items, setItems] = useState<Finding[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({ sort });
    if (detector) qs.set("detector", detector);
    if (severity) qs.set("severity", severity);
    if (status) qs.set("status", status);
    if (q) qs.set("q", q);
    apiGet(`/api/findings?${qs.toString()}`, FindingListSchema)
      .then((r) => setItems(r.items))
      .catch(setError)
      .finally(() => setLoading(false));
  }, [detector, severity, status, q, sort, reloadKey]);

  // A selection belongs to the view it was made in. Changing filters or page clears it.
  useEffect(() => {
    setSelected(new Set());
    setBulkResult(null);
  }, [detector, severity, status, q, sort, page]);

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("page");
    setParams(next, { replace: true });
  };

  const sorted = useMemo(() => {
    if (!items) return [];
    return sort === "freshness"
      ? [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      : [...items].sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || a.id.localeCompare(b.id));
  }, [items, sort]);

  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const visible = sorted.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const goto = (p: number) => {
    const next = new URLSearchParams(params);
    if (p > 1) next.set("page", String(p));
    else next.delete("page");
    setParams(next, { replace: true });
  };

  const allVisibleSelected = visible.length > 0 && visible.every((f) => selected.has(f.id));
  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleVisible = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visible.forEach((f) => next.delete(f.id));
      else visible.forEach((f) => next.add(f.id));
      return next;
    });

  // One request per finding. The server checks the role and the allowed transition for each,
  // so a single invalid row never blocks the others. Failures stay selected for a retry.
  const applyBulk = async () => {
    if (!bulkStatus || selected.size === 0) return;
    setBulkBusy(true);
    setBulkResult(null);
    const ok: string[] = [];
    const failed: { id: string; message: string }[] = [];
    for (const id of Array.from(selected)) {
      try {
        await apiSend("POST", `/api/findings/${encodeURIComponent(id)}/status`, { status: bulkStatus }, FindingSchema);
        ok.push(id);
      } catch (e) {
        failed.push({ id, message: e instanceof Error ? e.message : "Request failed" });
      }
    }
    setBulkResult({ ok, failed });
    setSelected(new Set(failed.map((f) => f.id)));
    setBulkBusy(false);
    setBulkStatus("");
    setReloadKey((k) => k + 1);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-100">Findings Explorer</h1>
          <p className="text-sm text-slate-500">Stored findings from the deterministic detectors. Filters are applied by the API.</p>
        </div>
      </div>

      <form
        role="search"
        aria-label="Filter findings"
        className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4 shadow-sm md:grid-cols-5"
        onSubmit={(e) => e.preventDefault()}
      >
        <label className="flex flex-col gap-1 text-xs text-slate-500 md:col-span-2">
          Search
          <input
            value={q}
            onChange={(e) => update("q", e.target.value)}
            placeholder="Rule, summary or explanation"
            className="rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-200"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          Detector
          <select
            aria-label="Detector"
            value={detector}
            onChange={(e) => update("detector", e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-2 text-sm text-slate-200"
          >
            <option value="">All detectors</option>
            {Object.entries(DETECTOR_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          Severity
          <select
            aria-label="Severity"
            value={severity}
            onChange={(e) => update("severity", e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-2 text-sm text-slate-200"
          >
            <option value="">All severities</option>
            {SEVERITY_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-xs text-slate-500">
            Status
            <select
              aria-label="Status"
              value={status}
              onChange={(e) => update("status", e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-2 text-sm text-slate-200"
            >
              <option value="">Any status</option>
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-500">
            Sort
            <select
              aria-label="Sort"
              value={sort}
              onChange={(e) => update("sort", e.target.value === "severity" ? "" : e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-950 px-2 py-2 text-sm text-slate-200"
            >
              <option value="severity">Severity</option>
              <option value="freshness">Most recently updated</option>
            </select>
          </label>
        </div>
      </form>

      {loading && !items && <Loading label="Loading findings" />}
      {error ? <ErrorState error={error} retry={() => setReloadKey((k) => k + 1)} /> : null}
      {items && items.length === 0 && (
        <Empty title="No findings match these filters">Clear a filter, or seed the synthetic demo from the Integrations page.</Empty>
      )}

      {items && items.length > 0 && (
        <>
          {selected.size > 0 && (
            <div
              role="region"
              aria-label="Bulk triage"
              className="sticky top-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-100 px-4 py-3 text-slate-950 shadow-md"
            >
              <p className="text-sm font-medium">{selected.size} selected</p>
              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="bulk-status">
                  New status for selected findings
                </label>
                <select
                  id="bulk-status"
                  value={bulkStatus}
                  onChange={(e) => setBulkStatus(e.target.value)}
                  disabled={bulkBusy}
                  className="rounded-md border border-slate-400 bg-slate-950 px-2 py-1.5 text-sm text-slate-200"
                >
                  <option value="">Set status to…</option>
                  {STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <button
                  onClick={applyBulk}
                  disabled={!bulkStatus || bulkBusy}
                  className="rounded-full bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40"
                >
                  {bulkBusy ? "Applying…" : "Apply"}
                </button>
                <button
                  onClick={() => setSelected(new Set())}
                  disabled={bulkBusy}
                  className="rounded-full px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-200 disabled:opacity-40"
                >
                  Clear
                </button>
              </div>
            </div>
          )}

          {bulkResult && (
            <div
              role="status"
              aria-live="polite"
              className={`rounded-xl border p-4 text-sm ${
                bulkResult.failed.length === 0
                  ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-200"
                  : "border-amber-700/60 bg-amber-950/40 text-amber-200"
              }`}
            >
              <p className="font-medium">
                {bulkResult.ok.length} updated
                {bulkResult.failed.length > 0 ? `, ${bulkResult.failed.length} not updated` : ""}.
              </p>
              {bulkResult.failed.length > 0 && (
                <ul className="mt-2 list-inside list-disc space-y-1 text-xs opacity-90">
                  {bulkResult.failed.map((f) => (
                    <li key={f.id}>
                      <span className="font-mono">{f.id}</span>: {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <p className="text-sm text-slate-500" aria-live="polite">
            {sorted.length} finding(s) · page {current} of {pages}
          </p>
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900 shadow-sm">
            <table className="min-w-full divide-y divide-slate-800 text-sm">
              <thead className="bg-slate-900 text-left text-xs uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Select all findings on this page"
                      checked={allVisibleSelected}
                      onChange={toggleVisible}
                      disabled={bulkBusy}
                      className="h-4 w-4 accent-sky-600"
                    />
                  </th>
                  <th className="px-4 py-3">Finding</th>
                  <th className="px-4 py-3">Detector</th>
                  <th className="px-4 py-3">Rule</th>
                  <th className="px-4 py-3">Severity</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 bg-slate-950">
                {visible.map((f) => (
                  <tr key={f.id} className={selected.has(f.id) ? "bg-sky-50" : "hover:bg-slate-900"}>
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        aria-label={`Select finding ${f.id}`}
                        checked={selected.has(f.id)}
                        onChange={() => toggleOne(f.id)}
                        disabled={bulkBusy}
                        className="h-4 w-4 accent-sky-600"
                      />
                    </td>
                    <td className="max-w-md px-4 py-3">
                      <Link to={`/findings/${encodeURIComponent(f.id)}`} className="font-medium text-sky-300 hover:underline">
                        {f.summary}
                      </Link>
                      <p className="truncate text-xs text-slate-500">{f.id}</p>
                    </td>
                    <td className="px-4 py-3 text-slate-400">{DETECTOR_LABEL[f.detectorType] ?? f.detectorType}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-400">
                      {f.ruleId} v{f.ruleVersion}
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-200">{f.severity}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-400">{f.status}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{new Date(f.updatedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav aria-label="Pagination" className="flex items-center justify-end gap-2 text-sm">
            <button
              disabled={current <= 1}
              onClick={() => goto(current - 1)}
              className="rounded-full border border-slate-700 px-3 py-1 hover:bg-slate-900 disabled:opacity-40"
            >
              Previous
            </button>
            <span className="tabular-nums text-slate-400">
              {current} / {pages}
            </span>
            <button
              disabled={current >= pages}
              onClick={() => goto(current + 1)}
              className="rounded-full border border-slate-700 px-3 py-1 hover:bg-slate-900 disabled:opacity-40"
            >
              Next
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
