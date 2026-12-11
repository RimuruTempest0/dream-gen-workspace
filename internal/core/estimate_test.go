package core

import (
	"math"
	"testing"
	"time"
)

func TestSuiteEstimateUsesOnlyMeasuredRecords(t *testing.T) {
	s := testService(t)
	c, e := s.SaveConnection(ConnectionInput{Kind: "image", Name: "图片线路 1", BaseURL: "http://127.0.0.1:1/v1", Model: "m", Key: "k"})
	if e != nil {
		t.Fatal(e)
	}
	// Nothing recorded yet: no numbers at all.
	est, e := s.EstimateSuite(c.ID, "m", "1024x1024", 12)
	if e != nil || est.MedianMS != 0 || est.LLMTokens != 0 || est.Cost != 0 {
		t.Fatalf("estimate without records: %+v %v", est, e)
	}
	var full Connection
	s.store.Get("connection", c.ID, &full)
	full.Managed = "image-1"
	s.store.Put("connection", c.ID, full)

	start := time.Now().Add(-time.Hour)
	for i, ms := range []int64{30000, 40000, 50000, 60000} {
		task := Task{ID: NewID(), Status: "succeeded", Model: "m", Size: "1024x1024", Connection: full, UpdatedAt: start.Add(time.Duration(i+1) * time.Minute).UTC().Format(time.RFC3339Nano), Diagnostic: GenerationDiagnostic{ElapsedMS: ms}}
		s.store.Put("task", task.ID, task)
	}
	s.store.Put("llm_call", "a", LLMCall{ID: "a", Kind: "analysis", RunID: "r1", At: Now(), InputTokens: 1000, OutputTokens: 500})
	s.store.Put("llm_call", "b", LLMCall{ID: "b", Kind: "analysis", RunID: "r1", At: Now(), InputTokens: 2000, OutputTokens: 500})
	s.store.Put("llm_call", "c", LLMCall{ID: "c", Kind: "analysis", RunID: "r2", At: Now(), InputTokens: 1000, OutputTokens: 0})
	s.store.Put("llm_call", "d", LLMCall{ID: "d", Kind: "test", At: Now(), InputTokens: 99999})

	s.mu.Lock()
	s.recordUsageLocked(upstreamUsage{at: start, remaining: 1.0, unit: "USD", known: true}, upstreamUsage{at: time.Now(), remaining: 0.6, unit: "USD", known: true})
	s.mu.Unlock()
	est, e = s.EstimateSuite(c.ID, "m", "1024x1024", 12)
	if e != nil {
		t.Fatal(e)
	}
	if est.MedianMS != 50000 || est.DurationSamples != 4 {
		t.Fatalf("duration %+v", est)
	}
	if est.LLMTokens != 2500 || est.LLMRuns != 2 {
		t.Fatalf("tokens %+v", est)
	}
	if math.Abs(est.CostPerImage-0.1) > 1e-9 || math.Abs(est.Cost-1.2) > 1e-9 || est.CostUnit != "USD" {
		t.Fatalf("cost %+v", est)
	}
	// Another size has no measured cost or duration.
	if other, _ := s.EstimateSuite(c.ID, "m", "1536x1024", 12); other.Cost != 0 || other.MedianMS != 0 {
		t.Fatalf("other size %+v", other)
	}
}

func TestMixedImagesDoNotMeasureCost(t *testing.T) {
	s := testService(t)
	c, _ := s.SaveConnection(ConnectionInput{Kind: "image", Name: "图片线路 1", BaseURL: "http://127.0.0.1:1/v1", Model: "m", Key: "k"})
	var full Connection
	s.store.Get("connection", c.ID, &full)
	full.Managed = "image-1"
	s.store.Put("connection", c.ID, full)
	start := time.Now().Add(-time.Hour)
	for i, size := range []string{"1024x1024", "1024x1024", "1536x1024", "1024x1024"} {
		task := Task{ID: NewID(), Status: "succeeded", Model: "m", Size: size, Connection: full, UpdatedAt: start.Add(time.Duration(i+1) * time.Minute).UTC().Format(time.RFC3339Nano)}
		s.store.Put("task", task.ID, task)
	}
	s.mu.Lock()
	s.recordUsageLocked(upstreamUsage{at: start, remaining: 1.0, unit: "USD", known: true}, upstreamUsage{at: time.Now(), remaining: 0.6, unit: "USD", known: true})
	s.mu.Unlock()
	if est, _ := s.EstimateSuite(c.ID, "m", "1024x1024", 12); est.Cost != 0 {
		t.Fatalf("mixed window priced: %+v", est)
	}
}

// seedImageTask records one finished image of model and size that took ms, the way
// the queue does when an image comes back.
func seedImageTask(s *Service, model, size string, ms int64, minutesAgo int) {
	at := time.Now().Add(-time.Duration(minutesAgo) * time.Minute).UTC().Format(time.RFC3339Nano)
	task := Task{ID: NewID(), Status: "succeeded", Model: model, Size: size, UpdatedAt: at, Diagnostic: GenerationDiagnostic{ElapsedMS: ms}}
	s.store.Put("task", task.ID, task)
}

func TestCanvasImageTimingIsEmptyWithoutRecordsOrAnImageModel(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "没有模型")
	seedImageTask(s, "test-image", "1024x1792", 40000, 1)
	// No image service at all: nothing to ask about, and no error.
	got, e := s.CanvasImageTiming(c.ID)
	if e != nil || got != (ImageTiming{}) {
		t.Fatalf("no image model: %+v %v", got, e)
	}
	// A line with no finished image of its model and size yet.
	conn := saveConnection(t, s, "http://127.0.0.1:1/v1")
	c.ImageConnectionID, c.ImageModel = conn.ID, "never-used"
	c, e = s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if got, e = s.CanvasImageTiming(c.ID); e != nil || got != (ImageTiming{}) {
		t.Fatalf("no records: %+v %v", got, e)
	}
	if _, e = s.CanvasImageTiming("missing-canvas"); e == nil {
		t.Fatal("an unknown canvas is an error, not an empty answer")
	}
}

func TestCanvasImageTimingIsTheMedianOfTheLinesOwnRecords(t *testing.T) {
	s := testService(t)
	conn := saveConnection(t, s, "http://127.0.0.1:1/v1")
	c := newCanvas(t, s, "耗时")
	c.ImageConnectionID, c.ImageModel, c.Ratio = conn.ID, "model-a", "9:16"
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	for i, ms := range []int64{30000, 60000, 40000} {
		seedImageTask(s, "model-a", "1024x1792", ms, i+1)
	}
	// Records that must not count: another model, another size, a failed image,
	// one that never measured its time.
	seedImageTask(s, "model-b", "1024x1792", 1000, 1)
	seedImageTask(s, "model-a", "1024x1024", 2000, 1)
	failed := Task{ID: NewID(), Status: "failed", Model: "model-a", Size: "1024x1792", UpdatedAt: Now(), Diagnostic: GenerationDiagnostic{ElapsedMS: 3000}}
	s.store.Put("task", failed.ID, failed)
	seedImageTask(s, "model-a", "1024x1792", 0, 1)

	got, e := s.CanvasImageTiming(c.ID)
	if e != nil || got.MedianMS != 40000 || got.Samples != 3 {
		t.Fatalf("model-a at 1024x1792: %+v %v", got, e)
	}

	// Another model on the canvas: only that model's records.
	c.ImageModel = "model-b"
	c, e = s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if got, e = s.CanvasImageTiming(c.ID); e != nil || got.MedianMS != 1000 || got.Samples != 1 {
		t.Fatalf("model-b: %+v %v", got, e)
	}

	// Another 画面比例 means another size: only that size's records.
	c.ImageModel, c.Ratio = "model-a", "1:1"
	c, e = s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if got, e = s.CanvasImageTiming(c.ID); e != nil || got.MedianMS != 2000 || got.Samples != 1 {
		t.Fatalf("model-a at 1024x1024: %+v %v", got, e)
	}
}

func TestCanvasImageTimingUsesTheHostedLine(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	cust := writeCustomer(t, relay.URL, 2, 1, "line-image-1", nil)
	massMarket(t)
	s := testService(t)
	if e := s.LoadLicense(cust.dir); e != nil {
		t.Fatal(e)
	}
	c := newCanvas(t, s, "托管")
	line, e := s.ResolveCanvasImageLine(c.ID)
	if e != nil || !line.Ready {
		t.Fatal("the hosted edition has the provider's line:", line, e)
	}
	seedImageTask(s, line.Model, line.Size, 25000, 1)
	seedImageTask(s, line.Model, line.Size, 35000, 2)
	got, e := s.CanvasImageTiming(c.ID)
	if e != nil || got.Samples != 2 || got.MedianMS != 35000 {
		t.Fatalf("hosted line: %+v %v", got, e)
	}
}
