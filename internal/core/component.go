package core

// 成片组件: the ffmpeg a 成片 is joined with, for a program that has none. A
// one-click update cannot bring the ffmpeg folder (docs/adr/0007), so the
// program downloads the component when it is asked to, from the folder of the
// update address it was built with, and internal/ffmpegpack checks it and puts
// it into the program folder. Nothing of a download is run, or even unpacked
// under its own name, before its size and SHA-256 are the expected ones. A
// build without an update address offers no download.

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"imageworkbench/internal/ffmpegpack"
	"imageworkbench/internal/i18n"
)

const (
	componentDownloading = "downloading"
	componentInstalling  = "installing"
	// Who can bring ffmpeg to a program that cannot download it.
	componentFromPackage  = "package"  // 自用本机版: the full package
	componentFromFolder   = "folder"   // 开源版: the ffmpeg folder of the program folder
	componentFromProvider = "provider" // 托管版: 提供方
)

// ComponentStatus is how the film component stands on this computer.
type ComponentStatus struct {
	// Present: there is an ffmpeg to join a film with.
	Present bool `json:"present"`
	// Offer: the program can download the component.
	Offer bool `json:"offer"`
	// From says who can bring it when there is nothing to offer: package, folder or provider.
	From string `json:"from,omitempty"`
	// Size is the download's, in bytes.
	Size int64 `json:"size,omitempty"`
	// Stage is "" (nothing under way), downloading or installing.
	Stage      string `json:"stage,omitempty"`
	Downloaded int64  `json:"downloaded,omitempty"`
	// Error is why the last download did not end in an installed component.
	Error string `json:"error,omitempty"`
}

// componentState is the one download there can be. All fields but workers belong
// to Service.mu.
type componentState struct {
	standIn    *componentStandIn
	stage      string
	downloaded int64
	err        error
	cancel     context.CancelFunc
	// run counts the downloads: one that was cancelled writes nothing any more.
	run     int
	workers sync.WaitGroup
}

// componentStandIn takes the place of the real component in the Go tests and the
// desktop QA (component_qa.go); it is nil in use.
type componentStandIn struct {
	pack ffmpegpack.Component // zero: the pinned one
	// qa replaces the update address by manifest ("": a program without one) and
	// the program folder by dir, and makes IW_FFMPEG not count.
	qa            bool
	manifest, dir string
	// installed, in the tests, runs between the installation and the look for
	// ffmpeg: an antivirus program taking it away.
	installed func()
}

var errComponentAddress = i18n.Fail("component.err.address")

// componentStall is how long a download may bring nothing before it is given up
// (a connection that stays open and says nothing never fails by itself); a slow
// one that moves is not cut. Tests shorten it.
var componentStall = 60 * time.Second

var errComponentStalled = errors.New("component download stalled")

func (s *Service) waitComponent() { s.comp.workers.Wait() }

// componentSourceLocked is where the component comes from ("": nowhere, so it is
// not offered), what it must be and the program folder it goes into.
func (s *Service) componentSourceLocked() (string, ffmpegpack.Component, string) {
	pack, manifest, dir := ffmpegpack.Pinned(), updateManifestURL, s.programDir
	if t := s.comp.standIn; t != nil {
		if t.pack != (ffmpegpack.Component{}) {
			pack = t.pack
		}
		if t.qa {
			manifest, dir = t.manifest, t.dir
		}
	}
	// update.json replaced by the component's file name.
	u, e := url.Parse(manifest)
	if manifest == "" || dir == "" || e != nil || u.Host == "" {
		return "", pack, dir
	}
	return u.ResolveReference(&url.URL{Path: pack.Name}).String(), pack, dir
}

// ffmpegLocked is the ffmpeg to run for the program in programDir, "" when there
// is none (see findFFmpeg).
func (s *Service) ffmpegLocked(programDir string) string {
	if filmTestNoFFmpeg {
		return ""
	}
	if t := s.comp.standIn; t != nil && t.qa {
		p := filepath.Join(t.dir, ffmpegRel)
		if info, e := os.Stat(p); e == nil && info.Mode().IsRegular() {
			return p
		}
		return ""
	}
	return findFFmpeg(programDir)
}

// noFFmpegLocked is why no film can be made without ffmpeg, in the words of the
// reader's edition: only who can get the full package is told to get it.
func (s *Service) noFFmpegLocked() error {
	if address, _, _ := s.componentSourceLocked(); address != "" {
		return s.fail("component.err.needed")
	}
	switch s.componentFromLocked() {
	case componentFromProvider:
		return s.fail("component.err.provider")
	case componentFromFolder:
		return s.fail("component.err.folder")
	}
	return s.fail("film.err.noFFmpeg")
}

func (s *Service) componentFromLocked() string {
	switch {
	case s.hostedLocked():
		return componentFromProvider
	case productLine != "":
		return componentFromFolder
	}
	return componentFromPackage
}

// ComponentStatus says whether the film component is there, and if not whether
// it can be downloaded and how a download stands.
func (s *Service) ComponentStatus() ComponentStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.componentLocked()
}

func (s *Service) componentLocked() ComponentStatus {
	if s.ffmpegLocked(s.programDir) != "" {
		return ComponentStatus{Present: true}
	}
	address, pack, _ := s.componentSourceLocked()
	if address == "" {
		return ComponentStatus{From: s.componentFromLocked()}
	}
	st := ComponentStatus{Offer: true, Size: pack.Size, Stage: s.comp.stage, Downloaded: s.comp.downloaded}
	if s.comp.err != nil {
		st.Error = s.errText(s.comp.err)
	}
	return st
}

// DownloadComponent starts the download of the component and returns at once.
// While one is under way, and when ffmpeg is there already, it changes nothing.
func (s *Service) DownloadComponent() (ComponentStatus, error) {
	s.mu.Lock()
	st := s.componentLocked()
	if st.Present || st.Stage != "" {
		s.mu.Unlock()
		return st, nil
	}
	if !st.Offer {
		e := s.noFFmpegLocked()
		s.mu.Unlock()
		return st, e
	}
	address, pack, dir := s.componentSourceLocked()
	ctx, cancel := context.WithCancel(s.ctx)
	s.comp.run++
	s.comp.stage, s.comp.downloaded, s.comp.err, s.comp.cancel = componentDownloading, 0, nil, cancel
	st = s.componentLocked()
	s.comp.workers.Add(1)
	go s.runComponent(ctx, s.comp.run, s.store, address, pack, dir)
	s.mu.Unlock()
	s.signal()
	return st, nil
}

// CancelComponentDownload gives up the download under way; nothing of it stays.
func (s *Service) CancelComponentDownload() ComponentStatus {
	s.mu.Lock()
	if s.comp.stage != "" {
		s.comp.cancel()
		s.comp.run++
		s.comp.stage, s.comp.downloaded, s.comp.cancel = "", 0, nil
	}
	st := s.componentLocked()
	s.mu.Unlock()
	s.signal()
	return st
}

// setComponent changes what is shown of the download run, unless it was given up.
func (s *Service) setComponent(run int, change func(c *componentState)) {
	s.mu.Lock()
	current := run == s.comp.run
	if current {
		change(&s.comp)
	}
	s.mu.Unlock()
	if current {
		s.signal()
	}
}

func (s *Service) runComponent(ctx context.Context, run int, st *Store, address string, pack ffmpegpack.Component, dir string) {
	defer s.comp.workers.Done()
	_ = st.appendLog("info", "app", "", s.msg("component.log.started"))
	e := s.fetchComponent(ctx, run, address, pack, dir)
	if e == nil {
		e = s.componentTakenAway(dir)
	}
	switch {
	case e == nil:
		_ = st.appendLog("info", "app", "", s.msg("component.log.installed"))
	case errors.Is(e, context.Canceled):
		_ = st.appendLog("info", "app", "", s.msg("component.log.canceled"))
		e = nil
	default:
		_ = st.appendLog("error", "app", "", s.msg("component.log.failed", "error", s.errText(e)))
	}
	s.setComponent(run, func(c *componentState) {
		c.cancel()
		c.stage, c.downloaded, c.err, c.cancel = "", 0, e, nil
	})
}

// componentTakenAway looks, with the lookup the film uses, for the ffmpeg that
// was just installed. An antivirus program may remove it at once; without a
// reason the card would only offer the same download again.
func (s *Service) componentTakenAway(dir string) error {
	s.mu.Lock()
	standIn := s.comp.standIn
	s.mu.Unlock()
	if standIn != nil && standIn.installed != nil {
		standIn.installed()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ffmpegLocked(dir) == "" {
		return i18n.Fail("component.err.removed")
	}
	return nil
}

// fetchComponent downloads the component under the updater's rules (the same
// transport and proxy, never from https down to http, exact size, SHA-256) and
// installs it. Its errors name no address: what a request says about itself
// carries one.
func (s *Service) fetchComponent(ctx context.Context, run int, address string, pack ffmpegpack.Component, dir string) error {
	work := filepath.Join(dir, updateDir)
	if e := os.MkdirAll(work, 0o700); e != nil {
		return componentWriteError(e)
	}
	// The request has a context of its own, which the watch ends; ctx stays the
	// person's 取消 and the program closing.
	answering, giveUp := context.WithCancelCause(ctx)
	defer giveUp(nil)
	limit := componentStall
	watch := time.AfterFunc(limit, func() { giveUp(errComponentStalled) })
	defer watch.Stop()
	stalled := func() error { return i18n.Fail("component.err.stalled", "seconds", int(limit.Seconds())) }
	req, e := http.NewRequestWithContext(answering, "GET", address, nil)
	if e != nil || !secureAddress(req.URL) {
		return errComponentAddress
	}
	resp, e := componentClient().Do(req)
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case e != nil && context.Cause(answering) == errComponentStalled:
		return stalled()
	case errors.Is(e, errComponentAddress):
		return errComponentAddress
	case e != nil:
		return i18n.Fail("component.err.unreachable")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return i18n.Fail("component.err.status", "status", resp.StatusCode)
	}
	if resp.ContentLength >= 0 && resp.ContentLength != pack.Size {
		return ffmpegpack.ErrMismatch
	}
	// Named so that CleanupUpdates removes what a closed program leaves.
	f, e := os.CreateTemp(work, pack.Name+".*.partial")
	if e != nil {
		return componentWriteError(e)
	}
	defer os.Remove(f.Name())
	out := &componentWriter{w: f}
	// The answer is here; from now on every byte puts the limit off again.
	watch.Reset(limit)
	moved := func() { watch.Reset(limit) }
	n, e := io.Copy(out, &componentReader{r: io.LimitReader(resp.Body, pack.Size+1), s: s, run: run, moved: moved})
	watch.Stop()
	if closed := f.Close(); closed != nil && out.err == nil {
		out.err = closed
	}
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case out.err != nil:
		return componentWriteError(out.err)
	case n > pack.Size:
		return ffmpegpack.ErrMismatch
	case (e != nil || n < pack.Size) && context.Cause(answering) == errComponentStalled:
		return stalled()
	case e != nil || n < pack.Size:
		return i18n.Fail("component.err.interrupted")
	}
	s.setComponent(run, func(c *componentState) { c.stage, c.downloaded = componentInstalling, pack.Size })
	e = pack.Unpack(ctx, f.Name(), dir)
	var told *i18n.Error
	if e != nil && !errors.Is(e, context.Canceled) && !errors.As(e, &told) {
		// The file could not be opened or read again (an antivirus program took it).
		return componentWriteError(e)
	}
	return e
}

func componentWriteError(cause error) error { return i18n.Fail("component.err.write", "error", cause) }

// secureAddress: https, or plain http to this computer (tests).
func secureAddress(u *url.URL) bool {
	if u.Scheme == "https" {
		return true
	}
	host := u.Hostname()
	ip := net.ParseIP(host)
	return u.Scheme == "http" && (strings.EqualFold(host, "localhost") || ip != nil && ip.IsLoopback())
}

// componentClient is the updater's client, refusing a redirect to an address the
// download itself could not have, and one from https down to http.
func componentClient() *http.Client {
	c := updateClient()
	follow := c.CheckRedirect
	c.CheckRedirect = func(r *http.Request, via []*http.Request) error {
		if !secureAddress(r.URL) || via[0].URL.Scheme == "https" && r.URL.Scheme != "https" {
			return errComponentAddress
		}
		return follow(r, via)
	}
	return c
}

// componentWriter keeps the error of the disk apart from that of the network.
type componentWriter struct {
	w   io.Writer
	err error
}

func (w *componentWriter) Write(b []byte) (int, error) {
	n, e := w.w.Write(b)
	if e != nil {
		w.err = e
	}
	return n, e
}

// componentReader counts what has arrived, for the progress bar. No event is
// sent for it: the page asks while a download is under way.
type componentReader struct {
	r     io.Reader
	s     *Service
	run   int
	moved func() // called when bytes have come
}

func (p *componentReader) Read(b []byte) (int, error) {
	n, e := p.r.Read(b)
	if n > 0 {
		p.moved()
	}
	p.s.mu.Lock()
	if p.run == p.s.comp.run {
		p.s.comp.downloaded += int64(n)
	}
	p.s.mu.Unlock()
	return n, e
}
