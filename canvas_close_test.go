package main

import (
	"sync/atomic"
	"testing"
	"time"
)

// pend reports "unsaved changes" the way the page does, with a rising sequence
// number.
func pend(g *canvasGate, on bool) {
	g.mu.Lock()
	next := g.seq + 1
	g.mu.Unlock()
	g.setPending(on, next)
}

func TestCanvasGateNothingPendingClosesAtOnce(t *testing.T) {
	g := &canvasGate{}
	if hold, flush := g.begin(func() { t.Fatal("quit") }); hold || flush {
		t.Fatal("a window with nothing pending was held")
	}
}

func TestCanvasGateAsksOnceAndAnswerLetsTheQuitThrough(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	pend(g, true)
	hold, flush := g.begin(func() { t.Fatal("timeout fired") })
	if !hold || !flush {
		t.Fatal("first close request must ask the page to save", hold, flush)
	}
	// A second click on the close button while waiting: still held, not asked again.
	if hold, flush = g.begin(func() {}); !hold || flush {
		t.Fatal("second request", hold, flush)
	}
	if !g.finish() {
		t.Fatal("the answer to an active wait must quit")
	}
	// The quit that follows is not held, even though the page's last report was
	// still "pending" (it reports again when something changes).
	if hold, flush = g.begin(func() {}); hold || flush {
		t.Fatal("the quit after the answer was held again")
	}
	// The pass is used up: a later close is asked about again if still pending.
	if hold, flush = g.begin(func() {}); !hold || !flush {
		t.Fatal("the pass was not one-shot", hold, flush)
	}
	g.reset()
}

func TestCanvasGateTimeoutQuitsWithOneShotPassAndKeepsPending(t *testing.T) {
	g := &canvasGate{grace: 30 * time.Millisecond}
	pend(g, true)
	quit := make(chan struct{}, 1)
	g.begin(func() { quit <- struct{}{} })
	select {
	case <-quit:
	case <-time.After(2 * time.Second):
		t.Fatal("the window stayed stuck")
	}
	// The page still believes it reported "pending": Go must agree.
	if !g.isPending() {
		t.Fatal("the timeout cleared what the page reported")
	}
	// The quit that follows is not held (one-shot)...
	if hold, _ := g.begin(func() {}); hold {
		t.Fatal("held after the timeout")
	}
	// ...but if that quit was cancelled (running tasks), the next close asks again.
	if hold, flush := g.begin(func() {}); !hold || !flush {
		t.Fatal("the pass outlived its quit", hold, flush)
	}
	g.reset()
}

func TestCanvasGateAnswerBeforeTimeoutCancelsIt(t *testing.T) {
	g := &canvasGate{grace: 40 * time.Millisecond}
	pend(g, true)
	var quits atomic.Int32
	g.begin(func() { quits.Add(1) })
	g.finish()
	time.Sleep(120 * time.Millisecond)
	if quits.Load() != 0 {
		t.Fatal("the timeout fired after the page had answered")
	}
}

func TestCanvasGateHoldStopsTheTimer(t *testing.T) {
	g := &canvasGate{grace: 40 * time.Millisecond}
	pend(g, true)
	var quits atomic.Int32
	g.begin(func() { quits.Add(1) })
	g.hold() // the page is asking the customer
	time.Sleep(120 * time.Millisecond)
	if quits.Load() != 0 || !g.isPending() {
		t.Fatal("a held wait closed the window", quits.Load())
	}
}

func TestCanvasGateSecondCloseWhileTheQuestionIsOpenStartsNoTimer(t *testing.T) {
	g := &canvasGate{grace: 40 * time.Millisecond}
	pend(g, true)
	var quits atomic.Int32
	quit := func() { quits.Add(1) }
	g.begin(quit)
	g.hold() // the in-app question is open
	// The customer clicks the window's X again: the close is cancelled, the page
	// may be told again, but no timer runs under the question.
	hold, _ := g.begin(quit)
	if !hold {
		t.Fatal("a second close while the question is open was let through")
	}
	time.Sleep(150 * time.Millisecond)
	if quits.Load() != 0 {
		t.Fatal("the program quit under the open question")
	}
	// The customer closes anyway: the answer quits.
	if !g.finish() {
		t.Fatal("answering the question must quit")
	}
	if hold, _ = g.begin(quit); hold {
		t.Fatal("held after the answer")
	}
}

func TestCanvasGateAfterTheQuestionIsDismissedTheNextCloseAsksAgain(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	pend(g, true)
	g.begin(func() { t.Fatal("quit") })
	g.hold()
	// The customer chose to keep editing; nothing tells Go. The next close is
	// cancelled and the page asked again (it shows the question once more).
	hold, flush := g.begin(func() { t.Fatal("quit") })
	if !hold || !flush {
		t.Fatal("not asked again", hold, flush)
	}
	g.reset()
}

func TestCanvasGateNothingPendingAnyMoreReleasesTheHold(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	pend(g, true)
	g.begin(func() { t.Fatal("quit") })
	g.hold()
	pend(g, false) // saved meanwhile
	if hold, flush := g.begin(func() {}); hold || flush {
		t.Fatal("still held with nothing pending", hold, flush)
	}
	// A new unsaved change is asked about normally.
	pend(g, true)
	if hold, flush := g.begin(func() { t.Fatal("quit") }); !hold || !flush {
		t.Fatal("stale hold survived", hold, flush)
	}
	g.reset()
}

func TestCanvasGateAStaleTimerCannotCutANewWaitShort(t *testing.T) {
	g := &canvasGate{grace: 60 * time.Millisecond}
	pend(g, true)
	var quits atomic.Int32
	g.begin(func() { quits.Add(1) })
	time.Sleep(30 * time.Millisecond)
	g.hold()
	g.finish()
	pend(g, true)
	g.begin(func() { quits.Add(1) })  // a new round, its own 60 ms
	time.Sleep(40 * time.Millisecond) // the first timer would have fired by now
	if quits.Load() != 0 {
		t.Fatal("old timer ended the new wait")
	}
	g.reset()
}

func TestCanvasGateIgnoresReportsThatArriveOutOfOrder(t *testing.T) {
	g := &canvasGate{}
	// The page reported false (1) then true (2); the calls ran in two goroutines
	// and arrived reversed.
	g.setPending(true, 2)
	g.setPending(false, 1)
	if !g.isPending() {
		t.Fatal("a stale report overwrote a newer one")
	}
	// An equal or older number is ignored, a newer one is taken.
	g.setPending(false, 2)
	if !g.isPending() {
		t.Fatal("a repeated sequence number was applied")
	}
	g.setPending(false, 3)
	if g.isPending() {
		t.Fatal("a newer report was ignored")
	}
}

func TestCanvasGateAnswerAfterTheTimerDoesNotQuitTwice(t *testing.T) {
	g := &canvasGate{grace: 20 * time.Millisecond}
	pend(g, true)
	quit := make(chan struct{}, 1)
	g.begin(func() { quit <- struct{}{} })
	<-quit
	// The page's answer arrives right after the timer already quit.
	if g.finish() {
		t.Fatal("the answer quit a second time")
	}
	// The pass of that first quit is still there for it.
	if hold, _ := g.begin(func() {}); hold {
		t.Fatal("the timer's own quit was held")
	}
	g.reset()
}

func TestCanvasGateAnswerWithNothingPendingStillQuits(t *testing.T) {
	g := &canvasGate{}
	if !g.finish() {
		t.Fatal("nothing was pending and nobody was waiting: the answer must quit")
	}
	g.reset()
}

func TestCanvasGateResetClearsEverything(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	pend(g, true)
	g.begin(func() { t.Fatal("quit") })
	g.hold()
	g.reset()
	if g.isPending() {
		t.Fatal("still pending after reset")
	}
	if hold, _ := g.begin(func() {}); hold {
		t.Fatal("held after reset")
	}
}

// pendChat reports "a conversation waits to be written" the way the page does.
func pendChat(g *canvasGate, on bool) {
	g.mu.Lock()
	next := g.chatSeq + 1
	g.mu.Unlock()
	g.setChatPending(on, next)
}

func TestCanvasGateAWaitingConversationHoldsTheCloseOfASavedCanvas(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	pend(g, true)
	pend(g, false) // the canvas is saved
	pendChat(g, true)
	hold, flush := g.begin(func() { t.Fatal("timeout fired") })
	if !hold || !flush {
		t.Fatal("the page was not asked to write the conversation", hold, flush)
	}
	// The page wrote it, says so, and answers.
	pendChat(g, false)
	if !g.finish() {
		t.Fatal("the answer must quit")
	}
	if hold, _ = g.begin(func() {}); hold {
		t.Fatal("the quit after the answer was held")
	}
}

func TestCanvasGateAConversationThatIsNotWrittenWaitsNoLongerThanTheGraceTime(t *testing.T) {
	g := &canvasGate{grace: 30 * time.Millisecond}
	pendChat(g, true)
	quit := make(chan struct{}, 1)
	g.begin(func() { quit <- struct{}{} })
	select {
	case <-quit:
	case <-time.After(2 * time.Second):
		t.Fatal("the window stayed stuck")
	}
	// A late answer does not quit a second time; the quit still has its pass.
	// (The page reports the write done before it answers.)
	pendChat(g, false)
	if g.finish() {
		t.Fatal("the answer quit a second time")
	}
	if hold, _ := g.begin(func() {}); hold {
		t.Fatal("the timer's own quit was held")
	}
	g.reset()
}

func TestCanvasGateASaveThatEndsAfterTheTimerDoesNotQuitTwice(t *testing.T) {
	g := &canvasGate{grace: 30 * time.Millisecond}
	pend(g, true)
	quit := make(chan struct{}, 1)
	g.begin(func() { quit <- struct{}{} })
	select {
	case <-quit:
	case <-time.After(2 * time.Second):
		t.Fatal("the window stayed stuck")
	}
	pend(g, false)
	if g.finish() {
		t.Fatal("the answer quit a second time")
	}
	if hold, _ := g.begin(func() {}); hold {
		t.Fatal("the timer's own quit was held")
	}
	g.reset()
}

func TestCanvasGateAQuestionAskedAfterTheTimerStillQuitsWhenAnswered(t *testing.T) {
	g := &canvasGate{grace: 30 * time.Millisecond}
	pend(g, true)
	quit := make(chan struct{}, 1)
	g.begin(func() { quit <- struct{}{} })
	select {
	case <-quit:
	case <-time.After(2 * time.Second):
		t.Fatal("the window stayed stuck")
	}
	g.hold()       // the save failed after all, and the page is asking
	pend(g, false) // a retry saves it while the question is open
	if !g.finish() {
		t.Fatal("the answer to the question did not quit")
	}
	g.reset()
}

func TestCanvasGateClosingAnywayQuitsThoughAConversationStillWaits(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	pend(g, true)
	pendChat(g, true)
	g.begin(func() { t.Fatal("quit") })
	g.hold()       // the question about the canvas is open
	pend(g, false) // and it is saved after all
	// The person chooses to close: that must quit, whatever is still to be written.
	if !g.finish() {
		t.Fatal("the answer to the question did not quit")
	}
}

func TestCanvasGateConversationReportsAreNumberedApart(t *testing.T) {
	g := &canvasGate{grace: time.Hour}
	g.setPending(true, 10)
	g.setPending(false, 11)
	// Lower numbers than the canvas's: they are another reporter's.
	g.setChatPending(true, 2)
	g.setChatPending(false, 1) // older, arrived late
	if hold, _ := g.begin(func() { t.Fatal("quit") }); !hold {
		t.Fatal("a stale report overwrote a newer one")
	}
	g.reset()
	if hold, _ := g.begin(func() {}); hold {
		t.Fatal("still held after reset")
	}
	// The numbering starts over with the gate.
	g.setChatPending(true, 1)
	if hold, _ := g.begin(func() {}); !hold {
		t.Fatal("a report after reset was ignored")
	}
	g.reset()
}
