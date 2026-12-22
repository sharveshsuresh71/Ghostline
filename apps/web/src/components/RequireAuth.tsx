import { useSyncExternalStore, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { authMode, currentSession, subscribe } from "../lib/auth";

/** Protects every app route in production sign-in mode. Dev mode keeps the demo identity header. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const location = useLocation();
  const session = useSyncExternalStore(subscribe, currentSession, () => null);
  if (authMode() === "dev") return <>{children}</>;
  if (!session) {
    const reason = sessionStorage.getItem("ghostline.lastReason") === "expired" ? "expired" : "signed-out";
    return <Navigate to={`/sign-in?reason=${reason}`} replace state={{ from: location.pathname }} />;
  }
  return <>{children}</>;
}
