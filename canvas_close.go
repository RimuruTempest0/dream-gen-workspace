package main

import (
	"sync"
	"sync/atomic"
	"time"
)

// canvasGraceDefault is how long a closing window waits for the canvas page to
// save before it closes anyway. The wait is not a lock: nothing in Go blocks
// (beforeClose runs on the window's own thread, which the page needs to answer).
const canvasGraceDefault = 3 * time.Second

// canvasGate is the closing handshake with the canvas page.
//
//  1. The page tells Go whether it holds changes that are not saved yet
//     (setPending, bound as SetCanvasPending).
//  2. When the window is asked to close while changes are pending, begin asks the
//     page to save (the caller emits app:flush-canvas) and cancels the close.
//  3. The page answers with finish (bound as CanvasFlushed: saved, or the
//     customer chose to close anyway) and the app quits again, now unhindered; or
//     with hold (CanvasCloseHeld) while the customer decides in the page.
//  4. If the page never answers, the timeout clears the flag and quits, so the
//     window cannot stay stuck.
type canvasGate struct {
	pending atomic.Bool
	grace   time.Duration

	mu      sync.Mutex
	waiting bool
	gen     int
	timer   *time.Timer
}

func (g *canvasGate) setPending(on bool) { g.pending.Store(on) }

func (g *canvasGate) graceTime() time.Duration {
	if g.grace > 0 {
		return g.grace
	}
	return canvasGraceDefault
}

// begin is called for a close request. hold: cancel the close. flush: this is the
// first request of the wait, so the page must be asked to save. quit runs on the
// timer's goroutine if the page does not answer in time.
func (g *canvasGate) begin(quit func()) (hold, flush bool) {
	if !g.pending.Load() {
		return false, false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.waiting {
		return true, false
	}
	g.waiting = true
	g.gen++
	gen := g.gen
	g.timer = time.AfterFunc(g.graceTime(), func() {
		g.mu.Lock()
		if !g.waiting || g.gen != gen {
			g.mu.Unlock()
			return
		}
		g.waiting = false
		g.mu.Unlock()
		g.pending.Store(false)
		quit()
	})
	return true, true
}

// stopWait ends the wait; the caller holds the lock.
func (g *canvasGate) stopWait() {
	g.waiting = false
	g.gen++
	if g.timer != nil {
		g.timer.Stop()
		g.timer = nil
	}
}

// hold is the page asking for time: it shows the customer a question. The
// timeout no longer applies; pending stays, so the next close request asks again.
func (g *canvasGate) hold() {
	g.mu.Lock()
	g.stopWait()
	g.mu.Unlock()
}

// finish is the page saying it is done (or that closing is fine): nothing is
// pending any more and the caller quits.
func (g *canvasGate) finish() {
	g.mu.Lock()
	g.stopWait()
	g.mu.Unlock()
	g.pending.Store(false)
}
