import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  // One app at a time, as for the user: seien runs as a single instance, and its windows are topmost
  // and open at the same place. On Windows, two of them on one desktop stopped each other's frames.
  workers: 1,
  reporter: "list",
});
