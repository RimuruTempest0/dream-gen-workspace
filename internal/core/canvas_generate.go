package core

// 生成图片 on the canvas (0.9.8): a picture drawn from a few words, in a small
// window of the canvas, not from a shot. The shape is that of the shots'
// images: a plan (line, size, estimate) for the confirmation, then a request.
// The page writes the request on the canvas first (a CanvasGeneration, with the
// places kept for the images) and saves; GenerateCanvasImage reads what was
// recorded and draws it through the ordinary image queue, so the images are in
// 作品与素材 like every other and the request can be found again by its id
// (CanvasImageStates).

import (
	"slices"
	"strings"
	"unicode/utf8"
)

// The limits of a request: one request draws at most as many images as the queue
// takes at once, with as many 参考图 as a shot's; the words are the customer's own,
// whatever the language.
const (
	maxGenerationCount   = 20
	maxGenerationRunes   = 2000
	maxCanvasGenerations = 20
)

// CanvasSlot is a place kept on the canvas for one image that is being made.
type CanvasSlot struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// CanvasGeneration is a request to draw pictures from words, recorded on the
// canvas: ID is the request id (made by the page), Prompt what the customer wrote
// (never changed), Ratio the 画面比例, References the assets of the 参考图 and Slots
// the places kept for the Count images, in the order they arrive. Placed are the
// images that have become cards already, so one is never put on twice.
type CanvasGeneration struct {
	ID         string       `json:"id"`
	Prompt     string       `json:"prompt"`
	Count      int          `json:"count"`
	Ratio      string       `json:"ratio"`
	References []string     `json:"references,omitempty"`
	Slots      []CanvasSlot `json:"slots"`
	Placed     []string     `json:"placed,omitempty"`
}

func (a CanvasGeneration) same(b CanvasGeneration) bool {
	return a.ID == b.ID && a.Prompt == b.Prompt && a.Count == b.Count && a.Ratio == b.Ratio &&
		slices.Equal(a.References, b.References) && slices.Equal(a.Slots, b.Slots) && slices.Equal(a.Placed, b.Placed)
}

// checkGenerations validates the requests a page sends along with the canvas.
func (s *Service) checkGenerations(list []CanvasGeneration) error {
	if len(list) > maxCanvasGenerations {
		return s.fail("canvas.generate.max", "max", maxCanvasGenerations)
	}
	for i, g := range list {
		if !validCanvasID(g.ID) || slices.ContainsFunc(list[:i], func(o CanvasGeneration) bool { return o.ID == g.ID }) {
			return s.fail("canvas.generate.invalid")
		}
		if n := utf8.RuneCountInString(g.Prompt); strings.TrimSpace(g.Prompt) == "" || n > maxGenerationRunes {
			return s.fail("canvas.generate.prompt", "max", maxGenerationRunes)
		}
		if g.Count < 1 || g.Count > maxGenerationCount {
			return s.fail("canvas.generate.count", "max", maxGenerationCount)
		}
		if !validRatio(g.Ratio) {
			return s.fail("canvas.ratio.invalid")
		}
		if len(g.References) > maxShotReferences || len(g.Slots) != g.Count || len(g.Placed) > g.Count {
			return s.fail("canvas.generate.invalid")
		}
		for j, id := range g.References {
			if !validMediaID(id) || slices.Contains(g.References[:j], id) {
				return s.fail("canvas.generate.invalid")
			}
		}
		for j, id := range g.Placed {
			if !validMediaID(id) || slices.Contains(g.Placed[:j], id) {
				return s.fail("canvas.generate.invalid")
			}
		}
		for _, slot := range g.Slots {
			if !finite(slot.X, slot.Y, slot.W, slot.H) || absMax(slot.X, slot.Y) > maxCanvasCoord || slot.W <= 0 || slot.H <= 0 || slot.W > maxCardSize || slot.H > maxCardSize {
				return s.fail("canvas.card.range")
			}
		}
	}
	return nil
}

func absMax(v ...float64) float64 {
	m := 0.0
	for _, f := range v {
		if f < 0 {
			f = -f
		}
		m = max(m, f)
	}
	return m
}

// CanvasImageInput is what the small window asks: how many images, the 画面比例
// and the assets of the 参考图 (the selected image cards).
type CanvasImageInput struct {
	Count      int      `json:"count"`
	Ratio      string   `json:"ratio"`
	References []string `json:"references"`
}

// CanvasImagePlan says what drawing will do, for the confirmation: the line
// (Line.Ready is false when there is no image model), the size the 画面比例 asks
// the service for, how many images and 参考图, and what it is likely to cost.
// Blocked is the reason when the licence or the quota of a hosted edition would
// refuse the request (the same words the request itself is refused with).
type CanvasImagePlan struct {
	Line       CanvasImageLine `json:"line"`
	Size       string          `json:"size"`
	Images     int             `json:"images"`
	References int             `json:"references"`
	Estimate   SuiteEstimate   `json:"estimate"`
	Blocked    string          `json:"blocked,omitempty"`
}

// PlanCanvasImage reads the canvas's 生成设置 (service and model) and answers the
// confirmation of the small window.
func (s *Service) PlanCanvasImage(canvasID string, in CanvasImageInput) (CanvasImagePlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return CanvasImagePlan{}, e
	}
	switch {
	case in.Count < 1 || in.Count > maxGenerationCount:
		return CanvasImagePlan{}, s.fail("canvas.generate.count", "max", maxGenerationCount)
	case !validRatio(in.Ratio):
		return CanvasImagePlan{}, s.fail("canvas.ratio.invalid")
	case len(in.References) > maxShotReferences:
		return CanvasImagePlan{}, s.fail("canvas.generate.references", "max", maxShotReferences)
	}
	line := s.imageLineLocked(c)
	line.Size = sizeForRatio(in.Ratio)
	plan := CanvasImagePlan{Line: line, Size: line.Size, Images: in.Count, References: len(in.References)}
	if line.Ready {
		plan.Estimate, _ = s.estimateSuiteLocked(line.ConnectionID, line.Model, line.Size, in.Count)
		if e = s.ensureCanGenerateLocked(in.Count, line.ConnectionID); e != nil {
			plan.Blocked = s.errText(e)
		}
	}
	return plan, nil
}

// CancelCanvasImage gives up a request of the saved canvas that did not come to
// pictures (the customer ignored it or asked again): the images of it that were
// not sent yet, including the ones paused when the program closed, are stopped, so
// they are never sent later by mistake. Images already sent are left as they are.
func (s *Service) CancelCanvasImage(canvasID, requestID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return e
	}
	if !slices.ContainsFunc(c.Generations, func(g CanvasGeneration) bool { return g.ID == requestID }) {
		return s.fail("canvas.generate.notRecorded")
	}
	s.cancelRequestLocked(requestID, c.ProjectID)
	return nil
}

// GenerateCanvasImage queues the images of a request that is on the saved canvas
// (the page records it and saves first): the words as written, with the canvas's
// service and model, the 参考图 recorded with it, and the size of its 画面比例.
// Sending a request again changes nothing (the queue knows the request id).
func (s *Service) GenerateCanvasImage(canvasID, requestID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return e
	}
	i := slices.IndexFunc(c.Generations, func(g CanvasGeneration) bool { return g.ID == requestID })
	if i < 0 {
		return s.fail("canvas.generate.notRecorded")
	}
	g := c.Generations[i]
	line := s.imageLineLocked(c)
	if !line.Ready {
		return s.fail("canvas.images.noLine")
	}
	_, e = s.submitFromCanvas(GenerateInput{
		RequestID: g.ID, ConnectionID: line.ConnectionID, Model: line.Model,
		Prompts: []string{g.Prompt}, Count: g.Count, References: slices.Clone(g.References),
		Size: sizeForRatio(g.Ratio), Quality: "auto", ProjectID: c.ProjectID,
	})
	if e != nil {
		return s.localErr(e)
	}
	return nil
}
