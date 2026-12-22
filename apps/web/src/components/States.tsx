import type { ReactNode } from "react";
import { ApiError } from "../lib/api";
import { authMode } from "../lib/auth";
import { Link } from "react-router-dom";

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900 p-6 text-slate-400 shadow-card"
    >
      <span className="h-3 w-3 animate-pulse rounded-full bg-sky-500" />
      {label}…
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900 p-8 text-center shadow-card">
      <p className="font-medium text-slate-300">{title}</p>
      {children && <div className="mt-2 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const unauthorized = error instanceof ApiError && error.status === 401;
  const message = error instanceof Error ? error.message : "Unknown error";
  return (
    <div role="alert" className="rounded-lg border border-red-900/70 bg-red-950/40 p-5 text-red-200">
      <p className="font-semibold">{unauthorized ? "Not authorized" : "The request failed"}</p>
      <p className="mt-1 text-sm text-red-300/90">
        {unauthorized ? "Select a development user in the header. Production requires a real identity provider." : message}
      </p>
      {unauthorized && authMode() === "oidc" && (
        <Link
          to="/sign-in?reason=unauthorized"
          className="mt-3 inline-block rounded-md border border-red-800 px-3 py-1 text-sm hover:bg-red-900/40"
        >
          Sign in again
        </Link>
      )}
      {retry && (
        <button onClick={retry} className="mt-3 rounded-md border border-red-800 px-3 py-1 text-sm hover:bg-red-900/40">
          Retry
        </button>
      )}
    </div>
  );
}
