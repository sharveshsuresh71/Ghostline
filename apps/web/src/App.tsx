import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { CommandCenter } from "./pages/CommandCenter";
import { NotFound } from "./pages/Placeholder";
import { Findings } from "./pages/Findings";
import { Investigation } from "./pages/Investigation";
import { RealityMap } from "./pages/RealityMap";
import { Approvals } from "./pages/Approvals";
import { Audit } from "./pages/Audit";
import { Settings } from "./pages/Settings";
import { Detectors } from "./pages/Detectors";
import { SignIn } from "./pages/SignIn";
import { AuthCallback } from "./pages/AuthCallback";
import { RequireAuth } from "./components/RequireAuth";
import { ClerkSignInPage, ClerkSignUpPage } from "./pages/ClerkAuthPages";
import { clerkEnabled } from "./lib/auth";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="sign-in/*" element={clerkEnabled() ? <ClerkSignInPage /> : <SignIn />} />
        <Route path="sign-up/*" element={clerkEnabled() ? <ClerkSignUpPage /> : <Navigate to="/sign-in" replace />} />
        <Route path="auth/callback" element={<AuthCallback />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route index element={<CommandCenter />} />
          <Route path="findings" element={<Findings />} />
          <Route path="findings/:id" element={<Investigation />} />
          <Route path="map" element={<RealityMap />} />
          <Route path="approvals" element={<Approvals />} />
          <Route path="audit" element={<Audit />} />
          <Route path="settings" element={<Settings />} />
          <Route path="detectors" element={<Detectors />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
