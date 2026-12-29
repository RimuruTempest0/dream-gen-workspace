package core

// The cards that generate (0.9.18): 出图卡片, 视频卡片 and 音频卡片 in the canvas
// document, and the "input" links into them.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// The page cuts a prompt at GEN_PROMPT_MAX (frontend/src/canvas/gen.ts) and the
// program refuses it past these: the two are the same numbers.
func TestCanvasPromptLimitsAreThePages(t *testing.T) {
	source, e := os.ReadFile(filepath.Join("..", "..", "frontend", "src", "canvas", "gen.ts"))
	if e != nil {
		t.Fatal(e)
	}
	_, block, found := strings.Cut(string(source), "export const GEN_PROMPT_MAX")
	block, _, ok := strings.Cut(block, "};")
	if !found || !ok {
		t.Fatal("GEN_PROMPT_MAX is not where it was")
	}
	got := map[string]int{}
	for _, m := range regexp.MustCompile(`(\w+): (\d+),`).FindAllStringSubmatch(block, -1) {
		got[m[1]], _ = strconv.Atoi(m[2])
	}
	want := map[string]int{cardImageGen: maxGenPromptRunes, cardVideoGen: maxVideoPromptRunes, cardAudioGen: maxAudioPromptRunes}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("the page:", got, "the program:", want)
	}
}

func genCard(id, kind string) CanvasCard {
	return CanvasCard{ID: id, Kind: kind, X: 0, Y: 0, W: 320, H: 300}
}

func inputLink(from, to string) CanvasLink {
	return CanvasLink{ID: "l-" + from + "-" + to, From: from, To: to, Role: "input"}
}

// genCanvas is a canvas to save documents into: save gives the document the
// stored revision, so every call is judged on its content only.
func genCanvas(t *testing.T) (s *Service, c Canvas, save func([]CanvasCard, ...CanvasLink) (Canvas, error)) {
	t.Helper()
	s = testService(t)
	steppedClock(s)
	c = newCanvas(t, s, "生成")
	save = func(cards []CanvasCard, links ...CanvasLink) (Canvas, error) {
		now, e := s.GetCanvas(c.ID)
		if e != nil {
			t.Fatal(e)
		}
		now.Cards, now.Links = cards, links
		return s.SaveCanvas(now)
	}
	return s, c, save
}

func numbered(prefix string, n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("%s%d", prefix, i)
	}
	return out
}

func TestSaveCanvasGeneratingCardFields(t *testing.T) {
	s, _, save := genCanvas(t)
	card := func(kind string, f func(*CanvasCard)) CanvasCard {
		c := genCard("g1", kind)
		f(&c)
		return c
	}
	long := func(n int) string { return strings.Repeat("长", n) }
	lists := func(kind string) (string, []any) {
		switch kind {
		case "imagegen":
			return "canvas.imagegen.lists", []any{"candidates", 24, "requests", 8}
		case "videogen":
			return "canvas.videogen.lists", []any{"clips", 6, "requests", 8}
		}
		return "canvas.audiogen.lists", []any{"audios", 12, "requests", 8}
	}
	type rule struct {
		name, kind string
		ok, bad    func(*CanvasCard)
		key        string
		args       []any
	}
	rules := []rule{
		{"prompt of an 出图卡片", "imagegen", func(c *CanvasCard) { c.Prompt = long(2000) }, func(c *CanvasCard) { c.Prompt = long(2001) }, "canvas.gen.prompt", []any{"max", 2000}},
		{"prompt of a 视频卡片", "videogen", func(c *CanvasCard) { c.Prompt = long(6000) }, func(c *CanvasCard) { c.Prompt = long(6001) }, "canvas.gen.prompt", []any{"max", 6000}},
		{"text of an 音频卡片", "audiogen", func(c *CanvasCard) { c.Prompt = long(3000) }, func(c *CanvasCard) { c.Prompt = long(3001) }, "canvas.gen.prompt", []any{"max", 3000}},
		{"count", "imagegen", func(c *CanvasCard) { c.Count = 4 }, func(c *CanvasCard) { c.Count = 5 }, "canvas.imagegen.count", []any{"max", 4}},
		{"count below nothing", "imagegen", func(c *CanvasCard) { c.Count = 1 }, func(c *CanvasCard) { c.Count = -1 }, "canvas.imagegen.count", []any{"max", 4}},
		{"ratio of an 出图卡片", "imagegen", func(c *CanvasCard) { c.Ratio = "16:9" }, func(c *CanvasCard) { c.Ratio = "wide" }, "canvas.gen.ratio", nil},
		{"ratio of a 视频卡片", "videogen", func(c *CanvasCard) { c.Ratio = "1:1" }, func(c *CanvasCard) { c.Ratio = "0:1" }, "canvas.gen.ratio", nil},
		{"candidates", "imagegen", func(c *CanvasCard) { c.Candidates = numbered("a", 24) }, func(c *CanvasCard) { c.Candidates = numbered("a", 25) }, "", nil},
		{"candidate twice", "imagegen", func(c *CanvasCard) { c.Candidates = []string{"a", "b"} }, func(c *CanvasCard) { c.Candidates = []string{"a", "a"} }, "", nil},
		{"candidate id", "imagegen", func(c *CanvasCard) { c.Candidates = []string{"a"} }, func(c *CanvasCard) { c.Candidates = []string{"../a"} }, "", nil},
		{"chosen picture", "imagegen", func(c *CanvasCard) { c.Candidates, c.Chosen = []string{"a", "b"}, "a" }, func(c *CanvasCard) { c.Candidates, c.Chosen = []string{"a"}, "b" }, "canvas.imagegen.chosen", nil},
		{"picture requests", "imagegen", func(c *CanvasCard) { c.Requests = numbered("r", 8) }, func(c *CanvasCard) { c.Requests = numbered("r", 9) }, "", nil},
		{"picture request twice", "imagegen", func(c *CanvasCard) { c.Requests = []string{"r", "q"} }, func(c *CanvasCard) { c.Requests = []string{"r", "r"} }, "", nil},
		{"missed", "imagegen", func(c *CanvasCard) { c.Missed = 32 }, func(c *CanvasCard) { c.Missed = 33 }, "canvas.imagegen.missed", []any{"max", 32}},
		{"missed below nothing", "imagegen", func(c *CanvasCard) { c.Missed = 1 }, func(c *CanvasCard) { c.Missed = -1 }, "canvas.imagegen.missed", []any{"max", 32}},
		{"shortest video", "videogen", func(c *CanvasCard) { c.Seconds = 3 }, func(c *CanvasCard) { c.Seconds = 2 }, "canvas.videogen.seconds", []any{"min", 3, "max", 15}},
		{"longest video", "videogen", func(c *CanvasCard) { c.Seconds = 15 }, func(c *CanvasCard) { c.Seconds = 16 }, "canvas.videogen.seconds", []any{"min", 3, "max", 15}},
		{"clips", "videogen", func(c *CanvasCard) { c.Clips = numbered("v", 6) }, func(c *CanvasCard) { c.Clips = numbered("v", 7) }, "", nil},
		{"clip twice", "videogen", func(c *CanvasCard) { c.Clips = []string{"v", "w"} }, func(c *CanvasCard) { c.Clips = []string{"v", "v"} }, "", nil},
		{"chosen clip", "videogen", func(c *CanvasCard) { c.Clips, c.ChosenClip = []string{"v"}, "v" }, func(c *CanvasCard) { c.Clips, c.ChosenClip = []string{"v"}, "w" }, "canvas.videogen.chosen", nil},
		{"clip requests", "videogen", func(c *CanvasCard) { c.ClipRequests = numbered("r", 8) }, func(c *CanvasCard) { c.ClipRequests = numbered("r", 9) }, "", nil},
		{"clip request id", "videogen", func(c *CanvasCard) { c.ClipRequests = []string{"r"} }, func(c *CanvasCard) { c.ClipRequests = []string{strings.Repeat("r", 65)} }, "", nil},
		{"voice stella", "audiogen", func(c *CanvasCard) { c.Voice = "stella" }, func(c *CanvasCard) { c.Voice = "female" }, "canvas.audiogen.voice", nil},
		{"voice tide", "audiogen", func(c *CanvasCard) { c.Voice = "tide" }, func(c *CanvasCard) { c.Voice = "Tide" }, "canvas.audiogen.voice", nil},
		{"audios", "audiogen", func(c *CanvasCard) { c.Audios = numbered("s", 12) }, func(c *CanvasCard) { c.Audios = numbered("s", 13) }, "", nil},
		{"audio twice", "audiogen", func(c *CanvasCard) { c.Audios = []string{"s", "t"} }, func(c *CanvasCard) { c.Audios = []string{"s", "s"} }, "", nil},
		{"audio id", "audiogen", func(c *CanvasCard) { c.Audios = []string{"s"} }, func(c *CanvasCard) { c.Audios = []string{"a/b"} }, "", nil},
		{"chosen audio", "audiogen", func(c *CanvasCard) { c.Audios, c.ChosenAudio = []string{"s"}, "s" }, func(c *CanvasCard) { c.Audios, c.ChosenAudio = []string{"s"}, "t" }, "canvas.audiogen.chosen", nil},
		{"audio requests", "audiogen", func(c *CanvasCard) { c.AudioRequests = numbered("r", 8) }, func(c *CanvasCard) { c.AudioRequests = numbered("r", 9) }, "", nil},
		{"audio request twice", "audiogen", func(c *CanvasCard) { c.AudioRequests = []string{"r", "q"} }, func(c *CanvasCard) { c.AudioRequests = []string{"r", "r"} }, "", nil},
	}
	for _, r := range rules {
		key, args := r.key, r.args
		if key == "" {
			key, args = lists(r.kind)
		}
		if _, e := save([]CanvasCard{card(r.kind, r.ok)}); e != nil {
			t.Error(r.name, "refused:", e)
		}
		if _, e := save([]CanvasCard{card(r.kind, r.bad)}); e == nil {
			t.Error(r.name, "accepted")
		} else if e.Error() != s.msg(key, args...) {
			t.Error(r.name, "refused for another reason:", e)
		}
	}
	// A card nothing was written on, with every field at its default.
	for _, kind := range []string{"imagegen", "videogen", "audiogen"} {
		if _, e := save([]CanvasCard{genCard("g1", kind)}); e != nil {
			t.Error("an empty", kind, "refused:", e)
		}
	}
}

func TestSaveCanvasKeepsFieldsToTheirKind(t *testing.T) {
	s, _, save := genCanvas(t)
	asset := NewID()
	// One card of every kind; the script is first so shot and film can name it.
	all := func() []CanvasCard {
		film := CanvasCard{ID: "f1", Kind: "film", W: 340, H: 300, ScriptID: "s1"}
		return []CanvasCard{scriptCard("s1", "稿"), shotCard("h1", "s1", 1), film, imageCard("i1", asset), genCard("p1", "group"),
			genCard("g1", "imagegen"), genCard("v1", "videogen"), genCard("a1", "audiogen")}
	}
	if _, e := save(all()); e != nil {
		t.Fatal(e)
	}
	kinds := []string{"script", "shot", "film", "image", "group", "imagegen", "videogen", "audiogen"}
	for _, f := range []struct {
		name  string
		kinds string // the kinds the field belongs to
		set   func(*CanvasCard)
	}{
		{"prompt", "imagegen videogen audiogen", func(c *CanvasCard) { c.Prompt = "x" }},
		{"count", "imagegen", func(c *CanvasCard) { c.Count = 1 }},
		{"ratio", "imagegen videogen", func(c *CanvasCard) { c.Ratio = "1:1" }},
		{"voice", "audiogen", func(c *CanvasCard) { c.Voice = "tide" }},
		{"audios", "audiogen", func(c *CanvasCard) { c.Audios = []string{"s"} }},
		{"chosenAudio", "audiogen", func(c *CanvasCard) { c.ChosenAudio = "s" }},
		{"audioRequests", "audiogen", func(c *CanvasCard) { c.AudioRequests = []string{"r"} }},
		{"candidates", "shot imagegen", func(c *CanvasCard) { c.Candidates = []string{"a"} }},
		{"chosen", "shot imagegen", func(c *CanvasCard) { c.Chosen = "a" }},
		{"requests", "shot imagegen", func(c *CanvasCard) { c.Requests = []string{"r"} }},
		{"missed", "shot imagegen", func(c *CanvasCard) { c.Missed = 1 }},
		{"seconds", "shot videogen", func(c *CanvasCard) { c.Seconds = 5 }},
		{"clips", "shot videogen", func(c *CanvasCard) { c.Clips = []string{"v"} }},
		{"chosenClip", "shot videogen", func(c *CanvasCard) { c.ChosenClip = "v" }},
		{"clipRequests", "shot videogen", func(c *CanvasCard) { c.ClipRequests = []string{"r"} }},
		{"text", "script", func(c *CanvasCard) { c.Text = "x" }},
		{"visual", "shot", func(c *CanvasCard) { c.Visual = "x" }},
		{"narration", "shot", func(c *CanvasCard) { c.Narration = "x" }},
		{"order", "shot", func(c *CanvasCard) { c.Order = 1 }},
		{"check", "shot", func(c *CanvasCard) { c.Check = true }},
		{"assetID", "image", func(c *CanvasCard) { c.AssetID = asset }},
		{"title", "film group", func(c *CanvasCard) { c.Title = "x" }},
		{"scriptID", "shot film", func(c *CanvasCard) { c.ScriptID = "s1" }},
		{"films", "film", func(c *CanvasCard) { c.Films = []string{"m"} }},
	} {
		for i, kind := range kinds {
			if slices.Contains(strings.Fields(f.kinds), kind) {
				continue
			}
			cards := all()
			f.set(&cards[i])
			if _, e := save(cards); e == nil {
				t.Error(f.name, "accepted on a", kind, "card")
			} else if e.Error() != s.msg("canvas.card.fields") {
				t.Error(f.name, "on a", kind, "card refused for another reason:", e)
			}
		}
	}
}

func TestSaveCanvasGeneratingCardLimit(t *testing.T) {
	s, _, save := genCanvas(t)
	of := func(kind string, n int) (out []CanvasCard) {
		for _, id := range numbered(kind, n) {
			out = append(out, genCard(id, kind))
		}
		return out
	}
	all := slices.Concat(of("imagegen", 60), of("videogen", 60), of("audiogen", 60))
	if _, e := save(all); e != nil {
		t.Fatal("60 of each kind refused:", e)
	}
	for _, kind := range []string{"imagegen", "videogen", "audiogen"} {
		if _, e := save(of(kind, 61)); e == nil || e.Error() != s.msg("canvas.gen.max", "max", 60) {
			t.Error("61", kind, "cards:", e)
		}
	}
}

// linkDeck is one card of every kind, under the kind's name.
func linkDeck() []CanvasCard {
	asset := NewID()
	image := imageCard("image", asset)
	film := CanvasCard{ID: "film", Kind: "film", W: 340, H: 300, ScriptID: "script"}
	return []CanvasCard{image, scriptCard("script", ""), shotCard("shot", "script", 1), film, genCard("group", "group"),
		genCard("imagegen", "imagegen"), genCard("videogen", "videogen"), genCard("audiogen", "audiogen")}
}

func TestSaveCanvasInputLinkTable(t *testing.T) {
	s, _, save := genCanvas(t)
	// Two of the kinds that can be linked into their own kind.
	deck := append(linkDeck(), genCard("imagegen2", "imagegen"))
	// An empty 文字稿 and an 出图卡片 with no picture may be linked already.
	allowed := []string{
		"image>imagegen", "image>videogen",
		"imagegen>videogen", "imagegen>imagegen2",
		"script>imagegen", "script>videogen", "script>audiogen",
	}
	var tried []string
	for _, from := range linkDeck() {
		for _, to := range deck {
			if from.ID == to.ID || (to.ID == "imagegen2" && from.ID != "imagegen") {
				continue
			}
			pair := from.ID + ">" + to.ID
			tried = append(tried, pair)
			_, e := save(deck, inputLink(from.ID, to.ID))
			switch {
			case slices.Contains(allowed, pair):
				if e != nil {
					t.Error(pair, "refused:", e)
				}
			case e == nil:
				t.Error(pair, "accepted")
			case e.Error() != s.msg("canvas.link.inputKinds"):
				t.Error(pair, "refused for another reason:", e)
			}
		}
	}
	for _, pair := range allowed {
		if !slices.Contains(tried, pair) {
			t.Error(pair, "was not tried")
		}
	}
	// The older roles have not grown: neither goes into a card that generates.
	for _, role := range []string{"reference", "character"} {
		for _, to := range []string{"imagegen", "videogen", "audiogen"} {
			if _, e := save(deck, CanvasLink{ID: "l1", From: "image", To: to, Role: role}); e == nil || e.Error() != s.msg("canvas.link.kinds") {
				t.Error(role, "into", to, e)
			}
		}
	}
	for name, l := range map[string]struct {
		link CanvasLink
		key  string
	}{
		"to itself":    {inputLink("imagegen", "imagegen"), "canvas.link.invalid"},
		"from nowhere": {inputLink("zzz", "imagegen"), "canvas.link.invalid"},
		"odd role":     {CanvasLink{ID: "l1", From: "image", To: "imagegen", Role: "Input"}, "canvas.link.role"},
	} {
		if _, e := save(deck, l.link); e == nil || e.Error() != s.msg(l.key) {
			t.Error(name, e)
		}
	}
	twice := inputLink("image", "imagegen")
	twice.ID = "l2"
	if _, e := save(deck, inputLink("image", "imagegen"), twice); e == nil || e.Error() != s.msg("canvas.link.duplicate") {
		t.Error("the same link twice", e)
	}
}

func TestSaveCanvasInputLinkCaps(t *testing.T) {
	s, _, save := genCanvas(t)
	into := func(to string, images, outputs, scripts int) (cards []CanvasCard, links []CanvasLink) {
		cards = []CanvasCard{genCard("to", to)}
		add := func(c CanvasCard) {
			cards = append(cards, c)
			links = append(links, inputLink(c.ID, "to"))
		}
		asset := NewID() // one picture on many cards still counts as many references
		for _, id := range numbered("i", images) {
			add(imageCard(id, asset))
		}
		for _, id := range numbered("g", outputs) {
			add(genCard(id, "imagegen"))
		}
		for _, id := range numbered("s", scripts) {
			add(scriptCard(id, "稿"))
		}
		return cards, links
	}
	for _, c := range []struct {
		to                       string
		images, outputs, scripts int
		key                      string
		max                      int
	}{
		{"imagegen", 4, 0, 3, "", 0},
		{"imagegen", 2, 2, 0, "", 0},
		{"imagegen", 5, 0, 0, "canvas.link.pictures", 4},
		{"imagegen", 3, 2, 0, "canvas.link.pictures", 4},
		{"imagegen", 0, 0, 4, "canvas.link.texts", 3},
		{"videogen", 9, 0, 3, "", 0},
		{"videogen", 5, 4, 0, "", 0},
		{"videogen", 10, 0, 0, "canvas.link.pictures", 9},
		{"videogen", 0, 0, 4, "canvas.link.texts", 3},
		{"audiogen", 0, 0, 3, "", 0},
		{"audiogen", 0, 0, 4, "canvas.link.texts", 3},
	} {
		cards, links := into(c.to, c.images, c.outputs, c.scripts)
		_, e := save(cards, links...)
		switch {
		case c.key == "" && e != nil:
			t.Error(c, "refused:", e)
		case c.key != "" && (e == nil || e.Error() != s.msg(c.key, "max", c.max)):
			t.Error(c, "not refused for its cap:", e)
		}
	}
}

func TestSaveCanvasRefusesACircleOfImageCards(t *testing.T) {
	s, _, save := genCanvas(t)
	cards := []CanvasCard{genCard("a", "imagegen"), genCard("b", "imagegen"), genCard("c", "imagegen"), genCard("d", "imagegen")}
	diamond := []CanvasLink{inputLink("a", "b"), inputLink("a", "c"), inputLink("b", "d"), inputLink("c", "d")}
	if _, e := save(cards, diamond...); e != nil {
		t.Fatal("two ways to the same card are not a circle:", e)
	}
	for name, links := range map[string][]CanvasLink{
		"two cards":   {inputLink("a", "b"), inputLink("b", "a")},
		"three cards": {inputLink("a", "b"), inputLink("b", "c"), inputLink("c", "a")},
		"behind":      append(slices.Clone(diamond), inputLink("d", "b")),
	} {
		if _, e := save(cards, links...); e == nil || e.Error() != s.msg("canvas.link.cycle") {
			t.Error(name, e)
		}
	}
}

func TestGenInputsFollowTheOrderOfTheLinks(t *testing.T) {
	s, _, save := genCanvas(t)
	drawn := genCard("g1", "imagegen")
	drawn.Candidates = []string{"old", "new"}
	cards := []CanvasCard{imageCard("i1", "a1"), scriptCard("s1", "一"), scriptCard("s2", "二"), drawn, genCard("g2", "imagegen"), genCard("v1", "videogen")}
	links := []CanvasLink{inputLink("s2", "v1"), inputLink("g1", "v1"), inputLink("i1", "g2"), inputLink("i1", "v1"), inputLink("s1", "v1")}
	saved, e := save(cards, links...)
	if e != nil {
		t.Fatal(e)
	}
	of := func(c Canvas) (pictures, texts []string) {
		p, x := c.genInputs("v1")
		for _, card := range p {
			pictures = append(pictures, card.picture())
		}
		for _, card := range x {
			texts = append(texts, card.Text)
		}
		return pictures, texts
	}
	if p, x := of(saved); !slices.Equal(p, []string{"new", "a1"}) || !slices.Equal(x, []string{"二", "一"}) {
		t.Fatal(p, x)
	}
	// The order is part of the canvas: changing it is a change.
	slices.Reverse(links)
	cards[3].Chosen = "old"
	turned, e := save(cards, links...)
	if e != nil || turned.UpdatedAt == saved.UpdatedAt {
		t.Fatal(turned.UpdatedAt, e)
	}
	if p, x := of(turned); !slices.Equal(p, []string{"a1", "old"}) || !slices.Equal(x, []string{"一", "二"}) {
		t.Fatal(p, x)
	}
	again, e := save(cards, links...)
	if e != nil || again.UpdatedAt != turned.UpdatedAt {
		t.Fatal("an unchanged save moved the canvas", e)
	}
	if got, e := s.GetCanvas(saved.ID); e != nil || !slices.Equal(got.Links, links) {
		t.Fatal(got.Links, e)
	}
}

func TestSaveCanvasCountsEveryGenFieldAsAChange(t *testing.T) {
	s, c, save := genCanvas(t)
	cards := []CanvasCard{genCard("g1", "imagegen"), genCard("v1", "videogen"), genCard("a1", "audiogen")}
	last, e := save(cards)
	if e != nil {
		t.Fatal(e)
	}
	for _, step := range []struct {
		name string
		card int
		set  func(*CanvasCard)
	}{
		{"prompt", 0, func(c *CanvasCard) { c.Prompt = "一只猫" }},
		{"count", 0, func(c *CanvasCard) { c.Count = 2 }},
		{"ratio", 0, func(c *CanvasCard) { c.Ratio = "1:1" }},
		{"candidates", 0, func(c *CanvasCard) { c.Candidates = []string{"a", "b"} }},
		{"chosen", 0, func(c *CanvasCard) { c.Chosen = "a" }},
		{"requests", 0, func(c *CanvasCard) { c.Requests = []string{"r"} }},
		{"missed", 0, func(c *CanvasCard) { c.Missed = 1 }},
		{"seconds", 1, func(c *CanvasCard) { c.Seconds = 8 }},
		{"clips", 1, func(c *CanvasCard) { c.Clips = []string{"v"} }},
		{"chosenClip", 1, func(c *CanvasCard) { c.ChosenClip = "v" }},
		{"clipRequests", 1, func(c *CanvasCard) { c.ClipRequests = []string{"r"} }},
		{"voice", 2, func(c *CanvasCard) { c.Voice = "stella" }},
		{"audios", 2, func(c *CanvasCard) { c.Audios = []string{"s"} }},
		{"chosenAudio", 2, func(c *CanvasCard) { c.ChosenAudio = "s" }},
		{"audioRequests", 2, func(c *CanvasCard) { c.AudioRequests = []string{"r"} }},
	} {
		step.set(&cards[step.card])
		next, e := save(cards)
		if e != nil || next.UpdatedAt == last.UpdatedAt {
			t.Fatal(step.name, "is not counted as a change", e)
		}
		same, e := save(cards)
		if e != nil || same.UpdatedAt != next.UpdatedAt || same.Revision != next.Revision+1 {
			t.Fatal(step.name, "moved the canvas without a change", e)
		}
		last = same
	}
	got, e := s.GetCanvas(c.ID)
	if e != nil || !slices.EqualFunc(got.Cards, cards, CanvasCard.same) {
		t.Fatal(got.Cards, e)
	}
}

// The names the page reads and writes; zero values are left out.
func TestGeneratingCardJSONNames(t *testing.T) {
	bare, _ := json.Marshal(genCard("g1", "imagegen"))
	if string(bare) != `{"id":"g1","kind":"imagegen","x":0,"y":0,"w":320,"h":300}` {
		t.Fatal(string(bare))
	}
	full := genCard("g1", "audiogen")
	full.Prompt, full.Count, full.Ratio, full.Voice = "p", 2, "1:1", "tide"
	full.Audios, full.ChosenAudio, full.AudioRequests = []string{"s"}, "s", []string{"r"}
	b, _ := json.Marshal(full)
	want := `,"prompt":"p","count":2,"ratio":"1:1","voice":"tide","audios":["s"],"chosenAudio":"s","audioRequests":["r"]}`
	if !strings.HasSuffix(string(b), want) {
		t.Fatal(string(b))
	}
}

// A canvas saved by 0.9.17 has none of the new fields, and saving it as it is
// adds none and is no change.
func TestSaveCanvasLeavesAnOlderDocumentAlone(t *testing.T) {
	s := testService(t)
	steppedClock(s)
	cards := `[{"id":"i1","kind":"image","x":0,"y":0,"w":300,"h":200,"assetID":"a1"},` +
		`{"id":"s1","kind":"script","x":400,"y":0,"w":380,"h":480,"text":"稿","look":"水彩","pace":"compact","shotCount":2},` +
		`{"id":"h1","kind":"shot","x":800,"y":0,"w":340,"h":420,"scriptID":"s1","order":1,"narration":"旁白","visual":"画面","seconds":5,"candidates":["a1","a2"],"chosen":"a2","requests":["r1"],"missed":1,"clips":["v1"],"chosenClip":"v1","clipRequests":["r2"]},` +
		`{"id":"f1","kind":"film","x":1200,"y":0,"w":340,"h":300,"scriptID":"s1","title":"片头","transition":"cut","subtitles":"off","musicID":"m1","musicName":"曲","musicVolume":0,"films":["x1"],"chosenFilm":"x1"},` +
		`{"id":"p1","kind":"group","x":-40,"y":-40,"w":900,"h":600,"title":"一组"}]`
	links := `[{"id":"l1","from":"i1","to":"s1","role":"character"},{"id":"l2","from":"i1","to":"h1","role":"reference"}]`
	doc := `{"id":"c1","name":"旧画布","projectID":"p","ratio":"9:16","viewport":{"x":0,"y":0,"k":1},"cards":` + cards + `,"links":` + links +
		`,"revision":7,"createdAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-02T00:00:00Z"}`
	if e := s.store.Put("canvas", "c1", json.RawMessage(doc)); e != nil {
		t.Fatal(e)
	}
	c, e := s.GetCanvas("c1")
	if e != nil {
		t.Fatal(e)
	}
	saved, e := s.SaveCanvas(c)
	if e != nil || saved.Revision != 8 || saved.UpdatedAt != "2026-12-02T00:00:00Z" {
		t.Fatal(saved.Revision, saved.UpdatedAt, e)
	}
	var stored struct{ Cards, Links any }
	if e = s.store.Get("canvas", "c1", &stored); e != nil {
		t.Fatal(e)
	}
	var wantCards, wantLinks any
	if e = json.Unmarshal([]byte(cards), &wantCards); e != nil {
		t.Fatal(e)
	}
	if e = json.Unmarshal([]byte(links), &wantLinks); e != nil {
		t.Fatal(e)
	}
	if !reflect.DeepEqual(stored.Cards, wantCards) || !reflect.DeepEqual(stored.Links, wantLinks) {
		t.Fatal("an unchanged old canvas was rewritten", stored)
	}
	saved.Cards[0].X = 10
	if moved, e := s.SaveCanvas(saved); e != nil || moved.UpdatedAt == "2026-12-02T00:00:00Z" {
		t.Fatal("a change did not move the canvas", e)
	}
}

func TestListCanvasesCoversWithAGeneratedPicture(t *testing.T) {
	s, _, save := genCanvas(t)
	cover := func(cards ...CanvasCard) string {
		t.Helper()
		if _, e := save(cards); e != nil {
			t.Fatal(e)
		}
		list, e := s.ListCanvases()
		if e != nil || len(list) != 1 {
			t.Fatal(list, e)
		}
		return list[0].CoverAssetID
	}
	empty := genCard("g0", "imagegen")
	newest := genCard("g1", "imagegen")
	newest.Candidates = []string{"old", "new"}
	chosen := newest
	chosen.ID, chosen.Chosen = "g2", "old"
	for name, got := range map[string][2]string{
		"no picture yet":         {cover(empty), ""},
		"the newest":             {cover(empty, newest), "new"},
		"the chosen one":         {cover(chosen, newest), "old"},
		"an image card is first": {cover(newest, imageCard("i1", "img")), "img"},
	} {
		if got[0] != got[1] {
			t.Error(name, got)
		}
	}
}

// A shot may take over its own failed request, never one of an 出图卡片.
func TestAShotDoesNotTakeOverAnImageCardsRequest(t *testing.T) {
	card := genCard("g1", "imagegen")
	card.Requests = []string{"r1"}
	shot := shotCard("h1", "s1", 1)
	shot.Requests = []string{"r2"}
	c := Canvas{Cards: []CanvasCard{card, shot}}
	if !onAnotherShot(c, "h1", "r1") || onAnotherShot(c, "h1", "r2") {
		t.Fatal("the requests of the two cards were mixed up")
	}
}

// A backup carries the videos of a 视频卡片 like those of a shot.
func TestBackupKeepsTheClipsOfAVideoCard(t *testing.T) {
	s, _, save := genCanvas(t)
	card := genCard("v1", "videogen")
	card.Clips, card.ClipRequests = []string{"kept"}, []string{"asked"}
	if _, e := save([]CanvasCard{card}); e != nil {
		t.Fatal(e)
	}
	for _, task := range []VideoTask{
		{ID: "kept", RequestID: "before", Status: "succeeded"},
		{ID: "arrived", RequestID: "asked", Status: "succeeded"},
		{ID: "dropped", RequestID: "gone", Status: "succeeded"},
	} {
		if e := s.store.Put("video_task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	held, e := heldClipTasks(s.store)
	if e != nil || !reflect.DeepEqual(held, map[string]bool{"kept": true, "arrived": true}) {
		t.Fatal(held, e)
	}
}
