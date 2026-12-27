//go:build desktopqa

package main

import (
	"encoding/base64"
	"errors"
	"imageworkbench/internal/core"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

// Isolate desktop test files without deleting data or exposing a reset API in shipping builds.
// The fresh data directory starts as on a Chinese Windows.
func (a *App) ResetDesktopQA() error { return a.ResetDesktopQAWithSystemLanguage("zh-CN") }

// ResetDesktopQAWithSystemLanguage is ResetDesktopQA as on a Windows whose UI
// language is tag (for example "ja-JP" or "de-DE"): the first start of the
// fresh data directory picks the interface language from it.
func (a *App) ResetDesktopQAWithSystemLanguage(tag string) error {
	core.SetTestSystemLanguage(tag)
	if filepath.Base(a.configRoot) != "desktop-qa" {
		return errors.New("only for the separate desktop QA instance")
	}
	state, e := a.service.Dashboard()
	if e != nil {
		return e
	}
	if state.Active > 0 {
		return errors.New("test tasks are still running")
	}
	root := filepath.Join(filepath.Dir(a.service.Root()), "qa-data-"+core.NewID())
	next, e := core.NewService(root)
	if e != nil {
		return e
	}
	next.InheritProductBrowser(a.service)
	a.mcp.Stop()
	a.service.Close()
	a.service = next
	a.service.SetAgentExecutable(filepath.Join(a.configRoot, "agent", "claude-code", "claude.exe"))
	// The QA program folder has no customer.dat: developer mode, program folder known.
	core.ForgetTestLicenseKey()
	if e = a.service.LoadLicense(a.configRoot); e != nil {
		return e
	}
	a.startup(a.ctx)
	return nil
}

// SetOnboardingQA puts the 新手指引 state in a known place: mode "first", "auto-off", "on"
// or "off", the counted starts, and the one-time tips that already appeared
// ("first-card", "box-select"). SetOnboardingQA("first", 0, []) is the state of
// a fresh data directory.
func (a *App) SetOnboardingQA(mode string, starts int, seen []string) (core.OnboardingState, error) {
	return a.service.SetTestOnboarding(mode, starts, seen)
}

// SeedTestSuite saves a submitted suite with failed and unknown images, nothing
// generated, and returns its run ID; stopped saves it as interrupted.
func (a *App) SeedTestSuite(stopped bool) (string, error) { return a.service.SeedTestSuite(stopped) }

// StartTestCustomerExpiring is StartTestCustomer with an expiry (RFC 3339).
func (a *App) StartTestCustomerExpiring(imageBase, llmBase string, trialImages int, expiresAt string) (map[string]string, error) {
	if e := a.ResetDesktopQA(); e != nil {
		return nil, e
	}
	dir := filepath.Join(filepath.Dir(a.service.Root()), "qa-customer-"+core.NewID())
	id, code, e := core.WriteTestCustomerExpiring(dir, imageBase, llmBase, trialImages, expiresAt)
	if e != nil {
		return nil, e
	}
	if e = a.service.LoadLicense(dir); e != nil {
		return nil, e
	}
	return map[string]string{"softwareID": id, "code": code}, nil
}

// WriteTestRenewal writes a renewed customer.dat for the QA customer and returns its path.
func (a *App) WriteTestRenewal(expiresAt string) (string, error) {
	dir := filepath.Join(filepath.Dir(a.service.Root()), "qa-renewal-"+core.NewID())
	return filepath.Join(dir, "customer.dat"), core.WriteTestRenewal(dir, expiresAt)
}

// StartTestCustomer switches the QA instance to a fresh data directory running a
// signed test customer package (trial first), and returns its ID and code.
func (a *App) StartTestCustomer(imageBase, llmBase string, trialImages int) (map[string]string, error) {
	if e := a.ResetDesktopQA(); e != nil {
		return nil, e
	}
	dir := filepath.Join(filepath.Dir(a.service.Root()), "qa-customer-"+core.NewID())
	id, code, e := core.WriteTestCustomer(dir, imageBase, llmBase, trialImages)
	if e != nil {
		return nil, e
	}
	if e = a.service.LoadLicense(dir); e != nil {
		return nil, e
	}
	return map[string]string{"softwareID": id, "code": code}, nil
}

// StartTestHosted switches the QA instance to a fresh data directory running the
// mass-market program in an empty program folder (the open edition), and returns
// a signed licence file kept elsewhere, its activation code and the program folder.
func (a *App) StartTestHosted(imageBase, llmBase string, trialImages int) (map[string]string, error) {
	return a.startTestHosted(func(dir string) (string, string, error) {
		return core.WriteTestHosted(dir, imageBase, llmBase, trialImages)
	})
}

// StartTestHostedWithVideo is StartTestHosted with video-1/video-2 lines and a
// per-clip video trial allowance.
func (a *App) StartTestHostedWithVideo(imageBase, llmBase, videoBase string, trialImages, trialVideoClips int) (map[string]string, error) {
	return a.startTestHosted(func(dir string) (string, string, error) {
		return core.WriteTestHostedWithVideo(dir, imageBase, llmBase, videoBase, trialImages, trialVideoClips)
	})
}

func (a *App) startTestHosted(write func(dir string) (string, string, error)) (map[string]string, error) {
	if e := a.ResetDesktopQA(); e != nil {
		return nil, e
	}
	base := filepath.Join(filepath.Dir(a.service.Root()), "qa-customer-"+core.NewID())
	program := filepath.Join(base, "program")
	if e := os.MkdirAll(program, 0o700); e != nil {
		return nil, e
	}
	id, code, e := write(filepath.Join(base, "licence"))
	if e != nil {
		return nil, e
	}
	if e = a.service.LoadLicense(program); e != nil {
		return nil, e
	}
	return map[string]string{"softwareID": id, "code": code, "file": filepath.Join(base, "licence", "customer.dat"), "program": program}, nil
}

// RemoveTestLicenceFile deletes customer.dat from a QA program folder and reads
// the licence again, as closing the program, deleting the file and opening it does.
func (a *App) RemoveTestLicenceFile(program string) error {
	if !strings.HasPrefix(filepath.Base(filepath.Dir(program)), "qa-customer-") {
		return errors.New("only for a desktop QA program folder")
	}
	if e := os.Remove(filepath.Join(program, "customer.dat")); e != nil {
		return e
	}
	return a.service.LoadLicense(program)
}

// StartTestUpdate makes the QA instance offer version 9.9.9 from a local mock and
// returns the signed manifest and package (base64) for the mock to serve; base ""
// switches it off again. The tests never install it.
func (a *App) StartTestUpdate(base string) (map[string]string, error) {
	manifest, pkg, e := a.service.PrepareTestUpdate(base)
	if e != nil {
		return nil, e
	}
	return map[string]string{"manifest": base64.StdEncoding.EncodeToString(manifest), "package": base64.StdEncoding.EncodeToString(pkg)}, nil
}

// The closing handshake with the canvas page, exercised without closing the QA
// program: QACloseProbe makes quit count instead of ending the program and sets
// how long the window waits for the page (milliseconds).
var qaQuits atomic.Int32

func (a *App) QACloseProbe(graceMs int) {
	qaQuits.Store(0)
	a.canvas.grace = time.Duration(graceMs) * time.Millisecond
	a.quitHook = func() { qaQuits.Add(1) }
}

// QACloseAttempt is the window's close button: true means the close was held.
func (a *App) QACloseAttempt() bool { return a.beforeClose(a.ctx) }

// QAQuitCount is how many times the program would have quit since QACloseProbe.
func (a *App) QAQuitCount() int { return int(qaQuits.Load()) }

// QACloseDone puts the real quit back.
func (a *App) QACloseDone() {
	a.quitHook = nil
	a.canvas.grace = 0
	a.canvas.reset()
}

// SetQAVideoTimes shortens the waits of the video queue (milliseconds).
func (a *App) SetQAVideoTimes(firstMs, everyMs, resendMs int) {
	core.SetTestVideoTimes(time.Duration(firstMs)*time.Millisecond, time.Duration(everyMs)*time.Millisecond, time.Duration(resendMs)*time.Millisecond)
}

// SetQAFilmDelay makes every film wait this long (milliseconds, showing its
// progress) before ffmpeg runs, so the progress and the cancel button can be
// looked at: the test clips are so short that a film is over in a moment.
func (a *App) SetQAFilmDelay(ms int) { core.SetTestFilmDelay(time.Duration(ms) * time.Millisecond) }

// SetQANoFFmpeg makes the program report that ffmpeg is missing (or found
// again), so the film card's hint can be checked after a page reload.
func (a *App) SetQANoFFmpeg(missing bool) { core.SetTestNoFFmpeg(missing) }

// StartTestComponent makes the QA instance a program without ffmpeg whose film
// component is a stand-in (see core.PrepareTestComponent): base is the spec's
// local server ("" for a program without an update address). The returned ZIP
// (base64) is what that server serves; program is the folder it installs into.
func (a *App) StartTestComponent(base string) (map[string]string, error) {
	program := filepath.Join(filepath.Dir(a.service.Root()), "qa-component-"+core.NewID())
	zipped, e := a.service.PrepareTestComponent(base, program)
	if e != nil {
		return nil, e
	}
	return map[string]string{"package": base64.StdEncoding.EncodeToString(zipped), "program": program}, nil
}

// StopTestComponent puts the real ffmpeg of the QA instance back.
func (a *App) StopTestComponent() { a.service.ClearTestComponent() }
