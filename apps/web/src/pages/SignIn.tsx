import { useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { authMode, beginSignIn, currentSession } from "../lib/auth";
import { oidcSettings } from "../lib/oidc-config";

export function SignIn() {
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mode = authMode();
  const settings = oidcSettings();

  if (mode === "dev") return <Navigate to="/" replace />;
  if (currentSession()) return <Navigate to="/" replace />;

  const expired = params.get("reason") === "expired";
  const unauthorized = params.get("reason") === "unauthorized";

  async function start() {
    if (!settings.config) return;
    setBusy(true);
    setError(null);
    try {
      await beginSignIn(settings.config);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in could not start");
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto mt-16 max-w-md">
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-8 shadow-card" aria-label="Sign in">
        <span className="chip mb-4">Secure workspace access</span>
        <h1 className="text-[30px] font-[520] leading-9 text-slate-100">Sign in to GHOSTLINE</h1>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          Your organization&rsquo;s identity provider verifies who you are. GHOSTLINE never sees your password.
        </p>

        {expired && (
          <p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
            Your session expired. Sign in again to continue.
          </p>
        )}
        {unauthorized && (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            Your account does not have access to this workspace.
          </p>
        )}

        {settings.missing.length > 0 ? (
          <p role="alert" className="mt-6 rounded-lg bg-red-50 p-3 text-sm text-red-800">
            Sign-in is not configured for this build. Missing: {settings.missing.join(", ")}.
          </p>
        ) : (
          <button
            type="button"
            onClick={start}
            disabled={busy}
            className="mt-6 w-full rounded-full bg-sky-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-40"
          >
            {busy ? "Redirecting to your identity provider…" : "Continue with your organization"}
          </button>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
