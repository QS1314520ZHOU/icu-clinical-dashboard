import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, ".") },
  },
  test: { include: ["tests/**/*.test.ts"], env: { ALERT_STORE_PATH: "data/test-alerts.json", MONGODB_URI: "" } },
});
