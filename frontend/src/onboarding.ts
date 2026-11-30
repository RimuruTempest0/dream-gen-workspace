import { useQuery, useQueryClient } from "@tanstack/react-query";
import { call } from "./api";

// 0.9.6: 新手指引 state. Every rule (first use counts to 3, manual on/off, the
// one-time tips' "has appeared" records) is decided by the Go core and kept in
// the data directory; the frontend only asks "show now?" and reports what the
// customer did. Names say "onboarding" because "guide mode" already means the
// Workbench mood guide.
export type OnboardingMode = "first" | "on" | "off";
/** The one-time tips: the first card lands on the canvas; first drag of the empty background with 3+ cards. */
export type OnboardingTip = "first-card" | "box-select";
export type OnboardingState = {
  mode: OnboardingMode;
  /** Counted guide starts (first use only). */
  starts: number;
  /** The guide belongs on an empty canvas now. */
  show: boolean;
  /** Tips that may still appear (none while the switch is off). */
  pendingTips: OnboardingTip[];
};

export const onboardingKey = ["onboarding"];

/** The saved state and the calls that change it. `state` is undefined until the backend answers. */
export function useOnboarding() {
  const client = useQueryClient();
  const query = useQuery<OnboardingState>({
    queryKey: onboardingKey,
    queryFn: () => call<OnboardingState>("OnboardingState"),
    refetchOnMount: "always",
  });
  const keep = (next: OnboardingState) => {
    client.setQueryData(onboardingKey, next);
    return next;
  };
  return {
    state: query.data,
    /** Counts one start of the guide (skipping it counts too). */
    start: async () =>
      keep(await call<OnboardingState>("RecordOnboardingStart")),
    /** Records one walk to the end. */
    done: async () => keep(await call<OnboardingState>("RecordOnboardingDone")),
    /** The switch in the settings. */
    setEnabled: async (on: boolean) =>
      keep(await call<OnboardingState>("SetOnboardingEnabled", on)),
    /** Records that a one-time tip appeared. */
    markTip: async (tip: OnboardingTip) =>
      keep(await call<OnboardingState>("MarkOnboardingTip", tip)),
  };
}
