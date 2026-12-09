import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The release-version script has its own node:assert runner.
    include: ["src/**/*.test.ts"],
  },
});
