package core

import "slices"

// ---- 新手指引 (0.9.6) --------------------------------------------------------
//
// The 新手指引 (the walk-through on an empty canvas) and the one-time tips are a
// local preference like the appearance, kept in the data directory. Every rule
// is decided here; the frontend only asks "should it show now".
//
// The state is one of four modes:
//   - first (首次使用): the guide shows and every start counts once, also one
//     that is skipped; the third start, or one walk to the end, turns it into
//     auto-off.
//   - auto-off (自动关): the guide turned itself off. Only the guide stops; each
//     tip that has not appeared yet still appears once.
//   - on (手动开): the customer switched it on in the settings; it shows every
//     time, nothing is counted, and finishing does not turn it off.
//   - off (手动关): the customer switched it off in the settings; neither the
//     guide nor any tip shows. A row saved as plain "off" before auto-off had
//     its own mode reads as this one.
//
// The switch in the settings shows "off" for both kinds of off.
//
// A data directory with nothing saved, new or from 0.9.5, is "first, 0 starts",
// so nothing is written until the customer does something (a preference write
// would also make the data directory look used before NewService has decided).
// Each one-time tip has a "has appeared" record; turning the switch on clears
// them so each comes once more.

const onboardingPrefKey = "onboarding"

const (
	OnboardingFirst   = "first"
	OnboardingAutoOff = "auto-off"
	OnboardingOn      = "on"
	// OnboardingOff is the manual off.
	OnboardingOff = "off"
)

// The one-time tips. The first appears when the first card lands on the canvas,
// the second the first time the empty background is dragged with 3 or more
// cards on the canvas.
const (
	OnboardingTipFirstCard = "first-card"
	OnboardingTipBoxSelect = "box-select"
)

// onboardingTips lists every tip, in the order they are reported pending.
var onboardingTips = []string{OnboardingTipFirstCard, OnboardingTipBoxSelect}

// onboardingMaxStarts is how many starts a first-use data directory gets.
const onboardingMaxStarts = 3

// onboardingRecord is what is saved.
type onboardingRecord struct {
	Mode   string   `json:"mode"`
	Starts int      `json:"starts"`
	Seen   []string `json:"seen"`
}

// OnboardingState is what the frontend asks for: whether to show the guide now
// and which tips have not appeared yet.
type OnboardingState struct {
	// Mode is first, auto-off, on or off (the manual off).
	Mode string `json:"mode"`
	// Starts is how many guide starts were counted (first-use only).
	Starts int `json:"starts"`
	// Show says the guide belongs on an empty canvas now (first or on).
	Show bool `json:"show"`
	// PendingTips are the tips that may still appear; none after the manual off.
	PendingTips []string `json:"pendingTips"`
}

func validOnboardingMode(m string) bool {
	return m == OnboardingFirst || m == OnboardingAutoOff || m == OnboardingOn || m == OnboardingOff
}

func validOnboardingTip(id string) bool { return slices.Contains(onboardingTips, id) }

func (r onboardingRecord) state() OnboardingState {
	st := OnboardingState{Mode: r.Mode, Starts: r.Starts, Show: r.Mode == OnboardingFirst || r.Mode == OnboardingOn, PendingTips: []string{}}
	if r.Mode == OnboardingOff {
		return st
	}
	for _, id := range onboardingTips {
		if !slices.Contains(r.Seen, id) {
			st.PendingTips = append(st.PendingTips, id)
		}
	}
	return st
}

// loadOnboarding reads the saved record; nothing saved, or something unusable,
// is first use with 0 starts. The caller holds s.mu.
func (s *Service) loadOnboarding() onboardingRecord {
	var r onboardingRecord
	if s.store.Get("preferences", onboardingPrefKey, &r) != nil || !validOnboardingMode(r.Mode) {
		return onboardingRecord{Mode: OnboardingFirst}
	}
	if r.Starts < 0 {
		r.Starts = 0
	}
	return r
}

func (s *Service) saveOnboarding(r onboardingRecord) (OnboardingState, error) {
	if e := s.store.Put("preferences", onboardingPrefKey, r); e != nil {
		return OnboardingState{}, e
	}
	return r.state(), nil
}

// OnboardingState tells whether the 新手指引 shows now and which one-time tips
// have not appeared yet.
func (s *Service) OnboardingState() OnboardingState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadOnboarding().state()
}

// RecordOnboardingStart counts one start of the guide (skipping it counts too);
// the third turns it off. Manual on and off do not count.
func (s *Service) RecordOnboardingStart() (OnboardingState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.loadOnboarding()
	if r.Mode != OnboardingFirst {
		return r.state(), nil
	}
	r.Starts++
	if r.Starts >= onboardingMaxStarts {
		r.Mode = OnboardingAutoOff
	}
	return s.saveOnboarding(r)
}

// RecordOnboardingDone records one full walk to the end: first use turns off (by
// itself) at once. Manual on stays on, off stays off.
func (s *Service) RecordOnboardingDone() (OnboardingState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.loadOnboarding()
	if r.Mode != OnboardingFirst {
		return r.state(), nil
	}
	r.Mode = OnboardingAutoOff
	return s.saveOnboarding(r)
}

// SetOnboardingEnabled is the switch in the settings. On means manual on: the
// guide shows every time and the tips are cleared so each appears once more
// (asking for on while already on changes nothing). Off is manual off, which
// also hides the tips, after an automatic off too.
func (s *Service) SetOnboardingEnabled(on bool) (OnboardingState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.loadOnboarding()
	switch {
	case on && r.Mode != OnboardingOn:
		r = onboardingRecord{Mode: OnboardingOn}
	case !on && r.Mode != OnboardingOff:
		r.Mode = OnboardingOff
	default:
		return r.state(), nil
	}
	return s.saveOnboarding(r)
}

// MarkOnboardingTip records that a one-time tip has appeared.
func (s *Service) MarkOnboardingTip(id string) (OnboardingState, error) {
	if !validOnboardingTip(id) {
		return OnboardingState{}, s.fail("app.onboardingTipInvalid")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.loadOnboarding()
	if slices.Contains(r.Seen, id) {
		return r.state(), nil
	}
	r.Seen = append(r.Seen, id)
	return s.saveOnboarding(r)
}
