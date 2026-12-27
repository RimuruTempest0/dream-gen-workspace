import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
export default defineConfig({
  testDir: "tests",
  // The QA window at 100% and at one size, on any display.
  globalSetup: "./tests/desktop-screen.ts",
  workers: 1,
  // One failure stops a run; PW_MAX_FAILURES=0 lets an integration run go on and
  // list them all.
  maxFailures: Number(process.env.PW_MAX_FAILURES ?? 1),
  fullyParallel: false,
  timeout: 45000,
  use: { trace: "retain-on-failure" },
  reporter: [
    ["list"],
    [
      "json",
      {
        outputFile: fileURLToPath(
          new URL("../docs/ui-test-results.json", import.meta.url),
        ),
      },
    ],
  ],
});
