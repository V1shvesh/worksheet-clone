import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  // Pre-bundle the harness's deps up front; otherwise Vite discovers them mid-test and reloads.
  optimizeDeps: { entries: ["index.html", "e2e/harness/*.html"] },
  server: {
    port: 5173,
    // Keep the browser's Host header (changeOrigin: false): the server refuses writes and
    // WebSocket upgrades whose Origin host differs from Host. Vite's string shorthand
    // ("/api": "http://…") turns changeOrigin on, which made every dev write a 403.
    proxy: {
      "/api": { target: "http://localhost:3000", changeOrigin: false },
      "/collab": { target: "ws://localhost:3000", ws: true, changeOrigin: false },
    },
  },
  test: {
    environment: "jsdom",
    globals: false,
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
