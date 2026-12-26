package core

import (
	"path/filepath"
	"slices"
	"testing"
)

func newOnboardingService(t *testing.T) (*Service, string) {
	t.Helper()
	root := filepath.Join(t.TempDir(), "data")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	return s, root
}

func restartOnboarding(t *testing.T, s *Service, root string) *Service {
	t.Helper()
	s.Dispose()
	next, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	return next
}

func allTips() []string { return []string{OnboardingTipFirstCard, OnboardingTipBoxSelect} }

// onboarding(t)(s.Something()) fails the test on an error and returns the state.
func onboarding(t *testing.T) func(OnboardingState, error) OnboardingState {
	return func(st OnboardingState, e error) OnboardingState {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
		return st
	}
}

// A new data directory starts on 首次使用 with 0 starts: the guide shows and
// every tip is still to come.
func TestOnboardingStartsOnFirstUseWithNothingCounted(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	st := s.OnboardingState()
	if st.Mode != OnboardingFirst || st.Starts != 0 || !st.Show || !slices.Equal(st.PendingTips, allTips()) {
		t.Fatalf("%+v", st)
	}
}

// A data directory from 0.9.5 (it already holds objects) starts the same way.
func TestOnboardingUpgradeStartsOnFirstUse(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	st, e := Open(root)
	if e != nil {
		t.Fatal(e)
	}
	if e = st.Put("preferences", interfaceLanguagePrefKey, "zh-CN"); e != nil {
		t.Fatal(e)
	}
	if e = st.Put("preferences", appearancePrefKey, AppearanceDark); e != nil {
		t.Fatal(e)
	}
	st.Close()
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Dispose()
	got := s.OnboardingState()
	if got.Mode != OnboardingFirst || got.Starts != 0 || !got.Show {
		t.Fatalf("%+v", got)
	}
}

// Every start counts once, also one that is skipped; the third turns it off.
func TestOnboardingTurnsOffAfterThreeStarts(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	st := onboarding(t)(s.RecordOnboardingStart())
	if st.Mode != OnboardingFirst || st.Starts != 1 || !st.Show {
		t.Fatalf("after one start %+v", st)
	}
	st = onboarding(t)(s.RecordOnboardingStart())
	if st.Mode != OnboardingFirst || st.Starts != 2 || !st.Show {
		t.Fatalf("after two starts %+v", st)
	}
	st = onboarding(t)(s.RecordOnboardingStart())
	if st.Mode != OnboardingAutoOff || st.Show || !slices.Equal(st.PendingTips, allTips()) {
		t.Fatalf("after three starts %+v", st)
	}
	// Once off by itself, more starts change nothing.
	st = onboarding(t)(s.RecordOnboardingStart())
	if st.Mode != OnboardingAutoOff || st.Show || st.Starts != 3 {
		t.Fatalf("a start while off %+v", st)
	}
}

// Walking through to the end turns it off at once.
func TestOnboardingFinishingTurnsItOff(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	onboarding(t)(s.RecordOnboardingStart())
	st := onboarding(t)(s.RecordOnboardingDone())
	if st.Mode != OnboardingAutoOff || st.Show || !slices.Equal(st.PendingTips, allTips()) {
		t.Fatalf("%+v", st)
	}
}

// Turning off by itself stops only the guide: a tip that has not appeared yet
// still comes once, and one that has appeared does not come again.
func TestOnboardingAutoOffKeepsUnseenTips(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	st := onboarding(t)(s.RecordOnboardingDone())
	if st.Mode != OnboardingAutoOff || st.Show || !slices.Equal(st.PendingTips, []string{OnboardingTipBoxSelect}) {
		t.Fatalf("%+v", st)
	}
	st = onboarding(t)(s.MarkOnboardingTip(OnboardingTipBoxSelect))
	if st.Mode != OnboardingAutoOff || len(st.PendingTips) != 0 {
		t.Fatalf("%+v", st)
	}
}

// Only the manual off hides the tips as well; it does so also after an
// automatic off.
func TestOnboardingManualOffAfterAutoOffHidesTips(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	onboarding(t)(s.RecordOnboardingDone())
	st := onboarding(t)(s.SetOnboardingEnabled(false))
	if st.Mode != OnboardingOff || st.Show || len(st.PendingTips) != 0 {
		t.Fatalf("%+v", st)
	}
}

// A row saved as plain "off" (before the automatic off had its own mode) reads
// as the manual off: no guide, no tips.
func TestOnboardingOldOffRowReadsAsManualOff(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	st, e := Open(root)
	if e != nil {
		t.Fatal(e)
	}
	if e = st.Put("preferences", onboardingPrefKey, onboardingRecord{Mode: "off", Starts: 3}); e != nil {
		t.Fatal(e)
	}
	st.Close()
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Dispose()
	got := s.OnboardingState()
	if got.Mode != OnboardingOff || got.Show || len(got.PendingTips) != 0 {
		t.Fatalf("%+v", got)
	}
}

// 手动开: shown every time, nothing is counted, finishing does not turn it off.
func TestOnboardingManualOnAlwaysShowsAndDoesNotCount(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	st := onboarding(t)(s.SetOnboardingEnabled(true))
	if st.Mode != OnboardingOn || !st.Show {
		t.Fatalf("%+v", st)
	}
	for i := 0; i < 5; i++ {
		st = onboarding(t)(s.RecordOnboardingStart())
	}
	if st.Mode != OnboardingOn || st.Starts != 0 || !st.Show {
		t.Fatalf("starts counted while manual on: %+v", st)
	}
	st = onboarding(t)(s.RecordOnboardingDone())
	if st.Mode != OnboardingOn || !st.Show {
		t.Fatalf("finishing turned a manual on off: %+v", st)
	}
}

// Turning it on after it went off by itself shows it again.
func TestOnboardingManualOnAfterAutoOff(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	onboarding(t)(s.RecordOnboardingDone())
	if s.OnboardingState().Show {
		t.Fatal("still showing")
	}
	st := onboarding(t)(s.SetOnboardingEnabled(true))
	if st.Mode != OnboardingOn || !st.Show || !slices.Equal(st.PendingTips, allTips()) {
		t.Fatalf("%+v", st)
	}
}

// Turning the switch on clears what the tips remember, so each comes once more.
func TestOnboardingManualOnClearsSeenTips(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	st := onboarding(t)(s.MarkOnboardingTip(OnboardingTipBoxSelect))
	if len(st.PendingTips) != 0 {
		t.Fatalf("%+v", st)
	}
	st = onboarding(t)(s.SetOnboardingEnabled(true))
	if !slices.Equal(st.PendingTips, allTips()) {
		t.Fatalf("%+v", st)
	}
	// Marked again while on: remembered, and asking to turn it on again does
	// not wipe that (nothing was switched).
	onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	st = onboarding(t)(s.SetOnboardingEnabled(true))
	if !slices.Equal(st.PendingTips, []string{OnboardingTipBoxSelect}) {
		t.Fatalf("%+v", st)
	}
	// Off then on is a new turn-on.
	onboarding(t)(s.SetOnboardingEnabled(false))
	st = onboarding(t)(s.SetOnboardingEnabled(true))
	if !slices.Equal(st.PendingTips, allTips()) {
		t.Fatalf("%+v", st)
	}
}

// 手动关: neither the guide nor any tip shows, and counting stops.
func TestOnboardingManualOffHidesGuideAndTips(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	st := onboarding(t)(s.SetOnboardingEnabled(false))
	if st.Mode != OnboardingOff || st.Show || len(st.PendingTips) != 0 {
		t.Fatalf("%+v", st)
	}
	st = onboarding(t)(s.RecordOnboardingStart())
	if st.Show || st.Starts != 0 {
		t.Fatalf("a start counted while off: %+v", st)
	}
}

// A tip is marked once and is then no longer pending; an unknown tip is refused.
func TestOnboardingTipsAreMarkedOnce(t *testing.T) {
	s, _ := newOnboardingService(t)
	defer s.Dispose()
	st := onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	if !slices.Equal(st.PendingTips, []string{OnboardingTipBoxSelect}) {
		t.Fatalf("%+v", st)
	}
	st = onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	if !slices.Equal(st.PendingTips, []string{OnboardingTipBoxSelect}) {
		t.Fatalf("marking twice %+v", st)
	}
	if _, e := s.MarkOnboardingTip("no-such-tip"); e == nil {
		t.Fatal("an unknown tip was accepted")
	}
}

// The state is kept across restarts: counts, mode and seen tips.
func TestOnboardingIsKeptAcrossRestarts(t *testing.T) {
	s, root := newOnboardingService(t)
	defer func() { s.Dispose() }()
	onboarding(t)(s.RecordOnboardingStart())
	onboarding(t)(s.RecordOnboardingStart())
	onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	s = restartOnboarding(t, s, root)
	st := s.OnboardingState()
	if st.Mode != OnboardingFirst || st.Starts != 2 || !slices.Equal(st.PendingTips, []string{OnboardingTipBoxSelect}) {
		t.Fatalf("after restart %+v", st)
	}
	onboarding(t)(s.SetOnboardingEnabled(true))
	s = restartOnboarding(t, s, root)
	if st = s.OnboardingState(); st.Mode != OnboardingOn || !st.Show {
		t.Fatalf("manual on after restart %+v", st)
	}
	onboarding(t)(s.SetOnboardingEnabled(false))
	s = restartOnboarding(t, s, root)
	if st = s.OnboardingState(); st.Mode != OnboardingOff || st.Show {
		t.Fatalf("off after restart %+v", st)
	}
}

// The automatic off is kept apart from the manual one across a restart: the
// tips that have not appeared are still to come.
func TestOnboardingAutoOffIsKeptAcrossRestarts(t *testing.T) {
	s, root := newOnboardingService(t)
	defer func() { s.Dispose() }()
	onboarding(t)(s.MarkOnboardingTip(OnboardingTipFirstCard))
	onboarding(t)(s.RecordOnboardingDone())
	s = restartOnboarding(t, s, root)
	st := s.OnboardingState()
	if st.Mode != OnboardingAutoOff || st.Show || !slices.Equal(st.PendingTips, []string{OnboardingTipBoxSelect}) {
		t.Fatalf("auto off after restart %+v", st)
	}
}
