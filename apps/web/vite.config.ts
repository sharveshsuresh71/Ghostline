import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The API runs on 127.0.0.1:4000 in development. The browser only ever talks to the Vite origin.
export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, proxy: { "/api": { target: "http://127.0.0.1:4000", changeOrigin: false } } },
  preview: { host: "127.0.0.1", port: 5173, proxy: { "/api": { target: "http://127.0.0.1:4000" } } },
});
