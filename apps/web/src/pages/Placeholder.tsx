import { Empty } from "../components/States";

/** Shown for unknown routes inside the signed-in shell. */
export function NotFound() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-slate-100">Page not found</h1>
      <Empty title="No screen exists at this address">
        Use the navigation to open the Command Center, Findings, Reality Map, Approvals, Audit, Settings or Detectors.
      </Empty>
    </div>
  );
}
