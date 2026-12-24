package core

// 候选图 on the canvas (0.9.1): the second of the three confirmed steps. Each 镜头
// gets two images drawn through the ordinary image queue (Submit); the page
// remembers the request ids on the shot card, and finds the finished images
// again from them, also after the program was closed in between.

import (
	"cmp"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// shotImageCount is how many 候选图 one request draws.
const shotImageCount = 2

// maxShotReferences is how many 参考图 a request can carry.
const maxShotReferences = 4

// ---- the line: image service, model, size ----------------------------------------

// canvasSizes are the sizes the image services take, with their proportions.
var canvasSizes = []struct {
	size string
	w, h float64
}{
	{"1024x1024", 1, 1},
	{"1536x1024", 3, 2},
	{"1024x1536", 2, 3},
	{"1792x1024", 7, 4},
	{"1024x1792", 4, 7},
}

// sizeForRatio picks the size closest to a 画面比例 such as "9:16".
func sizeForRatio(ratio string) string {
	a, b, ok := strings.Cut(ratio, ":")
	w, e1 := strconv.ParseFloat(a, 64)
	h, e2 := strconv.ParseFloat(b, 64)
	if !ok || e1 != nil || e2 != nil || w <= 0 || h <= 0 {
		return "1024x1024"
	}
	best, bestDist := canvasSizes[0].size, math.MaxFloat64
	for _, c := range canvasSizes {
		if d := math.Abs(math.Log((w / h) / (c.w / c.h))); d < bestDist {
			best, bestDist = c.size, d
		}
	}
	return best
}

// CanvasImageLine is the image service, model and size a canvas draws with.
// Ready is false when no image service with a key exists.
type CanvasImageLine struct {
	Ready          bool   `json:"ready"`
	ConnectionID   string `json:"connectionID"`
	ConnectionName string `json:"connectionName"`
	Model          string `json:"model"`
	Size           string `json:"size"`
	// FromSettings is true when the canvas's own 出图设置 named this service.
	FromSettings bool `json:"fromSettings"`
}

// imageLineLocked resolves the line for canvas c: the 出图设置 of the canvas
// when its service still exists and has a key; else the service (and model)
// last used in 专业模式; else the first image service with a key.
func (s *Service) imageLineLocked(c Canvas) CanvasImageLine {
	line := CanvasImageLine{Size: sizeForRatio(c.Ratio)}
	usable := func(id string) (Connection, bool) {
		var conn Connection
		if id == "" || s.store.Get("connection", id, &conn) != nil {
			return conn, false
		}
		conn = normalizeConnection(conn)
		if conn.Kind != "image" || (s.hostedLocked() && conn.Managed == "") {
			return conn, false
		}
		key, e := s.key(conn.Credential)
		return conn, e == nil && key != ""
	}
	take := func(conn Connection, model string, own bool) CanvasImageLine {
		if model == "" {
			model = conn.Model
		}
		line.Ready, line.ConnectionID, line.ConnectionName, line.Model, line.FromSettings = true, conn.ID, conn.Name, model, own
		return line
	}
	if conn, ok := usable(c.ImageConnectionID); ok {
		return take(conn, c.ImageModel, true)
	}
	var draft GenerateInput
	if s.store.Get("draft", "workbench", &draft) == nil {
		if conn, ok := usable(draft.ConnectionID); ok {
			return take(conn, draft.Model, false)
		}
	}
	all, _ := List[Connection](s.store, "connection")
	// The order of the list is newest first; the oldest service is the one
	// the customer set up first.
	for i := len(all) - 1; i >= 0; i-- {
		if conn, ok := usable(all[i].ID); ok {
			return take(conn, "", false)
		}
	}
	return line
}

// ResolveCanvasImageLine tells which image service, model and size the canvas
// will draw its 候选图 with (the 画面比例 of the canvas decides the size).
func (s *Service) ResolveCanvasImageLine(canvasID string) (CanvasImageLine, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return CanvasImageLine{}, e
	}
	return s.imageLineLocked(c), nil
}

// ---- the prompt and the 参考图 -----------------------------------------------------------

// shotNoTextLine ends every image prompt of a shot (and later of its clip): the
// subtitles are laid over the finished video, never drawn in the picture.
const (
	shotNoTextLine   = "画面里不要出现字幕、标题或任何文字。"
	shotNoTextLineEn = "No subtitles, titles or any text anywhere in the picture."
)

// shotImagePrompt is 人物与画风, then the 画面说明, then the line that keeps
// text out of the picture, one to a line.
func shotImagePrompt(lang, look, visual string) string {
	end := shotNoTextLineEn
	if zhPrompt(lang) {
		end = shotNoTextLine
	}
	parts := []string{}
	for _, p := range []string{look, visual, end} {
		if p = strings.TrimSpace(p); p != "" {
			parts = append(parts, p)
		}
	}
	return strings.Join(parts, "\n")
}

// shotReferences are the images a shot's pictures are drawn from, in this
// order: the 角色图 of its script (in the order of the links), then the shot's
// own 参考图. At most four go along; cut says how many were left out.
func shotReferences(c Canvas, shot CanvasCard) (assets []string, cut int) {
	kinds := map[string]CanvasCard{}
	for _, card := range c.Cards {
		kinds[card.ID] = card
	}
	for _, role := range []struct{ name, to string }{{canvasRoleCharacter, shot.ScriptID}, {canvasRoleReference, shot.ID}} {
		for _, l := range c.Links {
			from := kinds[l.From]
			if l.Role == role.name && l.To == role.to && from.Kind == cardImage && !slices.Contains(assets, from.AssetID) {
				assets = append(assets, from.AssetID)
			}
		}
	}
	if len(assets) > maxShotReferences {
		cut = len(assets) - maxShotReferences
		assets = assets[:maxShotReferences]
	}
	return assets, cut
}

func (c Canvas) shot(id string) (CanvasCard, CanvasCard, bool) {
	var shot, script CanvasCard
	found := false
	for _, card := range c.Cards {
		if card.ID == id && card.Kind == cardShot {
			shot, found = card, true
		}
	}
	if !found {
		return shot, script, false
	}
	for _, card := range c.Cards {
		if card.ID == shot.ScriptID && card.Kind == cardScript {
			return shot, card, true
		}
	}
	return shot, script, false
}

// ShotImagePlan says what drawing the 候选图 of some shots will do, for the
// confirmation: how many images, with which service, and how many 参考图 do not
// fit. It is read from the saved canvas, so the page saves first.
type ShotImagePlan struct {
	Line   CanvasImageLine `json:"line"`
	Shots  int             `json:"shots"`
	Images int             `json:"images"`
	// Cut is the number of shots that have more 参考图 than fit (the first four go along).
	Cut int `json:"cut"`
}

func (s *Service) PlanShotImages(canvasID string, cardIDs []string) (ShotImagePlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return ShotImagePlan{}, e
	}
	plan := ShotImagePlan{Line: s.imageLineLocked(c)}
	for _, id := range cardIDs {
		shot, _, ok := c.shot(id)
		if !ok {
			return ShotImagePlan{}, s.fail("canvas.images.notShot")
		}
		plan.Shots++
		if _, cut := shotReferences(c, shot); cut > 0 {
			plan.Cut++
		}
	}
	plan.Images = plan.Shots * shotImageCount
	return plan, nil
}

// ShotImageRequest asks for the 候选图 of one shot. RequestID is made by the page
// and is already on the shot card's requests (that is what lets a restarted
// program find the images again); Replaces is a failed request this one takes
// the place of, whose unsent images are cancelled.
type ShotImageRequest struct {
	CardID    string `json:"cardID"`
	RequestID string `json:"requestID"`
	Replaces  string `json:"replaces,omitempty"`
}

// ShotImageSubmitted is the answer for one shot: Error is empty when the images
// are queued.
type ShotImageSubmitted struct {
	CardID    string `json:"cardID"`
	RequestID string `json:"requestID"`
	Error     string `json:"error,omitempty"`
}

// GenerateShotImages queues the 候选图 of the shots (two images each) with the
// canvas's image line, from the canvas as saved. Every request must be on its
// shot card already. One shot failing does not stop the others.
func (s *Service) GenerateShotImages(canvasID string, reqs []ShotImageRequest) ([]ShotImageSubmitted, error) {
	if len(reqs) == 0 || len(reqs) > maxShotsPerScript*maxScriptCards {
		return nil, s.fail("canvas.images.none")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return nil, e
	}
	line := s.imageLineLocked(c)
	if !line.Ready {
		return nil, s.fail("canvas.images.noLine")
	}
	lang := s.Language()
	out := make([]ShotImageSubmitted, 0, len(reqs))
	for _, r := range reqs {
		res := ShotImageSubmitted{CardID: r.CardID, RequestID: r.RequestID}
		shot, script, ok := c.shot(r.CardID)
		switch {
		case !ok:
			res.Error = s.msg("canvas.images.notShot")
		case !slices.Contains(shot.Requests, r.RequestID):
			res.Error = s.msg("canvas.images.notRecorded")
		case r.Replaces != "" && (r.Replaces == r.RequestID || onAnotherShot(c, shot.ID, r.Replaces)):
			// Only a request of this very shot can be taken over.
			res.Error = s.msg("canvas.images.notReplaces")
		default:
			refs, _ := shotReferences(c, shot)
			if r.Replaces != "" {
				s.cancelRequestLocked(r.Replaces, c.ProjectID)
			}
			_, e = s.submitFromCanvas(GenerateInput{
				RequestID: r.RequestID, ConnectionID: line.ConnectionID, Model: line.Model,
				Prompts: []string{shotImagePrompt(lang, script.Look, shot.Visual)}, Count: shotImageCount,
				References: refs, Size: line.Size, Quality: "auto", ProjectID: c.ProjectID,
				script: script.ID,
			})
			if e != nil {
				res.Error = s.errText(e)
			}
		}
		out = append(out, res)
	}
	return out, nil
}

// onAnotherShot says whether a request is recorded on a card of the canvas other
// than the shot shotID (another shot, or an 出图卡片): the images of that card are
// not for this shot to cancel.
func onAnotherShot(c Canvas, shotID, requestID string) bool {
	for _, card := range c.Cards {
		if card.ID != shotID && slices.Contains(card.Requests, requestID) {
			return true
		}
	}
	return false
}

// cancelRequestLocked cancels the images of a request that were not sent yet
// (only those asked for in the project of the canvas).
func (s *Service) cancelRequestLocked(requestID, projectID string) {
	var batch string
	if s.store.db.QueryRow(`SELECT batch FROM submissions WHERE id=?`, requestID).Scan(&batch) != nil {
		return
	}
	tasks, e := listTasksWhere(s.store, `json_extract(body,'$.batchID')=?`, batch)
	if e != nil {
		return
	}
	for _, t := range tasks {
		if t.ProjectID == projectID && (t.Status == "queued" || t.Status == "blocked") {
			t.Status, t.Error, t.UpdatedAt = "canceled", s.msg("task.canceledUnsent"), Now()
			_ = s.store.Put("task", t.ID, t)
		}
	}
	s.signal()
}

// ---- finding the images again --------------------------------------------------------

// ShotImageState is how a request stands. State is "waiting" (an image is still
// being made), "done" (AssetIDs are the finished images; Failed counts the ones
// that failed), "failed" (none finished; Error says why) or "unsent" (the
// request was never queued, for example when the program closed in between).
type ShotImageState struct {
	RequestID string   `json:"requestID"`
	State     string   `json:"state"`
	StartedAt string   `json:"startedAt,omitempty"`
	AssetIDs  []string `json:"assetIDs"`
	Failed    int      `json:"failed"`
	Error     string   `json:"error,omitempty"`
	// Paused is why the images still to come are held back (for example "paused
	// when the program closed"), when none of them is being made: State is still
	// "waiting", for a pause ends by itself or is ended by the customer.
	Paused string `json:"paused,omitempty"`
	// Two sorts of the Failed ones that are not simply failed (an 出图卡片 says so,
	// 0.9.18): Unknown did not come and may have been charged (some attempt of the
	// image was sent and no result came: see mayHaveBeenCharged);
	// Undownloaded were made and could not be saved, so they can be downloaded
	// again at no cost.
	Unknown      int `json:"unknown,omitempty"`
	Undownloaded int `json:"undownloaded,omitempty"`
	// Also for the 出图卡片: Reason is Paused, else Error, in words fit for a card,
	// with no address of any service (cardReason); Resend says why the program's
	// own resend of an Unknown image did not bring it ("balance", "auth" or
	// "other"; "" when nothing was refused).
	Reason string `json:"reason,omitempty"`
	Resend string `json:"resend,omitempty"`
}

// maxStateRequests is the most requests a canvas can have on its shots (five
// scripts, thirty shots each, eight requests on a shot) and on its cards of one
// generating kind (sixty, eight requests each), so a look-up of a whole canvas
// always fits. stateChunk is how many are looked up in one query.
const (
	maxStateRequests = (maxScriptCards*maxShotsPerScript + maxGenCards) * maxShotRequests
	stateChunk       = 300
)

// placeholders is "?,?,?" for n values, and the values as arguments.
func placeholders(ids []string) (string, []any) {
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	return strings.TrimSuffix(strings.Repeat("?,", len(ids)), ","), args
}

// CanvasImageStates looks the requests up. The images of a request are one
// batch; an image sent again after a timeout or a content refusal stands in the
// place of the one it replaces (only the last of each chain counts). It reads
// the store in a few queries (one for the batches, one for their tasks, for each
// few hundred requests) and does not hold the service while it does.
func (s *Service) CanvasImageStates(requestIDs []string) ([]ShotImageState, error) {
	if len(requestIDs) > maxStateRequests {
		return nil, s.fail("canvas.images.tooMany", "max", maxStateRequests)
	}
	batchOf := make(map[string]string, len(requestIDs))
	for from := 0; from < len(requestIDs); from += stateChunk {
		chunk := requestIDs[from:min(from+stateChunk, len(requestIDs))]
		marks, args := placeholders(chunk)
		rows, e := s.store.db.Query(`SELECT id,batch FROM submissions WHERE id IN (`+marks+`)`, args...)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var id, batch string
			if e = rows.Scan(&id, &batch); e != nil {
				rows.Close()
				return nil, e
			}
			batchOf[id] = batch
		}
		if e = rows.Err(); e != nil {
			rows.Close()
			return nil, e
		}
		rows.Close()
	}
	batches := make([]string, 0, len(batchOf))
	seen := map[string]bool{}
	for _, b := range batchOf {
		if !seen[b] {
			seen[b] = true
			batches = append(batches, b)
		}
	}
	tasksOf := make(map[string][]Task, len(batches))
	for from := 0; from < len(batches); from += stateChunk {
		marks, args := placeholders(batches[from:min(from+stateChunk, len(batches))])
		tasks, e := listTasksWhere(s.store, `json_extract(body,'$.batchID') IN (`+marks+`)`, args...)
		if e != nil {
			return nil, e
		}
		for _, t := range tasks {
			tasksOf[t.BatchID] = append(tasksOf[t.BatchID], t)
		}
	}
	out := make([]ShotImageState, 0, len(requestIDs))
	scrub := s.scrubberFor(tasksOf)
	for _, id := range requestIDs {
		st := ShotImageState{RequestID: id, State: "unsent", AssetIDs: []string{}}
		batch, sent := batchOf[id]
		if !sent {
			out = append(out, st)
			continue
		}
		tasks := tasksOf[batch]
		sort.Slice(tasks, func(i, j int) bool {
			if tasks[i].CreatedAt != tasks[j].CreatedAt {
				return tasks[i].CreatedAt < tasks[j].CreatedAt
			}
			return tasks[i].ID < tasks[j].ID
		})
		before := replacedAttempts(tasks)
		waiting, going, held := false, false, ""
		heldWhy, errorWhy := "", ""
		for _, t := range tasks {
			if t.AutoRetriedAs != "" || t.PolicyRetriedAs != "" {
				continue // replaced by the attempt that follows it
			}
			if st.StartedAt == "" {
				st.StartedAt = t.CreatedAt
			}
			switch {
			case active(t.Status) || t.Status == "blocked":
				// A paused image (blocked) goes on by itself when the pause ends.
				waiting = true
				// The resend of an unknown image that has not gone out yet does not
				// undo what the first one may have cost.
				if mayHaveBeenCharged(t, before) {
					st.Unknown++
				}
				if t.Status == "blocked" {
					held = cmp.Or(held, t.Error, "paused")
					heldWhy = cmp.Or(heldWhy, s.cardReason(t, scrub))
				} else {
					going = true
				}
			case t.Status == "succeeded":
				st.AssetIDs = append(st.AssetIDs, t.AssetIDs...)
			default:
				st.Failed++
				if st.Error == "" {
					st.Error = t.Error
					errorWhy = s.cardReason(t, scrub)
				}
				if mayHaveBeenCharged(t, before) {
					st.Unknown++
					// The resend was refused: the card says for what (an empty
					// account or a refused key need the person).
					if t.Status == "failed" {
						st.Resend = resendRefusal(t)
					}
				}
				// Both counts for a resend that was made and not saved.
				if t.Status == "download_failed" && len(t.Results) > 0 {
					st.Undownloaded++
				}
			}
		}
		switch {
		case waiting:
			st.State = "waiting"
			if !going {
				st.Paused = held
				st.Reason = heldWhy
			}
		case len(st.AssetIDs) > 0:
			st.State = "done"
		case len(tasks) == 0:
			st.State = "unsent"
		default:
			st.State = "failed"
			if utf8.RuneCountInString(st.Error) > 600 {
				st.Error = string([]rune(st.Error)[:600]) + "…"
			}
		}
		if st.Paused == "" {
			st.Reason = errorWhy
		}
		out = append(out, st)
	}
	return out, nil
}
