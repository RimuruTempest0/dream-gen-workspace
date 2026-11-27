import { test, expect } from "@playwright/test";
import {
  isVideoTrialBlocked,
  shouldShowLicenseBadgeTooltip,
  videoTrialPercent,
  type LicenseStatus,
} from "../src/licenseHelpers";

const baseLicense = (
  overrides: Partial<LicenseStatus> = {},
): LicenseStatus => ({
  mode: "trial",
  trialLimit: 20,
  trialUsed: 0,
  trialPending: 0,
  trialRemaining: 20,
  hasVideoLine: true,
  videoTrialLimit: 2,
  videoTrialUsed: 0,
  videoTrialPending: 0,
  videoTrialRemaining: 2,
  ...overrides,
});

test("isVideoTrialBlocked enforces 0 limit and remaining clips only in trial mode", () => {
  expect(isVideoTrialBlocked(undefined, 1)).toBe(false);
  expect(
    isVideoTrialBlocked(
      baseLicense({
        mode: "active",
        videoTrialLimit: 0,
        videoTrialRemaining: 0,
      }),
      5,
    ),
  ).toBe(false);
  expect(
    isVideoTrialBlocked(
      baseLicense({ videoTrialLimit: 0, videoTrialRemaining: 0 }),
      1,
    ),
  ).toBe(true);
  expect(isVideoTrialBlocked(baseLicense({ videoTrialRemaining: 2 }), 2)).toBe(
    false,
  );
  expect(isVideoTrialBlocked(baseLicense({ videoTrialRemaining: 1 }), 2)).toBe(
    true,
  );
});

test("videoTrialPercent computes bounded percentage", () => {
  expect(videoTrialPercent(baseLicense({ videoTrialLimit: 0 }))).toBe(0);
  expect(
    videoTrialPercent(
      baseLicense({
        videoTrialLimit: 4,
        videoTrialUsed: 1,
        videoTrialPending: 1,
      }),
    ),
  ).toBe(50);
  expect(
    videoTrialPercent(
      baseLicense({
        videoTrialLimit: 2,
        videoTrialUsed: 3,
        videoTrialPending: 0,
      }),
    ),
  ).toBe(100);
});

test("shouldShowLicenseBadgeTooltip enables tooltip in expanded sidebar when video trial is present", () => {
  expect(
    shouldShowLicenseBadgeTooltip(false, baseLicense({ hasVideoLine: false })),
  ).toBe(false);
  expect(
    shouldShowLicenseBadgeTooltip(true, baseLicense({ hasVideoLine: false })),
  ).toBe(true);
  expect(
    shouldShowLicenseBadgeTooltip(false, baseLicense({ hasVideoLine: true })),
  ).toBe(true);
  expect(
    shouldShowLicenseBadgeTooltip(
      false,
      baseLicense({ mode: "active", hasVideoLine: true }),
    ),
  ).toBe(false);
});
