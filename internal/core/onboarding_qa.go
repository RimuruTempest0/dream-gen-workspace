//go:build desktopqa

package core

// SetTestOnboarding puts the 新手指引 state in a known place for desktop QA:
// mode is first, auto-off, on or off (the manual off), starts the counted starts, seen the one-time tips
// that have already appeared. ("first", 0, nil) is a fresh data directory.
func (s *Service) SetTestOnboarding(mode string, starts int, seen []string) (OnboardingState, error) {
	if !validOnboardingMode(mode) {
		return OnboardingState{}, s.fail("app.onboardingModeInvalid")
	}
	for _, id := range seen {
		if !validOnboardingTip(id) {
			return OnboardingState{}, s.fail("app.onboardingTipInvalid")
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveOnboarding(onboardingRecord{Mode: mode, Starts: max(starts, 0), Seen: seen})
}
