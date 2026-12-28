package main

import (
	"sync"
	"time"
)

// canvasGraceDefault is how long a closing window waits for the canvas page to
// save before it closes anyway. The wait is not a lock: nothing in Go blocks
// (beforeClose runs on the window's own thread, which the page needs to answer).
const canvasGraceDefault = 3 * time.Second

// canvasGate is the closing handshake with the canvas page.
//
//  1. The page tells Go whether it holds changes that are not saved yet
//     (setPending, bound as SetCanvasPending). Every report carries a rising
//     sequence number: Wails runs each bound call in its own goroutine, so two
//     reports can arrive reversed, and the older one must not win.
//  2. When the window is asked to close while changes are pending, begin asks the
//     page to save (the caller emits app:flush-canvas) and cancels the close.
//  3. The page answers with finish (bound as CanvasFlushed: saved, or the
//     customer chose to close anyway) and the app quits again, now unhindered; or
//     with hold (CanvasCloseHeld) while the customer decides in the page. While
//     held there is no timer, and another close request only cancels itself and
//     asks the page again (it is idempotent there); a held gate ends with finish,
//     with the page reporting nothing pending, or with reset.
//  4. If the page never answers, the timeout quits with a one-shot pass for that
//     quit. It does not clear pending: that is the page's own report, and the
//     page keeps believing it made it (so a later change would not be reported
//     again).
//
// A conversation with the 协作助手 that is not written yet (历史对话) holds the
// close in the same way and for the same time (setChatPending, bound as
// SetAssistChatPending, with numbers of its own). The page writes it and answers
// with the same finish. By itself it never leads to the page's question.
type canvasGate struct {
	grace time.Duration

	mu      sync.Mutex
	pending bool
	seq     int64
	chat    bool
	chatSeq int64
	held    bool
	waiting bool
	// timedOut: the last wait ended without an answer (cleared by the next one).
	timedOut bool
	// bypass lets the next close request through, once: the quit that the timer
	// or the page's answer just started.
	bypass bool
	gen    int
	timer  *time.Timer
}

// setPending takes the page's report of unsaved changes; a report older than the
// last one taken is ignored. Nothing pending any more ends a hold.
func (g *canvasGate) setPending(on bool, seq int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if seq <= g.seq {
		return
	}
	g.seq = seq
	g.pending = on
	if !on {
		g.held = false
	}
}

// setChatPending takes the page's report of a conversation not written yet.
func (g *canvasGate) setChatPending(on bool, seq int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if seq <= g.chatSeq {
		return
	}
	g.chatSeq = seq
	g.chat = on
}

func (g *canvasGate) isPending() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.pending
}

func (g *canvasGate) graceTime() time.Duration {
	if g.grace > 0 {
		return g.grace
	}
	return canvasGraceDefault
}

// begin is called for a close request. hold: cancel the close. flush: the page
// must be asked to save (the first request of a wait, or any request while the
// customer is being asked: the page then shows the question again if it was
// dismissed). quit runs on the timer's goroutine if the page does not answer in
// time.
func (g *canvasGate) begin(quit func()) (hold, flush bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.bypass {
		g.bypass = false
		return false, false
	}
	if !g.pending && !g.chat {
		g.held = false
		return false, false
	}
	if g.held {
		return true, true
	}
	if g.waiting {
		return true, false
	}
	g.waiting, g.timedOut = true, false
	g.gen++
	gen := g.gen
	g.timer = time.AfterFunc(g.graceTime(), func() {
		g.mu.Lock()
		if !g.waiting || g.gen != gen {
			g.mu.Unlock()
			return
		}
		g.waiting, g.timedOut = false, true
		g.timer = nil
		g.bypass = true
		g.mu.Unlock()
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
// timeout no longer applies and stays off until the question is answered.
func (g *canvasGate) hold() {
	g.mu.Lock()
	g.stopWait()
	// A question is not a late answer, though the timer may have run before it.
	g.held, g.timedOut = true, false
	g.mu.Unlock()
}

// finish is the page saying it is done (or that closing is fine). It reports
// whether the caller should quit: yes when a wait or a question was active (or
// nothing was pending), no when the timer already quit by itself. A quit it
// asks for passes the gate once.
func (g *canvasGate) finish() (quit bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	// (After the timer the answer is late whatever the page has reported since:
	// the save or the write may have ended meanwhile.)
	if !g.waiting && !g.held && (g.pending || g.timedOut) {
		return false
	}
	g.stopWait()
	g.held = false
	g.bypass = true
	return true
}

// reset puts the gate back to the state of a program that has not been asked
// anything (desktop QA).
func (g *canvasGate) reset() {
	g.mu.Lock()
	g.stopWait()
	g.pending, g.held, g.bypass, g.seq = false, false, false, 0
	g.chat, g.chatSeq, g.timedOut = false, 0, false
	g.mu.Unlock()
}
