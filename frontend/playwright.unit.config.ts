import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  testMatch: [
    "**/*-pure.spec.ts",
    "canvas-geometry.spec.ts",
    "canvas-next-step.spec.ts",
    "canvas-saver.spec.ts",
    "canvas-script.spec.ts",
    "canvas-tips.spec.ts",
    "canvas-tour.spec.ts",
  ],
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
});
