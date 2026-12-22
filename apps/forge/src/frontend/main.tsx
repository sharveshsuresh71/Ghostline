// Forge Custom UI for the Jira project page. Data comes only from resolvers, through the Forge bridge.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@forge/bridge";

interface Overview {
  dataset: string;
  findingsTotal: number;
  findingsBySeverity: Record<string, number>;
  findingsByDetector: Record<string, number>;
}
interface Item {
  id: string;
  ruleId: string;
  severity: string;
  status: string;
  summary: string;
}

function Page() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [projectKey, setProjectKey] = useState("REL");
  const [message, setMessage] = useState<string | null>(null);

  const refresh = () => {
    invoke<Overview>("overview")
      .then(setOverview)
      .catch((e: unknown) => setMessage(String(e)));
    invoke<{ items: Item[] }>("listFindings")
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setMessage(String(e)));
  };
  useEffect(refresh, []);

  const scan = async () => {
    setMessage("Scanning…");
    try {
      const r = await invoke<{ stored: number }>("scanProject", { projectKey });
      setMessage(`Stored ${r.stored} finding(s) for ${projectKey}.`);
      refresh();
    } catch (e) {
      setMessage(`Scan failed: ${String(e)}`);
    }
  };

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 16, maxWidth: 960 }}>
      <h1 style={{ fontSize: 20 }}>GHOSTLINE</h1>
      <p style={{ color: "#555" }}>Organizational reality gaps for this Jira site. Read-only in this release.</p>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <label>
          Project key <input value={projectKey} onChange={(e) => setProjectKey(e.target.value.toUpperCase())} maxLength={32} />
        </label>
        <button onClick={scan}>Scan project</button>
      </div>
      {message && <p role="status">{message}</p>}
      {overview && (
        <section aria-label="Overview">
          <p>
            Findings: <strong>{overview.findingsTotal}</strong>
          </p>
          <p>
            By detector:{" "}
            {Object.entries(overview.findingsByDetector)
              .map(([k, v]) => `${k} ${v}`)
              .join(" · ") || "none yet"}
          </p>
        </section>
      )}
      <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 12 }}>
        <thead>
          <tr>
            <th align="left">Rule</th>
            <th align="left">Severity</th>
            <th align="left">Status</th>
            <th align="left">Finding</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id} style={{ borderTop: "1px solid #ddd" }}>
              <td>{i.ruleId}</td>
              <td>{i.severity}</td>
              <td>{i.status}</td>
              <td>{i.summary}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length === 0 && <p style={{ color: "#555" }}>No findings yet. Scan a project to populate this page.</p>}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Page />);
