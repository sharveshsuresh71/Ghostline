import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Builds the Forge Custom UI into src/frontend/build, the path declared in manifest.yml.
export default defineConfig({
  root: "src/frontend",
  base: "./",
  plugins: [react()],
  build: { outDir: "build", emptyOutDir: true },
});
