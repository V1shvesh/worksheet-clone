// @vitest-environment node
// (Loading vite.config pulls in esbuild, which rejects jsdom's TextEncoder.)
import { describe, expect, it } from "vitest";
import config from "../vite.config";

// The server refuses writes and WebSocket upgrades whose Origin host differs from Host
// (CSRF defence). The dev proxy must forward the browser's Host unchanged, or every write
// made through `pnpm dev` is a 403 (Vite's "/api": "http://…" shorthand rewrites Host).
describe("dev proxy", () => {
  it("keeps the browser's Host header for REST and the collab socket", () => {
    const proxy = config.server?.proxy ?? {};
    for (const route of ["/api", "/collab"]) {
      const entry = proxy[route];
      expect(typeof entry, `${route} must use the object form`).toBe("object");
      expect((entry as { changeOrigin?: boolean }).changeOrigin).toBe(false);
    }
  });
});
