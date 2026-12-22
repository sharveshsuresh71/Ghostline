import { NavLink, Outlet } from "react-router-dom";
import { DEV_USERS, currentUser } from "../lib/api";
import { useState } from "react";

const NAV = [
  { to: "/", label: "Command Center" },
  { to: "/findings", label: "Findings" },
  { to: "/map", label: "Reality Map" },
  { to: "/approvals", label: "Approvals" },
  { to: "/audit", label: "Audit" },
  { to: "/settings", label: "Integrations" },
  { to: "/detectors", label: "Detectors" },
];

export function Layout() {
  const [user, setUser] = useState(currentUser());
  return (
    <div className="min-h-screen">
      <div
        role="note"
        className="border-b border-amber-700/50 bg-amber-950/60 px-4 py-2 text-center text-xs font-medium tracking-wide text-amber-200"
      >
        SYNTHETIC DEMO DATA · no Atlassian site is connected · actions execute only in this local demo
      </div>
      <header className="border-b border-slate-800 bg-slate-900 px-4 py-4">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="live-dot" aria-hidden="true" />
            <span className="text-[17px] font-semibold tracking-tight text-slate-100">GHOSTLINE</span>
            <span className="chip">organizational intelligence</span>
          </div>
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
        </div>
        <nav aria-label="Main" className="mx-auto mt-3 flex max-w-7xl gap-1 overflow-x-auto">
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
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
