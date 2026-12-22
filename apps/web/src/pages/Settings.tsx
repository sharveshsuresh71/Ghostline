import { useCallback, useEffect, useState } from "react";
import { apiGet, SettingsSchema, type Settings } from "../lib/api";
import { Empty, ErrorState, Loading } from "../components/States";

/**
 * Integration status shows three separate facts:
 *  - configured: the API has credentials or a site for this integration (never shown, only a boolean);
 *  - connected: a live request has succeeded (not implemented in this build, so always "no");
 *  - verified: the integration has been tested against a real Atlassian site (never, in this build).
 */
function StatusRow({
  label,
  configured,
  connected,
  verified,
  note,
}: {
  label: string;
  configured: boolean;
  connected: boolean;
  verified: boolean;
  note: string;
}) {
  const flag = (on: boolean, text: string) => (
    <span className={`rounded px-2 py-0.5 text-xs ${on ? "bg-emerald-950 text-emerald-300" : "bg-slate-800 text-slate-400"}`}>
      {on ? "yes" : "no"} · {text}
    </span>
  );
  return (
    <div className="rounded-lg border border-slate-800 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-slate-100">{label}</p>
        <div className="flex flex-wrap gap-2">
          {flag(configured, "configured")}
          {flag(connected, "connected")}
          {flag(verified, "verified")}
        </div>
      </div>
      <p className="mt-2 text-xs text-slate-500">{note}</p>
    </div>
  );
}

export function Settings() {
  const [data, setData] = useState<Settings | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    apiGet("/api/settings", SettingsSchema)
      .then(setData)
      .catch(setError)
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  if (loading && !data) return <Loading label="Loading integration settings" />;
  if (error) return <ErrorState error={error} retry={load} />;
  if (!data) return <Empty title="No settings returned" />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-100">Integration Settings</h1>
        <p className="text-sm text-slate-500">
          Connection state for each source. Credentials are never shown here, and no request is sent to Atlassian from this screen.
        </p>
      </div>

      <section aria-label="Connection status" className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-300">Atlassian connections</h2>
        <StatusRow
          label="Jira Cloud"
          configured={data.integrations.jira.configured}
          connected={false}
          verified={false}
          note={data.integrations.jira.note}
        />
        <StatusRow
          label="Confluence Cloud"
          configured={data.integrations.confluence.configured}
          connected={false}
          verified={false}
          note={`${data.integrations.confluence.note} Approval label: ${data.integrations.confluence.approvalLabel ?? "not configured"}.`}
        />
      </section>

      <section aria-label="Demo mode" className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-5">
        <h2 className="text-sm font-semibold text-amber-200">Synthetic demo</h2>
        <p className="mt-2 text-sm text-slate-300">
          The active dataset is <span className="font-semibold text-amber-200">{data.dataset}</span>. It is a fictional organisation.
          Approved actions change only this local dataset and are never real Jira operations.
        </p>
        <p className="mt-2 text-xs text-slate-500">
          Reset the demo from the command line (<code>POST /api/demo/reset</code>, development only) to restore the original dataset.
        </p>
      </section>

      <section
        aria-label="Connection requirements"
        className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 text-sm text-slate-400"
      >
        <h2 className="mb-2 text-sm font-semibold text-slate-300">To connect a real site</h2>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Create an API token for a dedicated bot account. Store it in an environment variable, never in source control.</li>
          <li>Grant the bot read access only to the projects and spaces you want analysed.</li>
          <li>
            Run the verification command from the Windows setup guide. Until it succeeds, this screen will continue to show "verified: no".
          </li>
        </ol>
      </section>
    </div>
  );
}
