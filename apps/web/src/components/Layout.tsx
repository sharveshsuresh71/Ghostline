import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { DEV_USERS, WorkspacesSchema, apiGet, currentUser, selectedWorkspace, setSelectedWorkspace } from "../lib/api";
import { authMode, currentSession, signOut } from "../lib/auth";

const NAV = [
  { to: "/", label: "Command Center" },
  { to: "/findings", label: "Findings" },
  { to: "/map", label: "Reality Map" },
  { to: "/approvals", label: "Approvals" },
  { to: "/audit", label: "Audit" },
  { to: "/settings", label: "Integrations" },
  { to: "/detectors", label: "Detectors" },
];

function WorkspaceSwitcher() {
  const [items, setItems] = useState<{ workspaceId: string; role: string }[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(selectedWorkspace());

  useEffect(() => {
    apiGet("/api/workspaces", WorkspacesSchema)
      .then((r) => {
        setItems(r.items);
        if (r.items.length > 0 && !r.items.some((i) => i.workspaceId === selectedWorkspace())) {
          setSelectedWorkspace(r.items[0]!.workspaceId);
          setSelected(r.items[0]!.workspaceId);
        }
      })
      .catch(() => setFailed(true));
  }, []);

  if (failed) return <span className="text-xs text-red-700">Workspaces unavailable</span>;
  if (!items) return <span className="text-xs text-slate-500">Loading workspaces…</span>;
  if (items.length === 0) return <span className="text-xs text-slate-500">No workspace access</span>;
  const current = items.find((i) => i.workspaceId === selected);
  return (
    <label className="flex items-center gap-2 text-xs text-slate-500">
      Workspace
      <select
        aria-label="Workspace"
        value={selected}
        onChange={(e) => {
          setSelectedWorkspace(e.target.value);
          setSelected(e.target.value);
          window.location.reload();
        }}
        className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-slate-200"
      >
        {items.map((i) => (
          <option key={i.workspaceId} value={i.workspaceId}>
            {i.workspaceId} · {i.role}
          </option>
        ))}
      </select>
      {current && <span className="sr-only">Role {current.role}</span>}
    </label>
  );
}

export function Layout() {
  const [user, setUser] = useState(currentUser());
  const navigate = useNavigate();
  const dev = authMode() === "dev";
  const session = currentSession();

  return (
    <div className="min-h-screen">
      {dev && (
        <div
          role="note"
          className="border-b border-amber-700/50 bg-amber-950/60 px-4 py-2 text-center text-xs font-medium tracking-wide text-amber-200"
        >
          SYNTHETIC DEMO DATA · local development identity · actions execute only in this local demo
        </div>
      )}
      <header className="px-4">
        <div className="site-header">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="live-dot" aria-hidden="true" />
              <span className="text-[17px] font-semibold tracking-tight text-slate-100">GHOSTLINE</span>
              <span className="chip">organizational intelligence</span>
            </div>
            {dev ? (
              <label className="flex items-center gap-2 text-xs text-slate-500">
                Development identity
                <select
                  aria-label="Development identity"
                  value={user}
                  onChange={(e) => {
                    localStorage.setItem("ghostline.user", e.target.value);
                    setUser(e.target.value);
                    window.location.reload();
                  }}
                  className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500/40"
                >
                  {DEV_USERS.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <WorkspaceSwitcher />
                <span className="text-xs text-slate-500">{session?.subject ? `Signed in as ${session.subject}` : ""}</span>
                <button
                  type="button"
                  onClick={() => {
                    signOut();
                    navigate("/sign-in", { replace: true });
                  }}
                  className="rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-200 hover:bg-chip"
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
          <nav aria-label="Main" className="mt-3 flex max-w-7xl gap-1 overflow-x-auto">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.to === "/"}
                className={({ isActive }) =>
                  `whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm transition-colors ${
                    isActive ? "bg-slate-200 text-slate-950 shadow-card" : "text-slate-500 hover:bg-chip hover:text-slate-200"
                  }`
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
