import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { CommandCenter } from "./pages/CommandCenter";
import { NotYetBuilt } from "./pages/Placeholder";
import { Findings } from "./pages/Findings";
import { Investigation } from "./pages/Investigation";
import { RealityMap } from "./pages/RealityMap";
import { Approvals } from "./pages/Approvals";
import { Audit } from "./pages/Audit";
import { Settings } from "./pages/Settings";
import { Detectors } from "./pages/Detectors";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<CommandCenter />} />
          <Route path="findings" element={<Findings />} />
          <Route path="findings/:id" element={<Investigation />} />
          <Route path="map" element={<RealityMap />} />
          <Route path="approvals" element={<Approvals />} />
          <Route path="audit" element={<Audit />} />
          <Route path="settings" element={<Settings />} />
          <Route path="detectors" element={<Detectors />} />
          <Route path="*" element={<NotYetBuilt name="Not found" />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
