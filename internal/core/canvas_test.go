package core

import (
	"encoding/base64"
	"errors"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// steppedClock makes every canvas change one millisecond later than the last,
// whatever the resolution of the machine's clock.
func steppedClock(s *Service) {
	var n atomic.Int64
	base := time.Date(2026, 11, 25, 8, 0, 0, 0, time.UTC)
	s.canvasClock = func() string { return base.Add(time.Duration(n.Add(1)) * time.Millisecond).Format(storedTime) }
}

func imageCard(id, asset string) CanvasCard {
	return CanvasCard{ID: id, Kind: "image", X: 10, Y: 20, W: 300, H: 200, AssetID: asset}
}

func scriptCard(id, text string) CanvasCard {
	return CanvasCard{ID: id, Kind: "script", X: 0, Y: 0, W: 380, H: 480, Text: text}
}

func shotCard(id, script string, order int) CanvasCard {
	return CanvasCard{ID: id, Kind: "shot", X: 500, Y: 0, W: 340, H: 420, ScriptID: script, Order: order, Narration: "旁白", Visual: "画面", Seconds: 3}
}

func newCanvas(t *testing.T, s *Service, name string) Canvas {
	t.Helper()
	c, e := s.CreateCanvas(name)
	if e != nil {
		t.Fatal(e)
	}
	return c
}

func TestCreateCanvasMakesSameNameProject(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "  春季上新  ")
	if c.Name != "春季上新" || c.Ratio != "9:16" || c.Revision != 1 || c.Viewport.K != 1 || c.Cards == nil || c.Links == nil || c.CreatedAt == "" || c.UpdatedAt != c.CreatedAt {
		t.Fatal(c)
	}
	projects, _ := s.ListProjects()
	if len(projects) != 1 || projects[0].ID != c.ProjectID || projects[0].Name != "春季上新" {
		t.Fatal(projects, c.ProjectID)
	}
	got, e := s.GetCanvas(c.ID)
	if e != nil || got.ProjectID != c.ProjectID || got.Name != "春季上新" {
		t.Fatal(got, e)
	}
	for _, bad := range []string{"", "   ", strings.Repeat("长", 81)} {
		if _, e = s.CreateCanvas(bad); e == nil {
			t.Fatalf("name %q accepted", bad)
		}
	}
	if projects, _ = s.ListProjects(); len(projects) != 1 {
		t.Fatal("a rejected canvas left a project behind")
	}
	if _, e = s.CreateCanvas(strings.Repeat("长", 80)); e != nil {
		t.Fatal(e)
	}
}

func TestSaveCanvasBumpsRevisionAndRejectsStale(t *testing.T) {
	s := testService(t)
	steppedClock(s)
	c := newCanvas(t, s, "画布")
	a := importPNG(t, s, "a.png", tinyPNG())
	first := c
	first.Cards = []CanvasCard{imageCard("card-1", a.ID), scriptCard("card_2", "一段文字稿")}
	first.Links = []CanvasLink{{ID: "l1", From: "card-1", To: "card_2", Role: "character"}}
	first.Viewport = CanvasViewport{X: -120.5, Y: 40, K: 0.5}
	first.Ratio = "16:9"
	saved, e := s.SaveCanvas(first)
	if e != nil || saved.Revision != 2 || saved.Ratio != "16:9" || len(saved.Cards) != 2 || saved.Viewport.K != 0.5 {
		t.Fatal(saved, e)
	}
	if earlier(saved.UpdatedAt, c.UpdatedAt) || saved.UpdatedAt == c.UpdatedAt || saved.CreatedAt != c.CreatedAt {
		t.Fatal("times", saved.CreatedAt, saved.UpdatedAt)
	}
	got, _ := s.GetCanvas(c.ID)
	if got.Revision != 2 || len(got.Links) != 1 || got.Cards[1].ID != "card_2" || got.Viewport.X != -120.5 {
		t.Fatal(got)
	}
	// The same stale document (revision 1) is refused, and nothing changes.
	stale := first
	stale.Cards, stale.Links = nil, nil
	_, e = s.SaveCanvas(stale)
	if e == nil || !errors.Is(e, ErrCanvasConflict) || !strings.HasPrefix(e.Error(), CanvasConflictMarker) {
		t.Fatal("stale save accepted or unrecognisable", e)
	}
	if got, _ = s.GetCanvas(c.ID); got.Revision != 2 || len(got.Cards) != 2 {
		t.Fatal("stale save changed the canvas", got)
	}
	// The page fetches the latest and saves from it.
	got.Cards = got.Cards[:1]
	got.Links = nil
	next, e := s.SaveCanvas(got)
	if e != nil || next.Revision != 3 || len(next.Cards) != 1 || next.Links == nil || len(next.Links) != 0 {
		t.Fatal(next, e)
	}
	// A revision from the future or none at all is stale too.
	for _, r := range []int{0, 99} {
		doc := next
		doc.Revision = r
		if _, e = s.SaveCanvas(doc); !errors.Is(e, ErrCanvasConflict) {
			t.Fatal("revision", r, e)
		}
	}
}

func TestSaveCanvasKeepsNameProjectAndCreationTime(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "原名")
	doc := c
	doc.Name, doc.ProjectID, doc.CreatedAt = "被篡改", "other", "2000-01-01T00:00:00Z"
	saved, e := s.SaveCanvas(doc)
	if e != nil || saved.Name != "原名" || saved.ProjectID != c.ProjectID || saved.CreatedAt != c.CreatedAt {
		t.Fatal(saved, e)
	}
	doc.ID = NewID()
	if _, e = s.SaveCanvas(doc); e == nil {
		t.Fatal("an unknown canvas was created by saving")
	}
}

func TestSaveCanvasValidation(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "校验")
	a := NewID()
	with := func(f func(*Canvas)) Canvas {
		d := c
		d.Cards = []CanvasCard{imageCard("c1", a), imageCard("c2", a), scriptCard("s1", "稿"), shotCard("h1", "s1", 1)}
		d.Links = []CanvasLink{{ID: "l1", From: "c1", To: "h1", Role: "reference"}}
		f(&d)
		return d
	}
	cases := map[string]Canvas{
		"duplicate card id":  with(func(d *Canvas) { d.Cards[1].ID = "c1" }),
		"empty card id":      with(func(d *Canvas) { d.Cards[0].ID = "" }),
		"card id with slash": with(func(d *Canvas) { d.Cards[0].ID = "a/b" }),
		"long card id":       with(func(d *Canvas) { d.Cards[0].ID = strings.Repeat("x", 65) }),
		"unknown kind":       with(func(d *Canvas) { d.Cards[0].Kind = "video" }),
		"no asset":           with(func(d *Canvas) { d.Cards[0].AssetID = "" }),
		"asset path":         with(func(d *Canvas) { d.Cards[0].AssetID = "../x" }),
		"zero width":         with(func(d *Canvas) { d.Cards[0].W = 0 }),
		"negative height":    with(func(d *Canvas) { d.Cards[0].H = -5 }),
		"huge card":          with(func(d *Canvas) { d.Cards[0].W = 1e9 }),
		"far away":           with(func(d *Canvas) { d.Cards[0].X = 1e12 }),
		"link id reused":     with(func(d *Canvas) { d.Links[0].ID = "c1" }),
		"link to nowhere":    with(func(d *Canvas) { d.Links[0].To = "zzz" }),
		"link to itself":     with(func(d *Canvas) { d.Links[0].To = "c1" }),
		"link no role":       with(func(d *Canvas) { d.Links[0].Role = "" }),
		"link odd role":      with(func(d *Canvas) { d.Links[0].Role = "friend" }),
		"link role case":     with(func(d *Canvas) { d.Links[0].Role = "Reference" }),
		"zoom zero":          with(func(d *Canvas) { d.Viewport.K = 0 }),
		"zoom huge":          with(func(d *Canvas) { d.Viewport.K = 1000 }),
		"viewport far":       with(func(d *Canvas) { d.Viewport.X = 1e12 }),
		"ratio words":        with(func(d *Canvas) { d.Ratio = "wide" }),
		"ratio empty":        with(func(d *Canvas) { d.Ratio = "" }),
		"ratio zero":         with(func(d *Canvas) { d.Ratio = "0:16" }),
		"ratio long":         with(func(d *Canvas) { d.Ratio = "9:160" }),
	}
	for name, doc := range cases {
		if _, e := s.SaveCanvas(doc); e == nil {
			t.Error(name, "accepted")
		} else if errors.Is(e, ErrCanvasConflict) {
			t.Error(name, "reported as a conflict")
		}
	}
	if got, _ := s.GetCanvas(c.ID); got.Revision != 1 {
		t.Fatal("a rejected save changed the revision", got.Revision)
	}
	// The card limit: 2000 fit, 2001 do not.
	many := func(n int) Canvas {
		d := c
		d.Cards = make([]CanvasCard, n)
		for i := range d.Cards {
			d.Cards[i] = imageCard(NewID(), a)
		}
		return d
	}
	if _, e := s.SaveCanvas(many(2001)); e == nil {
		t.Fatal("2001 cards accepted")
	}
	if saved, e := s.SaveCanvas(many(2000)); e != nil || len(saved.Cards) != 2000 {
		t.Fatal("2000 cards refused", e)
	}
}

func TestRenameAndDeleteCanvas(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "旧名")
	a := importPNG(t, s, "a.png", tinyPNG())
	doc := c
	doc.Cards = []CanvasCard{imageCard("c1", a.ID)}
	if _, e := s.SaveCanvas(doc); e != nil {
		t.Fatal(e)
	}
	if _, e := s.UpdateAssets([]string{a.ID}, c.ProjectID, false); e != nil {
		t.Fatal(e)
	}
	renamed, e := s.RenameCanvas(c.ID, " 新名 ")
	if e != nil || renamed.Name != "新名" || renamed.Revision != 2 || len(renamed.Cards) != 1 {
		t.Fatal(renamed, e)
	}
	// A page still holding revision 2 saves without a conflict.
	renamed.Cards = nil
	if _, e = s.SaveCanvas(renamed); e != nil {
		t.Fatal(e)
	}
	projects, _ := s.ListProjects()
	if len(projects) != 1 || projects[0].Name != "新名" {
		t.Fatal("project not renamed with the canvas", projects)
	}
	// A project the customer renamed on its own keeps its name.
	projects[0].Name = "我的项目"
	s.SaveProject(projects[0])
	if _, e = s.RenameCanvas(c.ID, "第三个名字"); e != nil {
		t.Fatal(e)
	}
	if projects, _ = s.ListProjects(); projects[0].Name != "我的项目" {
		t.Fatal("renamed project overwritten", projects)
	}
	for _, bad := range []string{"", " ", strings.Repeat("a", 81)} {
		if _, e = s.RenameCanvas(c.ID, bad); e == nil {
			t.Fatalf("rename to %q accepted", bad)
		}
	}
	if _, e = s.RenameCanvas(NewID(), "x"); e == nil {
		t.Fatal("renamed an unknown canvas")
	}

	if e = s.DeleteCanvas(c.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = s.GetCanvas(c.ID); e == nil {
		t.Fatal("canvas still there")
	}
	if e = s.DeleteCanvas(c.ID); e == nil {
		t.Fatal("deleting twice succeeded")
	}
	if projects, _ = s.ListProjects(); len(projects) != 1 {
		t.Fatal("the project went with the canvas")
	}
	if page, _ := s.ListAssets(c.ProjectID, 0, 10); page.Total != 1 {
		t.Fatal("the image went with the canvas", page)
	}
	if list, _ := s.ListCanvases(); len(list) != 0 {
		t.Fatal(list)
	}
}

func TestListCanvasesSummaries(t *testing.T) {
	s := testService(t)
	steppedClock(s)
	if list, e := s.ListCanvases(); e != nil || list == nil || len(list) != 0 {
		t.Fatal("empty list", list, e)
	}
	first := newCanvas(t, s, "第一个")
	second := newCanvas(t, s, "第二个")
	doc := first
	doc.Cards = []CanvasCard{imageCard("c1", "asset1"), imageCard("c2", "asset2")}
	if _, e := s.SaveCanvas(doc); e != nil {
		t.Fatal(e)
	}
	list, e := s.ListCanvases()
	if e != nil || len(list) != 2 {
		t.Fatal(list, e)
	}
	// The one changed last comes first.
	if list[0].ID != first.ID || list[0].CardCount != 2 || list[0].CoverAssetID != "asset1" || list[0].Revision != 2 || list[0].ProjectID != first.ProjectID {
		t.Fatal(list[0])
	}
	if list[1].ID != second.ID || list[1].CardCount != 0 || list[1].CoverAssetID != "" {
		t.Fatal(list[1])
	}
}

func TestListCanvasesTiesHaveAFixedOrder(t *testing.T) {
	s := testService(t)
	// A clock that never moves: every canvas has the same times.
	s.canvasClock = func() string { return "2026-11-25T08:00:00.000000000Z" }
	want := []string{}
	for i := 0; i < 6; i++ {
		want = append(want, newCanvas(t, s, "同时").ID)
	}
	sort.Strings(want)
	for round := 0; round < 5; round++ {
		list, e := s.ListCanvases()
		if e != nil || len(list) != len(want) {
			t.Fatal(list, e)
		}
		for i, c := range list {
			if c.ID != want[i] {
				t.Fatal("round", round, "position", i, "got", c.ID, "want", want[i])
			}
		}
	}
	// Same change time, different creation time: the one made later comes first.
	times := []string{"2026-11-25T09:00:00.000000000Z", "2026-11-25T10:00:00.000000000Z", "2026-11-25T10:00:00.000000000Z"}
	s2 := testService(t)
	var i int
	s2.canvasClock = func() string { defer func() { i++ }(); return times[min(i, len(times)-1)] }
	older := newCanvas(t, s2, "先")
	newer := newCanvas(t, s2, "后")
	older.Cards = []CanvasCard{imageCard("card-1", "asset-1")}
	saved, _ := s2.SaveCanvas(older)
	if saved.UpdatedAt != newer.UpdatedAt {
		t.Fatal(saved.UpdatedAt, newer.UpdatedAt)
	}
	if list, _ := s2.ListCanvases(); list[0].ID != newer.ID || list[1].ID != older.ID {
		t.Fatal("made later should lead", list)
	}
}

func TestCanvasSurvivesBackupRestoreAndRestart(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "备份画布")
	doc := c
	doc.Cards = []CanvasCard{imageCard("c1", NewID())}
	saved, _ := s.SaveCanvas(doc)
	backup := t.TempDir() + "/b.zip"
	if e := s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	s.DeleteCanvas(c.ID)
	if e := s.RestoreBackup(backup); e != nil {
		t.Fatal(e)
	}
	got, e := s.GetCanvas(c.ID)
	if e != nil || got.Revision != saved.Revision || len(got.Cards) != 1 {
		t.Fatal(got, e)
	}
}

func TestConcurrentSavesFromTheSameRevisionOnlyOneWins(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "并发")
	var wg sync.WaitGroup
	results := make([]error, 12)
	for i := range results {
		wg.Add(1)
		go func() {
			defer wg.Done()
			doc := c
			doc.Cards = []CanvasCard{imageCard("c1", NewID())}
			doc.Viewport.X = float64(i)
			_, results[i] = s.SaveCanvas(doc)
		}()
	}
	wg.Wait()
	won := 0
	for _, e := range results {
		if e == nil {
			won++
		} else if !errors.Is(e, ErrCanvasConflict) {
			t.Fatal(e)
		}
	}
	if got, _ := s.GetCanvas(c.ID); won != 1 || got.Revision != 2 {
		t.Fatal("winners", won, "revision", got.Revision)
	}
}

func TestCanvasErrorsFollowInterfaceLanguage(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "语言")
	for _, lang := range []string{"en", "vi", "ja", "ko"} {
		if e := s.SetLanguage(lang); e != nil {
			t.Fatal(e)
		}
		_, e := s.RenameCanvas(c.ID, " ")
		if e == nil || strings.ContainsAny(e.Error(), "画布请填写") {
			t.Fatal(lang, e)
		}
		stale := c
		stale.Revision = 7
		_, e = s.SaveCanvas(stale)
		if e == nil || !strings.HasPrefix(e.Error(), CanvasConflictMarker) || strings.ContainsAny(e.Error(), "画布别处") {
			t.Fatal(lang, e)
		}
	}
}

func TestSaveCanvasViewportOnlyKeepsUpdatedAt(t *testing.T) {
	s := testService(t)
	steppedClock(s)
	c := newCanvas(t, s, "画布")
	a := importPNG(t, s, "a.png", tinyPNG())
	other := newCanvas(t, s, "另一个")
	c.Cards = []CanvasCard{imageCard("card-1", a.ID)}
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	// Panning and zooming: the revision and the view change, the time does not.
	saved.Viewport = CanvasViewport{X: -300, Y: 12, K: 2}
	moved, e := s.SaveCanvas(saved)
	if e != nil || moved.Revision != saved.Revision+1 || moved.Viewport.K != 2 || moved.UpdatedAt != saved.UpdatedAt {
		t.Fatal(moved, e)
	}
	got, _ := s.GetCanvas(c.ID)
	if got.Viewport != moved.Viewport || got.UpdatedAt != saved.UpdatedAt || got.Revision != moved.Revision {
		t.Fatal("not stored", got)
	}
	// The list order did not change either: 'other' was made later, but the canvas
	// that was last edited is still the newer one.
	list, _ := s.ListCanvases()
	if list[0].ID != c.ID || list[1].ID != other.ID {
		t.Fatal("a viewport change reordered the list", list)
	}
	// A real change (a card moved, a link, the ratio) does move the time.
	moved.Cards = []CanvasCard{{ID: "card-1", Kind: "image", X: 11, Y: 20, W: 300, H: 200, AssetID: a.ID}}
	edited, e := s.SaveCanvas(moved)
	if e != nil || !earlier(moved.UpdatedAt, edited.UpdatedAt) {
		t.Fatal("a card change kept the old time", edited, e)
	}
	edited.Ratio = "1:1"
	again, e := s.SaveCanvas(edited)
	if e != nil || !earlier(edited.UpdatedAt, again.UpdatedAt) {
		t.Fatal("a ratio change kept the old time", again, e)
	}
}

func TestMissingCanvasErrorsCarryTheMarker(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "删掉")
	if e := s.DeleteCanvas(c.ID); e != nil {
		t.Fatal(e)
	}
	// Whatever is asked of a canvas that is gone, the page can recognise it and
	// give up what it wanted to save (a retry could never work).
	_, getErr := s.GetCanvas(c.ID)
	_, saveErr := s.SaveCanvas(c)
	_, renameErr := s.RenameCanvas(c.ID, "x")
	deleteErr := s.DeleteCanvas(c.ID)
	for _, e := range []error{getErr, saveErr, renameErr, deleteErr} {
		if e == nil || !errors.Is(e, ErrCanvasMissing) || !strings.HasPrefix(e.Error(), CanvasMissingMarker) {
			t.Fatal("not recognisable as missing", e)
		}
		if errors.Is(e, ErrCanvasConflict) || strings.HasPrefix(e.Error(), CanvasConflictMarker) {
			t.Fatal("taken for a conflict", e)
		}
	}
}

func TestSaveCanvasGroupCard(t *testing.T) {
	s := testService(t)
	steppedClock(s)
	c := newCanvas(t, s, "分组画布")
	a := importPNG(t, s, "a.png", tinyPNG())
	sc := scriptCard("s1", "文字稿")
	sh := shotCard("sh1", "s1", 1)
	img := imageCard("img1", a.ID)

	// Valid group card (empty title and 80-rune title) saves and reads back.
	gEmpty := CanvasCard{ID: "g1", Kind: "group", X: -40, Y: -60, W: 500, H: 400}
	gNamed := CanvasCard{ID: "g2", Kind: "group", X: 600, Y: 0, W: 320, H: 240, Title: strings.Repeat("组", 80)}
	doc := c
	doc.Cards = []CanvasCard{gEmpty, gNamed, img, sc, sh}
	saved, e := s.SaveCanvas(doc)
	if e != nil || len(saved.Cards) != 5 {
		t.Fatalf("save valid group failed: %v", e)
	}
	got, e := s.GetCanvas(c.ID)
	if e != nil || got.Cards[0].Kind != "group" || got.Cards[1].Title != gNamed.Title {
		t.Fatalf("get group mismatch: %v %+v", e, got.Cards)
	}

	// Modifying group title or size advances UpdatedAt.
	renamed := saved
	renamed.Cards = append([]CanvasCard(nil), saved.Cards...)
	renamed.Cards[0].Title = "角色参考"
	afterRename, e := s.SaveCanvas(renamed)
	if e != nil || !earlier(saved.UpdatedAt, afterRename.UpdatedAt) {
		t.Fatalf("renaming group did not advance UpdatedAt: %v", e)
	}
	resized := afterRename
	resized.Cards = append([]CanvasCard(nil), afterRename.Cards...)
	resized.Cards[0].W = 620
	afterResize, e := s.SaveCanvas(resized)
	if e != nil || !earlier(afterRename.UpdatedAt, afterResize.UpdatedAt) {
		t.Fatalf("resizing group did not advance UpdatedAt: %v", e)
	}

	// Title > 80 runes or containing control characters is rejected.
	for _, badTitle := range []string{strings.Repeat("组", 81), "第一行\n第二行"} {
		bad := afterResize
		bad.Cards = append([]CanvasCard(nil), afterResize.Cards...)
		bad.Cards[0].Title = badTitle
		if _, e = s.SaveCanvas(bad); e == nil {
			t.Fatalf("expected error for bad group title %q", badTitle)
		}
	}

	// Group card filling other kinds' fields is rejected.
	for _, mutate := range []func(*CanvasCard){
		func(g *CanvasCard) { g.AssetID = a.ID },
		func(g *CanvasCard) { g.Text = "hi" },
		func(g *CanvasCard) { g.ScriptID = "s1" },
		func(g *CanvasCard) { g.Transition = "fade" },
	} {
		bad := afterResize
		bad.Cards = append([]CanvasCard(nil), afterResize.Cards...)
		mutate(&bad.Cards[0])
		if _, e = s.SaveCanvas(bad); e == nil {
			t.Fatal("expected error for group card with foreign field")
		}
	}

	// Non-group cards (image, script, shot) filling Title are rejected.
	for _, idx := range []int{2, 3, 4} {
		bad := afterResize
		bad.Cards = append([]CanvasCard(nil), afterResize.Cards...)
		bad.Cards[idx].Title = "不应该有标题"
		if _, e = s.SaveCanvas(bad); e == nil {
			t.Fatalf("expected error for %s card with Title", bad.Cards[idx].Kind)
		}
	}

	// Links with a group card as From or To are rejected.
	for _, link := range []CanvasLink{
		{ID: "l1", From: "g1", To: "s1", Role: "character"},
		{ID: "l2", From: "g1", To: "sh1", Role: "reference"},
		{ID: "l3", From: "img1", To: "g1", Role: "reference"},
		{ID: "l4", From: "img1", To: "g1", Role: "character"},
	} {
		bad := afterResize
		bad.Links = []CanvasLink{link}
		if _, e = s.SaveCanvas(bad); e == nil {
			t.Fatalf("expected error for link involving group: %+v", link)
		}
	}
}

func TestImportCanvasImage(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "剪贴板画布")
	pngB64 := base64.StdEncoding.EncodeToString(tinyPNG())

	// 1. Valid raw base64 PNG imports as a reference asset into the canvas's ProjectID.
	a, e := s.ImportCanvasImage(c.ID, "paste.png", pngB64)
	if e != nil {
		t.Fatalf("valid ImportCanvasImage failed: %v", e)
	}
	if a.Kind != "reference" || a.ProjectID != c.ProjectID || a.Name != "paste.png" {
		t.Fatalf("unexpected asset metadata: %+v (want project %s)", a, c.ProjectID)
	}
	if page, pe := s.ListAssets(c.ProjectID, 0, 10); pe != nil || page.Total != 1 || page.Items[0].ID != a.ID {
		t.Fatalf("asset not listed under canvas project: %+v, err=%v", page, pe)
	}
	if _, re := s.ReadAsset(a.ID, false); re != nil {
		t.Fatalf("ReadAsset failed: %v", re)
	}

	// 2. Data URL prefix is also accepted.
	a2, e := s.ImportCanvasImage(c.ID, "", "data:image/png;base64,"+pngB64)
	if e != nil || a2.ProjectID != c.ProjectID || a2.Name == "" {
		t.Fatalf("data URL ImportCanvasImage failed: a2=%+v, err=%v", a2, e)
	}

	// 3. Corrupt / invalid base64 or non-image bytes are rejected.
	if _, e = s.ImportCanvasImage(c.ID, "bad.png", "not-valid-base64!!!"); e == nil {
		t.Fatal("expected error for invalid base64")
	}
	if _, e = s.ImportCanvasImage(c.ID, "bad.png", base64.StdEncoding.EncodeToString([]byte("not an image"))); e == nil {
		t.Fatal("expected error for corrupt image bytes")
	}

	// 4. Oversized payload is rejected.
	oversized := strings.Repeat("A", MaxImageBytes*4/3+32)
	if _, e = s.ImportCanvasImage(c.ID, "huge.png", oversized); e == nil {
		t.Fatal("expected error for oversized image data")
	}

	// 5. Missing canvas returns [canvas-missing].
	if _, e = s.ImportCanvasImage("no-such-canvas", "paste.png", pngB64); e == nil || !errors.Is(e, ErrCanvasMissing) || !strings.HasPrefix(e.Error(), CanvasMissingMarker) {
		t.Fatalf("expected [canvas-missing] error, got: %v", e)
	}
}
