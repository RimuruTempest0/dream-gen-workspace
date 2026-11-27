export type LicenseStatus = {
  mode: "developer" | "trial" | "active" | "expired" | "invalid" | "mismatch";
  softwareID?: string;
  customer?: string;
  trialLimit: number;
  trialUsed: number;
  trialPending: number;
  trialRemaining: number;
  upstreamRemaining?: string;
  hasVideoLine?: boolean;
  videoTrialLimit: number;
  videoTrialUsed: number;
  videoTrialPending: number;
  videoTrialRemaining: number;
  videoUpstreamRemaining?: string;
  activatedAt?: string;
  message?: string;
  /** When the licence ends (none: never); daysLeft only in its last 7 days. */
  expiresAt?: string;
  daysLeft?: number;
  activated?: boolean;
  /** The mass-market program running as the hosted edition (托管版). */
  hosted?: boolean;
  /** The mass-market program in the open edition: a licence file makes it hosted. */
  canImport?: boolean;
};

/** Returns true when a trial license blocks generating `clips` video clips. */
export function isVideoTrialBlocked(
  l: LicenseStatus | undefined,
  clips: number,
): boolean {
  if (!l || l.mode !== "trial") return false;
  return l.videoTrialLimit === 0 || clips > l.videoTrialRemaining;
}

/** Progress percentage (0-100) for the video trial progress bar. */
export function videoTrialPercent(l: LicenseStatus): number {
  if (!l.videoTrialLimit) return 0;
  return Math.min(
    100,
    Math.round(
      ((l.videoTrialUsed + l.videoTrialPending) / l.videoTrialLimit) * 100,
    ),
  );
}

/** Returns true when the sidebar LicenseBadge should show a hover tooltip. */
export function shouldShowLicenseBadgeTooltip(
  collapsed: boolean | undefined,
  l: LicenseStatus,
): boolean {
  return !!collapsed || (l.mode === "trial" && !!l.hasVideoLine);
}
