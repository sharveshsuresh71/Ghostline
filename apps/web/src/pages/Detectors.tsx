import { useCallback, useEffect, useState } from "react";
import { apiGet, apiSend, ApiError, SettingsSchema, type Settings } from "../lib/api";
import { fromDetection, toPatch, validateForm, type DetectorForm } from "../lib/detectors";
import { Empty, ErrorState, Loading } from "../components/States";
import { z } from "zod";

const listText = (xs: string[]) => xs.join(", ");
const parseList = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

function Field({ label, error, children, hint }: { label: string; error?: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-slate-400">
      <span>{label}</span>
      {children}
      {hint && !error && <span className="text-slate-600">{hint}</span>}
      {error && (
        <span role="alert" className="text-red-300">
          {error}
        </span>
      )}
    </label>
  );
}
const input = "rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200";

const SECTIONS = [
  { id: "RG", title: "Reality Gap (RG-001 to RG-003)", note: "Readiness, parent-child completion and required documentation." },
  { id: "HD", title: "Hidden Dependency (HD-001 to HD-003)", note: "Cross-project blocker chains and unresolved references." },
  {
    id: "KI",
    title: "Knowledge Island (KI-001 to KI-003)",
    note: "Concentrated contributions. Needs critical components configured to fire.",
  },
  { id: "SR", title: "Silent Risk (SR-001 to SR-003)", note: "Risk language without a tracked blocker, risk or follow-up." },
] as const;

export function Detectors() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [form, setForm] = useState<DetectorForm | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    apiGet("/api/settings", SettingsSchema)
      .then((s) => {
        setSettings(s);
        setForm(fromDetection(s.detection as unknown as Record<string, unknown>));
      })
      .catch(setError)
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  if (loading && !settings) return <Loading label="Loading detector configuration" />;
  if (error) return <ErrorState error={error} retry={load} />;
  if (!settings || !form) return <Empty title="No configuration returned" />;

  const errors = validateForm(form);
  const invalid = Object.keys(errors).length > 0;
  const set = <K extends keyof DetectorForm>(k: K, v: DetectorForm[K]) => {
    setForm({ ...form, [k]: v });
    setSaved(false);
  };

  const save = async () => {
    if (invalid || saving) return;
    setSaving(true);
    setServerError(null);
    setSaved(false);
    try {
      await apiSend("PUT", "/api/settings/detection", toPatch(form), z.object({ detection: z.record(z.unknown()) }));
      setSaved(true);
      load();
    } catch (e) {
      setServerError(e instanceof ApiError ? `${e.message} (${e.code})` : "The configuration could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-100">Detector Configuration</h1>
          <p className="text-sm text-slate-500">
            Changes are validated by the API and apply to the next detection run. Findings already stored are not recomputed automatically.
          </p>
        </div>
        <button
          onClick={save}
          disabled={invalid || saving}
          className="rounded-md bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-600 disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save configuration"}
        </button>
      </div>

      {invalid && (
        <p role="alert" className="rounded-md border border-amber-800 bg-amber-950/40 px-3 py-2 text-sm text-amber-200">
          Fix the highlighted fields before saving.
        </p>
      )}
      {serverError && (
        <p role="alert" className="rounded-md border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-200">
          {serverError}
        </p>
      )}
      {saved && (
        <p role="status" className="rounded-md border border-emerald-800 bg-emerald-950/40 px-3 py-2 text-sm text-emerald-200">
          Configuration saved.
        </p>
      )}

      <section aria-label="Thresholds and sample sizes" className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h2 className="text-sm font-semibold text-slate-300">Thresholds and sample sizes</h2>
        <div className="grid gap-4 md:grid-cols-3">
          <Field
            label="Activity window (days)"
            error={errors["activityWindowDays"]}
            hint="Contributor activity older than this is ignored."
          >
            <input
              aria-label="Activity window"
              type="number"
              className={input}
              value={form.activityWindowDays}
              onChange={(e) => set("activityWindowDays", Number(e.target.value))}
            />
          </Field>
          <Field label="Evidence stale after (days)" error={errors["staleAfterDays"]} hint="Older evidence is marked NEEDS_RECHECK.">
            <input
              aria-label="Stale after days"
              type="number"
              className={input}
              value={form.staleAfterDays}
              onChange={(e) => set("staleAfterDays", Number(e.target.value))}
            />
          </Field>
          <Field label="Max chain depth" error={errors["maxChainDepth"]} hint="Blocker links followed by HD-003.">
            <input
              aria-label="Max chain depth"
              type="number"
              className={input}
              value={form.maxChainDepth}
              onChange={(e) => set("maxChainDepth", Number(e.target.value))}
            />
          </Field>
          <Field
            label="Concentration threshold (KI-001)"
            error={errors["concentrationThreshold"]}
            hint="Share of activity from one contributor, 0 to 1."
          >
            <input
              aria-label="Concentration threshold"
              type="number"
              step="0.05"
              className={input}
              value={form.concentrationThreshold}
              onChange={(e) => set("concentrationThreshold", Number(e.target.value))}
            />
          </Field>
          <Field
            label="Minimum contribution events (KI-001)"
            error={errors["minContributionEvents"]}
            hint="Below this, no concentration is reported."
          >
            <input
              aria-label="Minimum contribution events"
              type="number"
              className={input}
              value={form.minContributionEvents}
              onChange={(e) => set("minContributionEvents", Number(e.target.value))}
            />
          </Field>
          <Field label="Minimum document edits (KI-002)" error={errors["minDocumentEvents"]}>
            <input
              aria-label="Minimum document edits"
              type="number"
              className={input}
              value={form.minDocumentEvents}
              onChange={(e) => set("minDocumentEvents", Number(e.target.value))}
            />
          </Field>
          <Field
            label="Minimum document contributors (KI-002)"
            error={errors["minDocumentContributors"]}
            hint="Documents with fewer distinct editors are flagged."
          >
            <input
              aria-label="Minimum document contributors"
              type="number"
              className={input}
              value={form.minDocumentContributors}
              onChange={(e) => set("minDocumentContributors", Number(e.target.value))}
            />
          </Field>
        </div>
      </section>

      <section aria-label="Critical components" className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h2 className="text-sm font-semibold text-slate-300">Critical components (KI-001)</h2>
        <p className="text-xs text-slate-500">KI-001 only checks components listed here. An empty list disables it.</p>
        <Field label="Component names, comma-separated" error={errors["criticalComponents"]}>
          <input
            aria-label="Critical components"
            className={input}
            value={listText(form.criticalComponents)}
            onChange={(e) => set("criticalComponents", parseList(e.target.value))}
          />
        </Field>
      </section>

      {SECTIONS.map((s) => (
        <section key={s.id} aria-label={s.title} className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <h2 className="text-sm font-semibold text-slate-300">{s.title}</h2>
          <p className="text-xs text-slate-500">{s.note}</p>
          {s.id === "RG" && (
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Ready release statuses, comma-separated" error={errors["readyReleaseStatuses"]}>
                <input
                  aria-label="Ready release statuses"
                  className={input}
                  value={listText(form.readyReleaseStatuses)}
                  onChange={(e) => set("readyReleaseStatuses", parseList(e.target.value))}
                />
              </Field>
              <Field label="Required review label" error={errors["requiredReviewLabel"]}>
                <input
                  aria-label="Required review label"
                  className={input}
                  value={form.requiredReviewLabel}
                  onChange={(e) => set("requiredReviewLabel", e.target.value)}
                />
              </Field>
              <Field
                label="Optional child label"
                error={errors["optionalChildLabel"]}
                hint="Children with this label do not block parent completion."
              >
                <input
                  aria-label="Optional child label"
                  className={input}
                  value={form.optionalChildLabel}
                  onChange={(e) => set("optionalChildLabel", e.target.value)}
                />
              </Field>
              <Field label="Required document label" error={errors["requiredDocLabel"]}>
                <input
                  aria-label="Required document label"
                  className={input}
                  value={form.requiredDocLabel}
                  onChange={(e) => set("requiredDocLabel", e.target.value)}
                />
              </Field>
              <Field
                label="Approved document statuses, comma-separated"
                hint="Only statuses recorded by the source count. Page lifecycle status is never used."
              >
                <input
                  aria-label="Approved document statuses"
                  className={input}
                  value={listText(form.approvedDocStatuses)}
                  onChange={(e) => set("approvedDocStatuses", parseList(e.target.value))}
                />
              </Field>
            </div>
          )}
          {s.id === "SR" && (
            <Field
              label="Tracked risk labels, comma-separated"
              error={errors["trackedRiskLabels"]}
              hint="A label in this list counts as a tracked risk or blocker."
            >
              <input
                aria-label="Tracked risk labels"
                className={input}
                value={listText(form.trackedRiskLabels)}
                onChange={(e) => set("trackedRiskLabels", parseList(e.target.value))}
              />
            </Field>
          )}
          {s.id === "HD" && (
            <p className="text-xs text-slate-500">HD rules use explicit links only. Their only tunable value is the chain depth above.</p>
          )}
          {s.id === "KI" && (
            <p className="text-xs text-slate-500">KI rules use the thresholds, sample sizes and critical components above.</p>
          )}
        </section>
      ))}
    </div>
  );
}
