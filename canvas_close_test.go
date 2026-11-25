package main

import (
	"sync/atomic"
	"testing"
	"time"
)

func TestCanvasGateNothingPendingClosesAtOnce(t *testing.T) {
	g := &canvasGate{}
	if hold, flush := g.begin(func() { t.Fatal("quit") }); hold || flush {
		t.Fatal("a window with nothing pending was held")
	}
}

func TestCanvasGateAsksOnceAndAnswerClearsTheFlag(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	g.setPending(true)
	hold, flush := g.begin(func() { t.Fatal("timeout fired") })
	if !hold || !flush {
		t.Fatal("first close request must ask the page to save", hold, flush)
	}
	// A second click on the close button while waiting: still held, not asked again.
	if hold, flush = g.begin(func() {}); !hold || flush {
		t.Fatal("second request", hold, flush)
	}
	g.finish()
	if g.pending.Load() {
		t.Fatal("still pending after the page answered")
	}
	if hold, flush = g.begin(func() {}); hold || flush {
		t.Fatal("the quit after the answer was held again")
	}
}

func TestCanvasGateTimeoutQuitsEvenIfThePageNeverAnswers(t *testing.T) {
	g := &canvasGate{grace: 30 * time.Millisecond}
	g.setPending(true)
	quit := make(chan struct{}, 1)
	g.begin(func() { quit <- struct{}{} })
	select {
	case <-quit:
	case <-time.After(2 * time.Second):
		t.Fatal("the window stayed stuck")
	}
	if g.pending.Load() {
		t.Fatal("flag not cleared by the timeout")
	}
	// The quit that follows is not held.
	if hold, _ := g.begin(func() {}); hold {
		t.Fatal("held after the timeout")
	}
}

func TestCanvasGateAnswerBeforeTimeoutCancelsIt(t *testing.T) {
	g := &canvasGate{grace: 40 * time.Millisecond}
	g.setPending(true)
	var quits atomic.Int32
	g.begin(func() { quits.Add(1) })
	g.finish()
	time.Sleep(120 * time.Millisecond)
	if quits.Load() != 0 {
		t.Fatal("the timeout fired after the page had answered")
	}
}

func TestCanvasGateHoldStopsTheTimerAndAsksAgainNextTime(t *testing.T) {
	g := &canvasGate{grace: 40 * time.Millisecond}
	g.setPending(true)
	var quits atomic.Int32
	g.begin(func() { quits.Add(1) })
	g.hold() // the page is asking the customer
	time.Sleep(120 * time.Millisecond)
	if quits.Load() != 0 || !g.pending.Load() {
		t.Fatal("a held wait closed the window", quits.Load())
	}
	// The customer chose to stay; the next close request starts a new round.
	hold, flush := g.begin(func() { quits.Add(1) })
	if !hold || !flush {
		t.Fatal("not asked again", hold, flush)
	}
	g.finish()
}

func TestCanvasGateAStaleTimerCannotCutANewWaitShort(t *testing.T) {
	g := &canvasGate{grace: 60 * time.Millisecond}
	g.setPending(true)
	var quits atomic.Int32
	g.begin(func() { quits.Add(1) })
	time.Sleep(30 * time.Millisecond)
	g.hold()
	g.begin(func() { quits.Add(1) })  // second round, its own 60 ms
	time.Sleep(40 * time.Millisecond) // the first timer would have fired by now
	if quits.Load() != 0 {
		t.Fatal("old timer ended the new wait")
	}
	g.finish()
}
