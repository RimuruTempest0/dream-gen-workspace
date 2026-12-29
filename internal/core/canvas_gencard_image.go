package core

// 出图卡片 (0.9.18): what one request of the card sends, the confirmation's plan
// and the request itself. The page writes the request id on the card and saves
// before it asks for the pictures, and only after the person confirmed; the
// images go through the ordinary image queue (so they are in 作品与素材 and their
// states are CanvasImageStates).

import (
	"fmt"
	"hash/fnv"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"
)

// cardPromptBytes is the longest text the image queue takes (submit). The prompt
// of a card with three long 文字稿 linked into it can be longer.
const cardPromptBytes = 32000

// CardImageRef is one reference picture of a request, in the order of the links.
type CardImageRef struct {
	CardID  string `json:"cardID"`
	AssetID string `json:"assetID"`
}

// CardImagePlan says what sending an 出图卡片 will do, for the confirmation: the
// image model, the size its 画面比例 asks the service for, how many pictures, the
// reference pictures in the order they are sent, the 文字稿 cards whose words go
// along, and what it is likely to cost. Blocked is why it cannot be sent, in
// plain words (the same words the request itself is refused with).
type CardImagePlan struct {
	Line       CanvasImageLine `json:"line"`
	Size       string          `json:"size"`
	Images     int             `json:"images"`
	References []CardImageRef  `json:"references"`
	Texts      []string        `json:"texts"`
	Estimate   SuiteEstimate   `json:"estimate"`
	Blocked    string          `json:"blocked,omitempty"`
	// Repeat: the card's newest request was made of exactly this.
	Repeat bool `json:"repeat"`
}

// cardImageToken says what a request of an 出图卡片 is made of: the line, the
// shape, how many, the pictures in order and the prompt as sent.
func cardImageToken(ratio string, in GenerateInput) string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s|%s|%s|%s|%d|%s\x00%q", in.ConnectionID, in.Model, ratio, in.Size, in.Count, strings.Join(in.References, ","), in.Prompts)
	return fmt.Sprintf("%016x", h.Sum64())
}

// imageGenCard is the 出图卡片 with this id on the canvas.
func (s *Service) imageGenCard(c Canvas, cardID string) (CanvasCard, error) {
	i := slices.IndexFunc(c.Cards, func(card CanvasCard) bool { return card.ID == cardID && card.Kind == cardImageGen })
	if i < 0 {
		return CanvasCard{}, s.fail("genImage.err.gone")
	}
	return c.Cards[i], nil
}

// cardImageLocked is what the 出图卡片 card of the saved canvas c would send: the
// plan for the confirmation and the request for the queue (still without its
// request id). blocked is why it cannot be sent, nil when it can.
func (s *Service) cardImageLocked(c Canvas, card CanvasCard) (plan CardImagePlan, in GenerateInput, blocked error) {
	count := max(card.Count, 1)
	ratio := card.Ratio
	if ratio == "" {
		ratio = c.Ratio
	}
	line := s.imageLineLocked(c)
	line.Size = sizeForRatio(ratio)
	plan = CardImagePlan{Line: line, Size: line.Size, Images: count, References: []CardImageRef{}, Texts: []string{}}
	pictures, texts := c.genInputs(card.ID)
	assets, empty := []string{}, false
	for _, from := range pictures {
		id := from.picture()
		if id == "" {
			empty = true
			continue
		}
		assets = append(assets, id)
		plan.References = append(plan.References, CardImageRef{CardID: from.ID, AssetID: id})
	}
	for _, from := range texts {
		if strings.TrimSpace(from.Text) == "" {
			empty = true
			continue
		}
		plan.Texts = append(plan.Texts, from.ID)
	}
	if line.Ready {
		plan.Estimate, _ = s.estimateSuiteLocked(line.ConnectionID, line.Model, line.Size, count)
	}

	prompt := strings.TrimSpace(s.genSentText(c, card))
	switch {
	case prompt == "":
		return plan, in, s.fail("genImage.err.empty")
	case empty:
		return plan, in, s.fail("genImage.err.emptyRef")
	case len(prompt) > cardPromptBytes:
		return plan, in, s.fail("genImage.err.tooLong")
	}
	for i, id := range assets {
		var a Asset
		if s.store.Get("asset", id, &a) != nil {
			return plan, in, s.fail("genImage.err.refGone", "n", i+1)
		}
	}
	if !line.Ready {
		return plan, in, s.fail("canvas.images.noLine")
	}
	in = GenerateInput{
		ConnectionID: line.ConnectionID, Model: line.Model, Prompts: []string{prompt}, Count: count,
		References: assets, Size: line.Size, Quality: "auto", ProjectID: c.ProjectID,
		canvasID: c.ID, cardID: card.ID,
	}
	in.planToken = cardImageToken(ratio, in)
	return plan, in, nil
}

// PlanCardImage answers the confirmation of an 出图卡片, from the canvas as saved.
// It asks no service and costs nothing.
func (s *Service) PlanCardImage(canvasID, cardID string) (CardImagePlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return CardImagePlan{}, e
	}
	card, e := s.imageGenCard(c, cardID)
	if e != nil {
		return CardImagePlan{}, e
	}
	plan, in, blocked := s.cardImageLocked(c, card)
	if blocked == nil {
		// Everything the queue would refuse it for (no model, a reference file that
		// is gone, the licence, the trial), in its words; nothing is saved.
		in.RequestID, in.checkOnly, in.origin = "plan", true, originCanvas
		_, blocked = s.submit(in)
	}
	if blocked != nil {
		plan.Blocked = s.errText(blocked)
		return plan, nil
	}
	plan.Repeat, e = s.repeatLocked(cardImageRecords, c.ID, card.ID, in.planToken)
	return plan, e
}

// ---- what an 出图卡片 reads from CanvasImageStates -------------------------------

// replacedAttempts finds, for each attempt the program made on its own (a resend
// after an unknown result or a content refusal), the one it took the place of.
func replacedAttempts(tasks []Task) map[string]Task {
	before := map[string]Task{}
	for _, t := range tasks {
		for _, next := range []string{t.AutoRetriedAs, t.PolicyRetriedAs} {
			if next != "" {
				before[next] = t
			}
		}
	}
	return before
}

// mayHaveBeenCharged: the attempt t, or one it took the place of, was sent and
// ended without telling whether it was billed. What became of the later attempt
// (refused, never connected, cancelled) says nothing about that first one.
func mayHaveBeenCharged(t Task, before map[string]Task) bool {
	chain := []Task{t}
	for p, ok := before[t.ID]; ok && len(chain) <= len(before); p, ok = before[p.ID] {
		chain = append(chain, p)
	}
	return mcpMayBeCharged(chain)
}

// resendRefusal is why a resend that failed was refused, as ShotImageState.Resend.
func resendRefusal(t Task) string {
	switch why := refusalOf(t); why {
	case "balance", "auth":
		return why
	}
	return "other"
}

// scrubberFor gives the scrubber that hides the addresses of the services these
// tasks were sent to; it is made when first asked for (it reads the saved keys).
func (s *Service) scrubberFor(tasksOf map[string][]Task) func() mcpScrubber {
	return sync.OnceValue(func() mcpScrubber {
		addresses := []string{}
		for _, tasks := range tasksOf {
			for _, t := range tasks {
				addresses = append(addresses, t.Connection.BaseURL)
			}
		}
		return newMCPScrubber(s.store, s.Language(), addresses...)
	})
}

// cardReason is why an image did not come (or is held back) in words fit for a
// card. A task's own words can carry Go's network error, with the service's full
// address and the address dialled; in a hosted edition that is the provider's.
// The service's own words of refusal stay.
func (s *Service) cardReason(t Task, scrub func() mcpScrubber) string {
	switch {
	case t.Status == "download_failed":
		return s.msg("genImage.reason.download")
	case t.Status == "failed" && t.Diagnostic.NetworkError != "" && t.Diagnostic.HTTPStatus == 0:
		return s.msg("genImage.reason.notConnected")
	}
	why := scrub().message(t.Error)
	if utf8.RuneCountInString(why) > 600 {
		why = string([]rune(why)[:600]) + "…"
	}
	return why
}

// cardRequest is the saved canvas and the 出图卡片 that holds requestID, and no
// other card or 生成图片 request with it: an id written twice (a damaged or
// externally written canvas) must not let one card stop or take another's images.
// Every action on a request starts here: the page only acts on what it has saved.
func (s *Service) cardRequest(canvasID, cardID, requestID string) (Canvas, CanvasCard, error) {
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return c, CanvasCard{}, e
	}
	card, e := s.imageGenCard(c, cardID)
	if e != nil {
		return c, card, e
	}
	if !slices.Contains(card.Requests, requestID) || onAnotherShot(c, card.ID, requestID) ||
		slices.ContainsFunc(c.Generations, func(g CanvasGeneration) bool { return g.ID == requestID }) {
		return c, card, s.fail("canvas.generate.notRecorded")
	}
	return c, card, nil
}

// batchOfRequest is the batch of tasks a request id was queued as, "" when it
// never was.
func (s *Service) batchOfRequest(requestID string) string {
	var batch string
	if s.store.db.QueryRow(`SELECT batch FROM submissions WHERE id=?`, requestID).Scan(&batch) != nil {
		return ""
	}
	return batch
}

// GenerateCardImage queues the pictures of a request that is on the saved card:
// the prompt and the linked texts, the linked pictures in the order of the links,
// the canvas's image model, the size of the card's 画面比例. Sending a request
// again changes nothing, whatever became of the card or the licence since.
func (s *Service) GenerateCardImage(canvasID, cardID, requestID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, card, e := s.cardRequest(canvasID, cardID, requestID)
	if e != nil {
		return e
	}
	if s.batchOfRequest(requestID) != "" {
		return nil
	}
	_, in, blocked := s.cardImageLocked(c, card)
	if blocked != nil {
		return blocked
	}
	in.RequestID = requestID
	_, e = s.submitFromCanvas(in)
	return s.localErr(e)
}

// ReleaseCardImage stops the images of a card's request that were not sent yet,
// including the paused ones, so that they are never sent (and charged) later: the
// page calls it before a 重试 replaces the request and before 忽略 forgets it.
// Images already sent are left as they are.
func (s *Service) ReleaseCardImage(canvasID, cardID, requestID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, _, e := s.cardRequest(canvasID, cardID, requestID)
	if e != nil {
		return e
	}
	s.cancelRequestLocked(requestID, c.ProjectID)
	return nil
}

// RecoverCardImage downloads again the images of a card's request that were made
// and could not be saved. It only fetches what the service returned: nothing is
// generated, so nothing is charged. One that is being fetched already is left.
func (s *Service) RecoverCardImage(canvasID, cardID, requestID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, _, e := s.cardRequest(canvasID, cardID, requestID)
	if e != nil {
		return e
	}
	batch := s.batchOfRequest(requestID)
	if batch == "" {
		return nil
	}
	tasks, e := listTasksWhere(s.store, `json_extract(body,'$.batchID')=?`, batch)
	if e != nil {
		return e
	}
	for _, t := range tasks {
		if t.ProjectID == c.ProjectID && t.Status == "download_failed" && len(t.Results) > 0 {
			if e = s.retryDownloadLocked(t.ID); e != nil {
				return s.localErr(e)
			}
		}
	}
	return nil
}
