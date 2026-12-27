package core

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// chatItems is a panel's list of n messages as the page would hand it over.
func chatItems(n int, text string) string {
	list := make([]map[string]any, 0, n)
	for i := 0; i < n; i++ {
		kind := "user"
		if i%2 == 1 {
			kind = "assistant"
		}
		list = append(list, map[string]any{"kind": kind, "id": fmt.Sprintf("i%d", i+1), "text": fmt.Sprintf("%s %d", text, i+1)})
	}
	b, _ := json.Marshal(list)
	return string(b)
}

// tickingClock makes every canvasNow a second later than the one before.
func tickingClock(s *Service) {
	at := time.Date(2026, 12, 28, 8, 0, 0, 0, time.UTC)
	s.canvasClock = func() string {
		at = at.Add(time.Second)
		return at.Format(storedTime)
	}
}

func chatCanvas(t *testing.T, s *Service, name string) string {
	t.Helper()
	c, e := s.CreateCanvas(name)
	if e != nil {
		t.Fatal(e)
	}
	return c.ID
}

func TestAssistChatIsKeptListedReopenedAndForgotten(t *testing.T) {
	s := testService(t)
	tickingClock(s)
	canvas, other := chatCanvas(t, s, "画布"), chatCanvas(t, s, "另一块")

	first, e := s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: "  搭一条\n做视频的画布\t", Count: 2, Items: chatItems(2, "你好")})
	if e != nil {
		t.Fatal(e)
	}
	if first.ID == "" || first.Title != "搭一条 做视频的画布" || first.Count != 2 || first.CreatedAt == "" || first.CreatedAt != first.UpdatedAt {
		t.Fatalf("first save: %+v", first)
	}
	second, e := s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: "第二段", Count: 4, Items: chatItems(4, "再来")})
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.SaveAssistChat(AssistChat{CanvasID: other, Title: "别处的", Count: 2, Items: chatItems(2, "别处")}); e != nil {
		t.Fatal(e)
	}

	list, e := s.AssistChats(canvas)
	if e != nil || len(list) != 2 || list[0].ID != second.ID || list[1].ID != first.ID {
		t.Fatalf("the list of one canvas, newest change first: %+v %v", list, e)
	}

	// Saved again under its id: the same conversation, later, made when it was.
	again, e := s.SaveAssistChat(AssistChat{ID: first.ID, CanvasID: canvas, Title: "搭一条 做视频的画布", Count: 6, Items: chatItems(6, "你好")})
	if e != nil || again.ID != first.ID || again.CreatedAt != first.CreatedAt || !earlier(first.UpdatedAt, again.UpdatedAt) || again.Count != 6 {
		t.Fatalf("saved again: %+v %v", again, e)
	}
	if list, _ = s.AssistChats(canvas); len(list) != 2 || list[0].ID != first.ID {
		t.Fatalf("the one changed last comes first: %+v", list)
	}

	got, e := s.AssistChat(canvas, first.ID)
	if e != nil || got.Items != chatItems(6, "你好") || got.Title != again.Title {
		t.Fatalf("reopened: %+v %v", got, e)
	}
	// Another canvas cannot read it by its id.
	if _, e = s.AssistChat(other, first.ID); e == nil || e.Error() != s.msg("assist.err.chatMissing") {
		t.Error("read from another canvas:", e)
	}

	if e = s.DeleteAssistChat(canvas, first.ID); e != nil {
		t.Fatal(e)
	}
	if e = s.DeleteAssistChat(canvas, first.ID); e != nil {
		t.Error("deleting one that is gone:", e)
	}
	if _, e = s.AssistChat(canvas, first.ID); e == nil {
		t.Error("a deleted conversation was still read")
	}
	if list, _ = s.AssistChats(canvas); len(list) != 1 || list[0].ID != second.ID {
		t.Fatalf("after deleting: %+v", list)
	}

	// The canvas goes: so do its conversations, and only its.
	if e = s.DeleteCanvas(canvas); e != nil {
		t.Fatal(e)
	}
	left, e := ListUnder[AssistChat](s.store, assistChatKind, "")
	if e != nil || len(left) != 1 || left[0].CanvasID != other {
		t.Fatalf("after the canvas was deleted: %+v %v", left, e)
	}
}

func TestAssistChatRefusesWhatIsNotAConversation(t *testing.T) {
	s := testService(t)
	canvas := chatCanvas(t, s, "画布")
	good := AssistChat{CanvasID: canvas, Title: "好", Count: 1, Items: chatItems(1, "好")}
	for name, change := range map[string]func(*AssistChat){
		"no title":          func(c *AssistChat) { c.Title = " \n " },
		"items not JSON":    func(c *AssistChat) { c.Items = "[" },
		"items not a list":  func(c *AssistChat) { c.Items = `{"kind":"user"}` },
		"an empty list":     func(c *AssistChat) { c.Items = "[]" },
		"an item no object": func(c *AssistChat) { c.Items = `[1,"x"]` },
		"a null item":       func(c *AssistChat) { c.Items = `[null]` },
		"a path as canvas":  func(c *AssistChat) { c.CanvasID = "../x" },
		"a path as id":      func(c *AssistChat) { c.ID = "a/b" },
		"a prefix as id":    func(c *AssistChat) { c.ID = "a:b" },
	} {
		bad := good
		change(&bad)
		if _, e := s.SaveAssistChat(bad); e == nil || e.Error() != s.msg("assist.err.chat") {
			t.Errorf("%s: %v", name, e)
		}
	}
	// A canvas that is not there.
	missing := good
	missing.CanvasID = NewID()
	if _, e := s.SaveAssistChat(missing); e == nil || !strings.Contains(e.Error(), s.msg("canvas.missing")) {
		t.Error("a canvas that is not there:", e)
	}
	if list, _ := s.AssistChats(canvas); len(list) != 0 {
		t.Errorf("something was kept: %+v", list)
	}
	if _, e := s.AssistChats("../x"); e == nil {
		t.Error("listed for a path")
	}
}

func TestAssistChatKeepsWithinItsLimits(t *testing.T) {
	s := testService(t)
	tickingClock(s)
	canvas := chatCanvas(t, s, "画布")

	// A long title is cut on a rune; a count out of range is brought in.
	long, e := s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: strings.Repeat("长", 200), Count: -3, Items: chatItems(1, "x")})
	if e != nil || len([]rune(long.Title)) != assistChatMaxTitle || !strings.HasSuffix(long.Title, "…") || long.Count != 0 {
		t.Fatalf("long title: %+v %v", long, e)
	}

	// Too much said: the oldest items go, the newest stay, and it is still a list.
	big := chatItems(40, strings.Repeat("字", 8000))
	if len(big) <= assistChatMaxBytes {
		t.Fatal("the test's conversation is not too big")
	}
	saved, e := s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: "大", Count: 40, Items: big})
	if e != nil {
		t.Fatal(e)
	}
	got, _ := s.AssistChat(canvas, saved.ID)
	var kept []map[string]any
	if json.Unmarshal([]byte(got.Items), &kept) != nil || len(got.Items) > assistChatMaxBytes || len(kept) == 0 || len(kept) >= 40 {
		t.Fatalf("kept %d items in %d bytes", len(kept), len(got.Items))
	}
	if kept[len(kept)-1]["id"] != "i40" {
		t.Error("the newest item was not kept:", kept[len(kept)-1]["id"])
	}
	// One item that alone is too big cannot be kept at all.
	if _, e = s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: "一条", Count: 1, Items: chatItems(1, strings.Repeat("字", assistChatMaxBytes))}); e == nil {
		t.Error("an item larger than the limit was kept")
	}

	// A canvas keeps its newest conversations only.
	for i := 0; i < assistChatsKept+3; i++ {
		if _, e = s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: fmt.Sprintf("第 %d 段", i), Count: 1, Items: chatItems(1, "x")}); e != nil {
			t.Fatal(e)
		}
	}
	list, _ := s.AssistChats(canvas)
	if len(list) != assistChatsKept || list[0].Title != fmt.Sprintf("第 %d 段", assistChatsKept+2) {
		t.Fatalf("%d kept, first %q", len(list), list[0].Title)
	}
	for _, c := range list {
		if c.ID == long.ID || c.ID == saved.ID {
			t.Error("an old conversation outlived newer ones:", c.Title)
		}
	}
}

func TestHostedEditionKeepsNoAssistChats(t *testing.T) {
	s := testService(t)
	canvas := chatCanvas(t, s, "画布")
	kept, e := s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: "之前的", Count: 1, Items: chatItems(1, "x")})
	if e != nil {
		t.Fatal(e)
	}
	massMarket(t)
	s.mu.Lock()
	s.lic = licenseState{mode: "trial"}
	s.mu.Unlock()
	if _, e = s.SaveAssistChat(AssistChat{CanvasID: canvas, Title: "新的", Count: 1, Items: chatItems(1, "x")}); e == nil || e.Error() != s.msg("assist.err.hosted") {
		t.Error("saved in the hosted edition:", e)
	}
	if list, e := s.AssistChats(canvas); e != nil || len(list) != 0 {
		t.Errorf("listed in the hosted edition: %+v %v", list, e)
	}
	if _, e = s.AssistChat(canvas, kept.ID); e == nil {
		t.Error("read in the hosted edition")
	}
}
