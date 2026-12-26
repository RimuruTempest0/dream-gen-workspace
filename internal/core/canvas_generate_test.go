package core

import (
	"strings"
	"testing"
)

// generation is a request as the page records it on the canvas: the words, how
// many images, the 画面比例, the 参考图 and the places kept for the images.
func generation(id, prompt string, count int, ratio string, refs ...string) CanvasGeneration {
	g := CanvasGeneration{ID: id, Prompt: prompt, Count: count, Ratio: ratio, References: refs}
	for i := 0; i < count; i++ {
		g.Slots = append(g.Slots, CanvasSlot{X: float64(i * 320), Y: 40, W: 300, H: 400})
	}
	return g
}

// The limits of "the limits of a request are the program's" in
// frontend/tests/canvas-generate-pure.spec.ts: change both together.
func TestGenerationLimitsAreThePagesLimits(t *testing.T) {
	if maxGenerationCount != 20 || maxGenerationRunes != 2000 || maxCanvasGenerations != 20 {
		t.Fatal(maxGenerationCount, maxGenerationRunes, maxCanvasGenerations)
	}
}

func TestPlanCanvasImageSaysLineSizeAndEstimate(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	c := newCanvas(t, s, "生成")
	c.ImageConnectionID, c.ImageModel, c.Ratio = conn.ID, "test-image", "9:16"
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 3, Ratio: "16:9", References: []string{"a1", "a2"}})
	if e != nil || !plan.Line.Ready || plan.Line.ConnectionID != conn.ID || plan.Line.Model != "test-image" || plan.Line.ConnectionName != conn.Name {
		t.Fatal(plan, e)
	}
	// The size follows the ratio asked for in the window, not the canvas's own.
	if plan.Size != "1792x1024" || plan.Line.Size != "1792x1024" || plan.Images != 3 || plan.References != 2 || plan.Estimate.Images != 3 {
		t.Fatal(plan)
	}
	if plan, e = s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 2, Ratio: "9:16"}); e != nil || plan.Size != "1024x1792" {
		t.Fatal(plan, e)
	}
	for name, in := range map[string]CanvasImageInput{
		"no image":       {Count: 0, Ratio: "1:1"},
		"too many":       {Count: 21, Ratio: "1:1"},
		"bad ratio":      {Count: 1, Ratio: "wide"},
		"five reference": {Count: 1, Ratio: "1:1", References: []string{"1", "2", "3", "4", "5"}},
	} {
		if _, e = s.PlanCanvasImage(c.ID, in); e == nil {
			t.Fatal("accepted:", name)
		}
	}
	if plan, e = s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 20, Ratio: "1:1"}); e != nil || plan.Images != 20 {
		t.Fatal("twenty is the most one request can draw:", plan, e)
	}
}

func TestPlanCanvasImageWithoutAnImageModel(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "没有模型")
	plan, e := s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 2, Ratio: "1:1"})
	if e != nil || plan.Line.Ready {
		t.Fatal("the plan tells the page there is no line:", plan, e)
	}
}

func TestSaveCanvasKeepsGenerationsAndChecksThem(t *testing.T) {
	s := testService(t)
	steppedClock(s)
	c := newCanvas(t, s, "记着")
	c.Generations = []CanvasGeneration{generation("g1", "海边的清晨", 2, "9:16", "asset-1")}
	c.Generations[0].Placed = []string{"asset-9"}
	saved, e := s.SaveCanvas(c)
	if e != nil || len(saved.Generations) != 1 || saved.Generations[0].Prompt != "海边的清晨" || len(saved.Generations[0].Slots) != 2 {
		t.Fatal(saved, e)
	}
	got, _ := s.GetCanvas(c.ID)
	if len(got.Generations) != 1 || got.Generations[0].Placed[0] != "asset-9" || got.Generations[0].References[0] != "asset-1" {
		t.Fatal("not kept:", got.Generations)
	}
	// Only the generations changing is a change of the canvas.
	if got.UpdatedAt == c.UpdatedAt {
		t.Fatal("the canvas did not count as changed")
	}
	good := generation("g2", "x", 2, "1:1")
	bad := map[string]func(g *CanvasGeneration){
		"id":        func(g *CanvasGeneration) { g.ID = "no good!" },
		"empty":     func(g *CanvasGeneration) { g.Prompt = "  " },
		"count":     func(g *CanvasGeneration) { g.Count = 21; g.Slots = make([]CanvasSlot, 21) },
		"slots":     func(g *CanvasGeneration) { g.Slots = g.Slots[:1] },
		"ratio":     func(g *CanvasGeneration) { g.Ratio = "x" },
		"long":      func(g *CanvasGeneration) { g.Prompt = strings.Repeat("长", maxGenerationRunes+1) },
		"refs":      func(g *CanvasGeneration) { g.References = []string{"1", "2", "3", "4", "5"} },
		"slot size": func(g *CanvasGeneration) { g.Slots[0].W = 0 },
		"placed":    func(g *CanvasGeneration) { g.Placed = []string{"a", "b", "c"} },
	}
	for name, f := range bad {
		g := good
		g.Slots = append([]CanvasSlot{}, good.Slots...)
		f(&g)
		saved.Generations = []CanvasGeneration{g}
		if _, e = s.SaveCanvas(saved); e == nil {
			t.Fatal("accepted:", name)
		}
	}
	saved.Generations = []CanvasGeneration{good, good}
	if _, e = s.SaveCanvas(saved); e == nil {
		t.Fatal("the same request twice")
	}
	saved.Generations = nil
	for i := 0; i <= maxCanvasGenerations; i++ {
		saved.Generations = append(saved.Generations, generation(NewID(), "x", 1, "1:1"))
	}
	if _, e = s.SaveCanvas(saved); e == nil {
		t.Fatal("too many requests at once")
	}
}

func TestGenerateCanvasImageDrawsWhatWasRecorded(t *testing.T) {
	s := testService(t)
	fake, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	reference := importPNG(t, s, "参考.png", tinyPNG())
	c := newCanvas(t, s, "生成")
	c.ImageConnectionID, c.ImageModel, c.Ratio = conn.ID, "test-image", "9:16"
	words := "  a red bicycle   leaning on a wall, 窗边的光 "
	request := NewID()
	c.Generations = []CanvasGeneration{generation(request, words, 3, "3:2", reference.ID)}
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	// A request that is not on the canvas is refused, and nothing is drawn.
	if e = s.GenerateCanvasImage(c.ID, "not-recorded"); e == nil {
		t.Fatal("an unrecorded request was sent")
	}
	if tasks, _ := List[Task](s.store, "task"); len(tasks) != 0 {
		t.Fatal("images were queued for a refused request")
	}
	if e = s.GenerateCanvasImage(c.ID, request); e != nil {
		t.Fatal(e)
	}
	var state ShotImageState
	waitFor(t, "three images", func() bool {
		states, e := s.CanvasImageStates([]string{request})
		if e != nil || len(states) != 1 {
			return false
		}
		state = states[0]
		return state.State == "done" && len(state.AssetIDs) == 3
	})
	fake.mu.Lock()
	// The words go to the service as they were written: no line is added.
	if len(fake.prompts) != 3 || fake.prompts[0] != strings.TrimSpace(words) || fake.sizes[0] != "1536x1024" {
		t.Fatal("what the service was asked:", fake.prompts, fake.sizes)
	}
	if fake.edits != 3 { // each of the three images is sent the one reference image
		t.Fatal("reference images sent:", fake.edits)
	}
	fake.mu.Unlock()
	// The images are tasks of the canvas's project (so they are in 作品与素材), asked for by the canvas.
	tasks, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID)
	if len(tasks) != 3 {
		t.Fatal(len(tasks))
	}
	for _, task := range tasks {
		if task.Origin != originCanvas || len(task.References) != 1 || task.References[0] != reference.ID || task.Model != "test-image" {
			t.Fatal("task:", task.Origin, task.References, task.Model)
		}
	}
	for _, id := range state.AssetIDs {
		var a Asset
		if s.store.Get("asset", id, &a) != nil || a.ProjectID != c.ProjectID {
			t.Fatal("asset not in the canvas project", a)
		}
	}
	// Sending the same request again draws nothing more.
	if e = s.GenerateCanvasImage(c.ID, request); e != nil {
		t.Fatal(e)
	}
	if again, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID); len(again) != 3 {
		t.Fatal("drawn twice", len(again))
	}
}

func TestGenerateCanvasImageWithoutALine(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "没有模型")
	c.Generations = []CanvasGeneration{generation("g1", "x", 2, "1:1")}
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if e = s.GenerateCanvasImage(c.ID, "g1"); e == nil || !strings.Contains(e.Error(), "图片模型") {
		t.Fatal("no hint about the image model:", e)
	}
}

func TestShotImagesAreAskedForByTheCanvasToo(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	request := NewID()
	c, _, _ := shotCanvas(t, s, request)
	c.ImageConnectionID, c.ImageModel = conn.ID, "test-image"
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: request}}); e != nil {
		t.Fatal(e)
	}
	tasks, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID)
	if len(tasks) != 2 || tasks[0].Origin != originCanvas || tasks[1].Origin != originCanvas {
		t.Fatal("the shot images carry the canvas's mark:", tasks)
	}
}
