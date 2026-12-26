import { readFileSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const tsconfig = JSON.parse(
  readFileSync(new URL("./tsconfig.unit.json", import.meta.url), "utf8"),
) as { include?: string[] };

const testMatch = (tsconfig.include ?? [])
  .filter((entry) => entry.startsWith("tests/"))
  .map((entry) => entry.slice("tests/".length));

export default defineConfig({
  testDir: "tests",
  testMatch,
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
});
