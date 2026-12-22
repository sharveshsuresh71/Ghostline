import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { completeSignIn, currentSession } from "../lib/auth";
import { oidcSettings } from "../lib/oidc-config";

export function AuthCallback() {
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const { config } = oidcSettings();
    if (!config) {
      setError("Sign-in is not configured for this build.");
      return;
    }
    completeSignIn(config, window.location.search)
      .then(() => setDone(true))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Sign-in failed"));
  }, []);

  if (done && currentSession()) return <Navigate to="/" replace />;

  return (
    <div className="mx-auto mt-16 max-w-md">
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-8 shadow-card" aria-label="Completing sign-in">
        {error ? (
          <>
            <h1 className="text-xl font-semibold text-slate-100">Sign-in did not complete</h1>
            <p role="alert" className="mt-2 text-sm text-red-700">
              {error}
            </p>
            <Link to="/sign-in" className="mt-4 inline-block text-sm font-medium text-sky-300 hover:underline">
              Try again
            </Link>
          </>
        ) : (
          <p role="status" className="text-sm text-slate-500">
            Completing sign-in…
          </p>
        )}
      </section>
    </div>
  );
}
