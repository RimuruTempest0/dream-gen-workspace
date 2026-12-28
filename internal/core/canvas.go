package core

// Canvases (0.9.0): a canvas is one document in the objects store (kind
// "canvas") that holds the cards a customer has laid out and the links between
// them. The page saves the whole document; the revision keeps a stale page from
// overwriting a newer save.

import (
	"database/sql"
	"errors"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The kinds of card, and the limits that belong to the text cards (0.9.1) and to
// the cards that generate (0.9.18).
const (
	cardImage  = "image"
	cardScript = "script"
	cardShot   = "shot"
	cardFilm   = "film"
	cardGroup  = "group"
	// 出图卡片, 视频卡片 and 音频卡片: a card with a prompt of its own that generates
	// pictures, one video or one reading of a text.
	cardImageGen = "imagegen"
	cardVideoGen = "videogen"
	cardAudioGen = "audiogen"

	maxGenCards = 60 // of each of the three kinds on a canvas
	// The longest prompt of each kind (GEN_PROMPT_MAX in frontend/src/canvas/gen.ts).
	maxGenPromptRunes   = 2000 // an 出图卡片
	maxVideoPromptRunes = 6000 // a 视频卡片: its model's prompt form is long
	maxAudioPromptRunes = 3000 // the text an 音频卡片 reads
	maxGenImages        = 4    // pictures one request of an 出图卡片 asks for
	maxGenCandidates    = 24
	maxGenAudios        = 12
	maxGenAudioRequests = 8
	maxGenTexts         = 3 // 文字稿 linked into one card
	// The voices of an 音频卡片 ("" is the service's own default).
	cardVoiceStella = "stella"
	cardVoiceTide   = "tide"

	maxGroupTitleRunes = 80

	maxScriptCards    = 5
	maxShotsPerScript = 30
	maxScriptRunes    = 3000
	maxLookRunes      = 1000
	maxVisualRunes    = 1000
	minShotSeconds    = 3
	maxShotSeconds    = 15
	maxCandidates     = 8
	maxShotRequests   = 8
	maxImageModelLen  = 200
	// 片段 (0.9.2): a shot keeps at most this many clips, and the requests that may
	// still bring one.
	maxClips        = 6
	maxClipRequests = 8
)

const (
	maxCanvasNameRunes = 80
	maxCanvasCards     = 2000
	maxCanvasLinks     = 4000
	maxCanvasIDLen     = 64
	// Positions and sizes are in canvas units (about one screen pixel at zoom 1).
	maxCanvasCoord = 1_000_000
	maxCardSize    = 100_000
	minZoom        = 0.01
	maxZoom        = 100
	defaultRatio   = "9:16"
	// The link roles: a reference image of a shot, a character image that goes
	// into every shot of a script, or what a generating card is given (a picture
	// or a text, see inputKind).
	canvasRoleReference = "reference"
	canvasRoleCharacter = "character"
	canvasRoleInput     = "input"
	// CanvasConflictMarker starts the text of the error SaveCanvas returns when the
	// page saved from an older revision. The text after it is in the interface
	// language; the marker never changes, so the page can recognise the error
	// (a rejected binding call carries only text) and then fetch the latest
	// document with GetCanvas.
	CanvasConflictMarker = "[canvas-conflict] "
	// CanvasMissingMarker starts the text of the error a canvas call returns when
	// the canvas no longer exists (it was deleted). The page recognises it for the
	// same reason as the conflict marker: a canvas that is gone can never be saved,
	// so its unsaved changes are given up instead of retried and asked about.
	CanvasMissingMarker = "[canvas-missing] "
)

// ErrCanvasConflict is what errors.Is finds in the error SaveCanvas returns for a
// stale revision.
var ErrCanvasConflict = errors.New("canvas revision conflict")

// ErrCanvasMissing is what errors.Is finds in the error for a canvas that does
// not exist.
var ErrCanvasMissing = errors.New("canvas missing")

type CanvasViewport struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	K float64 `json:"k"`
}

// CanvasCard is one thing on the canvas: an image (0.9.0), a 文字稿 or a 镜头
// (0.9.1), a 成片 (0.9.3), a 分组 (0.9.11) or a card that generates (0.9.18). The
// first six fields belong to every card; the others to the kinds named in their
// comments, and SaveCanvas refuses a card that fills in another kind's fields.
type CanvasCard struct {
	ID   string  `json:"id"`
	Kind string  `json:"kind"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
	// image
	AssetID string `json:"assetID,omitempty"`
	// script (文字稿): the text, 人物与画风, and the fingerprint of the text the
	// shots were last split from (see ScriptFingerprint).
	Text    string `json:"text,omitempty"`
	Look    string `json:"look,omitempty"`
	SplitAt string `json:"splitAt,omitempty"`
	// SplitJob is the split job whose shots are on the canvas now: the page puts
	// the result of a job on the canvas once, and a job it finds again (it was
	// not dismissed in time) is not put on a second time.
	SplitJob string `json:"splitJob,omitempty"`
	// Pace is the 镜头节奏 this script is split at (0.9.8): "compact", "moderate"
	// or "relaxed". "" is 适中, which is what a script saved before 0.9.8 has.
	Pace ShotPace `json:"pace,omitempty"`
	// ShotCount is how many shots the customer asked this script to be split into
	// (0.9.8; 0 = not asked: the Pace decides). ShotGot is how many came out when
	// that was not the number asked for, so the card can say "要求 N 个，拆出 M 个"
	// (0 = it was as asked, or nothing was asked).
	ShotCount int `json:"shotCount,omitempty"`
	ShotGot   int `json:"shotGot,omitempty"`
	// shot (镜头): the script card it belongs to, its number from 1, the 旁白
	// (read only), the 画面说明, the estimated seconds, whether the 画面说明 needs
	// checking, the 候选图 (asset ids), the chosen one ("" means the first), and
	// the image requests that may still bring candidates.
	ScriptID   string   `json:"scriptID,omitempty"`
	Order      int      `json:"order,omitempty"`
	Narration  string   `json:"narration,omitempty"`
	Visual     string   `json:"visual,omitempty"`
	Seconds    int      `json:"seconds,omitempty"`
	Check      bool     `json:"check,omitempty"`
	Candidates []string `json:"candidates,omitempty"`
	Chosen     string   `json:"chosen,omitempty"`
	Requests   []string `json:"requests,omitempty"`
	// Missed is how many images of finished requests failed (none of them is a
	// candidate); drawing more images for the shot clears it.
	Missed int `json:"missed,omitempty"`
	// 片段 (0.9.2): the clips of this shot (video task ids that finished), the one
	// chosen ("" means the newest), and the clip requests not yet merged (the
	// request ids are written here and saved before a request is sent).
	Clips        []string `json:"clips,omitempty"`
	ChosenClip   string   `json:"chosenClip,omitempty"`
	ClipRequests []string `json:"clipRequests,omitempty"`
	// 成片 (0.9.3), a card of kind "film" (it belongs to the script in ScriptID): the
	// 片头标题, the 转场 ("" or "fade" fades through black, "cut" cuts), the 字幕
	// ("" or "on" burns them in, "off" does not), the 背景音乐 (its id, the name of
	// the file it came from and its volume in percent; nil means 30), the films made
	// (ids, at most 3, oldest first) and the one chosen ("" means the newest).
	Title       string   `json:"title,omitempty"`
	Transition  string   `json:"transition,omitempty"`
	Subtitles   string   `json:"subtitles,omitempty"`
	MusicID     string   `json:"musicID,omitempty"`
	MusicName   string   `json:"musicName,omitempty"`
	MusicVolume *int     `json:"musicVolume,omitempty"`
	Films       []string `json:"films,omitempty"`
	ChosenFilm  string   `json:"chosenFilm,omitempty"`
	// The cards that generate (0.9.18). All three have a Prompt (for an 音频卡片
	// it is the text to read). The others reuse the shot's fields where they mean
	// the same, so that the states, the merging and a backup treat them alike:
	// an 出图卡片 ("imagegen") has Candidates (newest last), Chosen ("" means the
	// newest), Requests and Missed, and with them Count (pictures a request asks
	// for; 0 means 1) and Ratio ("" means the canvas's); a 视频卡片 ("videogen")
	// has Seconds (0 means 5), Ratio, Clips, ChosenClip and ClipRequests; an
	// 音频卡片 ("audiogen") has Voice ("", "stella" or "tide"), Audios (audio ids,
	// oldest first), ChosenAudio ("" means the newest) and AudioRequests.
	Prompt        string   `json:"prompt,omitempty"`
	Count         int      `json:"count,omitempty"`
	Ratio         string   `json:"ratio,omitempty"`
	Voice         string   `json:"voice,omitempty"`
	Audios        []string `json:"audios,omitempty"`
	ChosenAudio   string   `json:"chosenAudio,omitempty"`
	AudioRequests []string `json:"audioRequests,omitempty"`
}

// picture is the asset a card gives as a picture: an image card's own, and the
// one an 出图卡片 shows (the chosen one, else the newest). "" when it has none.
func (a CanvasCard) picture() string {
	switch {
	case a.Kind == cardImage:
		return a.AssetID
	case a.Kind != cardImageGen:
		return ""
	case a.Chosen != "":
		return a.Chosen
	case len(a.Candidates) > 0:
		return a.Candidates[len(a.Candidates)-1]
	}
	return ""
}

// same compares every field (a card holds lists, so == does not apply).
func (a CanvasCard) same(b CanvasCard) bool {
	return a.ID == b.ID && a.Kind == b.Kind && a.X == b.X && a.Y == b.Y && a.W == b.W && a.H == b.H &&
		a.AssetID == b.AssetID && a.Text == b.Text && a.Look == b.Look && a.SplitAt == b.SplitAt && a.SplitJob == b.SplitJob && a.Pace == b.Pace && a.ShotCount == b.ShotCount && a.ShotGot == b.ShotGot && a.Missed == b.Missed &&
		a.ScriptID == b.ScriptID && a.Order == b.Order && a.Narration == b.Narration && a.Visual == b.Visual &&
		a.Seconds == b.Seconds && a.Check == b.Check && a.Chosen == b.Chosen &&
		slices.Equal(a.Candidates, b.Candidates) && slices.Equal(a.Requests, b.Requests) &&
		slices.Equal(a.Clips, b.Clips) && a.ChosenClip == b.ChosenClip && slices.Equal(a.ClipRequests, b.ClipRequests) &&
		a.Title == b.Title && a.Transition == b.Transition && a.Subtitles == b.Subtitles && a.MusicID == b.MusicID && a.MusicName == b.MusicName &&
		sameInt(a.MusicVolume, b.MusicVolume) && slices.Equal(a.Films, b.Films) && a.ChosenFilm == b.ChosenFilm &&
		a.Prompt == b.Prompt && a.Count == b.Count && a.Ratio == b.Ratio && a.Voice == b.Voice &&
		slices.Equal(a.Audios, b.Audios) && a.ChosenAudio == b.ChosenAudio && slices.Equal(a.AudioRequests, b.AudioRequests)
}

func sameInt(a, b *int) bool {
	return (a == nil) == (b == nil) && (a == nil || *a == *b)
}

// CanvasLink says that card From is used by card To; Role names how:
// canvasRoleReference, canvasRoleCharacter or canvasRoleInput. The order of the
// links of a canvas is the order of the references of a card (see genInputs).
type CanvasLink struct {
	ID   string `json:"id"`
	From string `json:"from"`
	To   string `json:"to"`
	Role string `json:"role"`
}

// The two things an "input" link can give.
const (
	inputPicture = "picture"
	inputText    = "text"
)

// inputKind is what an "input" link from a card of one kind gives a card of
// another: a picture, a text, or "" when the two cannot be joined.
func inputKind(from, to string) string {
	switch {
	case (from == cardImage || from == cardImageGen) && (to == cardImageGen || to == cardVideoGen):
		return inputPicture
	case from == cardScript && (to == cardImageGen || to == cardVideoGen || to == cardAudioGen):
		return inputText
	}
	return ""
}

// genInputs are the cards linked into a generating card, in the order of the
// links: pictures are numbered 参考 1, 2, … among pictures and texts among texts.
// A card may still be empty (no picture yet, no text).
func (c Canvas) genInputs(cardID string) (pictures, texts []CanvasCard) {
	cards := make(map[string]CanvasCard, len(c.Cards))
	for _, card := range c.Cards {
		cards[card.ID] = card
	}
	for _, link := range c.Links {
		if link.To != cardID || link.Role != canvasRoleInput {
			continue
		}
		switch from := cards[link.From]; inputKind(from.Kind, cards[cardID].Kind) {
		case inputPicture:
			pictures = append(pictures, from)
		case inputText:
			texts = append(texts, from)
		}
	}
	return pictures, texts
}

type Canvas struct {
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	ProjectID string         `json:"projectID"`
	Ratio     string         `json:"ratio"`
	Viewport  CanvasViewport `json:"viewport"`
	Cards     []CanvasCard   `json:"cards"`
	Links     []CanvasLink   `json:"links"`
	// ImageConnectionID and ImageModel are the 出图设置 (0.9.1): the image
	// service and model the canvas draws its 候选图 with. Both may be empty; the
	// canvas then takes the line last used in 专业模式 (see ResolveCanvasImageLine).
	ImageConnectionID string `json:"imageConnectionID,omitempty"`
	ImageModel        string `json:"imageModel,omitempty"`
	// 生成设置 for the 片段 (0.9.2): the 视频服务, its line (model) and 清晰度, and
	// the 旁白声音 ("female" or "male", empty means female). All may be empty.
	VideoConnectionID string `json:"videoConnectionID,omitempty"`
	VideoModel        string `json:"videoModel,omitempty"`
	VideoResolution   string `json:"videoResolution,omitempty"`
	Voice             string `json:"voice,omitempty"`
	// Generations are the pictures being drawn from words (0.9.8, 生成图片): the
	// requests recorded before they are sent, with the places kept for the images.
	Generations []CanvasGeneration `json:"generations,omitempty"`
	Revision    int                `json:"revision"`
	CreatedAt   string             `json:"createdAt"`
	UpdatedAt   string             `json:"updatedAt"`
}

// CanvasSummary is a row of the canvas list: no cards, so the list stays light.
type CanvasSummary struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ProjectID string `json:"projectID"`
	Ratio     string `json:"ratio"`
	CardCount int    `json:"cardCount"`
	// CoverAssetID is the image of the first image card, else the picture of the
	// first 出图卡片 that has one, for a list thumbnail ("" when none).
	CoverAssetID string `json:"coverAssetID"`
	Revision     int    `json:"revision"`
	CreatedAt    string `json:"createdAt"`
	UpdatedAt    string `json:"updatedAt"`
}

func cleanCanvasName(s *Service, name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", s.fail("canvas.name.empty")
	}
	if utf8.RuneCountInString(name) > maxCanvasNameRunes {
		return "", s.fail("canvas.name.long", "max", maxCanvasNameRunes)
	}
	return name, nil
}

// validCanvasID accepts the ids the page makes for cards and links.
func validCanvasID(id string) bool { return validMediaID(id) && len(id) <= maxCanvasIDLen }

// validBox says whether a card, or a place kept for an image, lies on the canvas:
// a finite position inside the canvas and a size of more than nothing and no more
// than maxCardSize.
func validBox(x, y, w, h float64) bool {
	return finite(x, y, w, h) && math.Abs(x) <= maxCanvasCoord && math.Abs(y) <= maxCanvasCoord &&
		w > 0 && h > 0 && w <= maxCardSize && h <= maxCardSize
}

// distinctMediaIDs says whether every id is a valid media id and none repeats.
func distinctMediaIDs(ids []string) bool {
	for i, id := range ids {
		if !validMediaID(id) || slices.Contains(ids[:i], id) {
			return false
		}
	}
	return true
}

// distinctCanvasIDs says whether every id is one the page could have made (a
// request, a clip or an audio) and none repeats.
func distinctCanvasIDs(ids []string) bool {
	for i, id := range ids {
		if !validCanvasID(id) || slices.Contains(ids[:i], id) {
			return false
		}
	}
	return true
}

func finite(v ...float64) bool {
	for _, f := range v {
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return false
		}
	}
	return true
}

func validRatio(r string) bool {
	a, b, ok := strings.Cut(r, ":")
	if !ok || len(a) == 0 || len(a) > 2 || len(b) == 0 || len(b) > 2 || a[0] == '0' || b[0] == '0' {
		return false
	}
	for _, part := range []string{a, b} {
		for _, c := range part {
			if c < '0' || c > '9' {
				return false
			}
		}
	}
	return true
}

// checkCanvas validates what a page sends: ranges, ids, counts and that every
// link joins two cards of the canvas. It also makes empty lists empty arrays.
func (s *Service) checkCanvas(c *Canvas) error {
	if !validRatio(c.Ratio) {
		return s.fail("canvas.ratio.invalid")
	}
	v := c.Viewport
	if !finite(v.X, v.Y, v.K) || math.Abs(v.X) > maxCanvasCoord*10 || math.Abs(v.Y) > maxCanvasCoord*10 || v.K < minZoom || v.K > maxZoom {
		return s.fail("canvas.viewport.range")
	}
	if len(c.Cards) > maxCanvasCards {
		return s.fail("canvas.cards.max", "max", maxCanvasCards)
	}
	if len(c.Links) > maxCanvasLinks {
		return s.fail("canvas.links.max", "max", maxCanvasLinks)
	}
	if c.Cards == nil {
		c.Cards = []CanvasCard{}
	}
	if c.Links == nil {
		c.Links = []CanvasLink{}
	}
	if len(c.ImageConnectionID) > maxCanvasIDLen || len(c.ImageModel) > maxImageModelLen || strings.ContainsFunc(c.ImageConnectionID+c.ImageModel, unicode.IsControl) {
		return s.fail("canvas.imageLine.invalid")
	}
	if len(c.VideoConnectionID) > maxCanvasIDLen || len(c.VideoModel) > maxImageModelLen || (c.VideoResolution != "" && !validResolution(c.VideoResolution)) ||
		(c.Voice != "" && c.Voice != voiceFemale && c.Voice != voiceMale) || strings.ContainsFunc(c.VideoConnectionID+c.VideoModel, unicode.IsControl) {
		return s.fail("canvas.videoLine.invalid")
	}
	if e := s.checkGenerations(c.Generations); e != nil {
		return e
	}
	ids := make(map[string]bool, len(c.Cards)+len(c.Links))
	kinds := make(map[string]string, len(c.Cards))
	scripts, shots, filmCards := 0, map[string]int{}, map[string]int{}
	generating := map[string]int{} // cards of each generating kind
	numbers := map[string]bool{}   // script + number of each shot
	for _, card := range c.Cards {
		if !validCanvasID(card.ID) || ids[card.ID] {
			return s.fail("canvas.card.id")
		}
		ids[card.ID] = true
		kinds[card.ID] = card.Kind
		if !validBox(card.X, card.Y, card.W, card.H) {
			return s.fail("canvas.card.range")
		}
		if e := s.checkCardFields(card); e != nil {
			return e
		}
		switch card.Kind {
		case cardScript:
			scripts++
		case cardShot:
			shots[card.ScriptID]++
			// A shot number is used once in a script.
			key := card.ScriptID + "#" + strconv.Itoa(card.Order)
			if numbers[key] {
				return s.fail("canvas.shot.order")
			}
			numbers[key] = true
		case cardFilm:
			filmCards[card.ScriptID]++
		case cardImageGen, cardVideoGen, cardAudioGen:
			if generating[card.Kind]++; generating[card.Kind] > maxGenCards {
				return s.fail("canvas.gen.max", "max", maxGenCards)
			}
		}
	}
	if scripts > maxScriptCards {
		return s.fail("canvas.script.max", "max", maxScriptCards)
	}
	for _, card := range c.Cards {
		if card.Kind == cardFilm {
			if kinds[card.ScriptID] != cardScript {
				return s.fail("canvas.film.script")
			}
			if filmCards[card.ScriptID] > 1 {
				return s.fail("canvas.film.one")
			}
		}
		if card.Kind != cardShot {
			continue
		}
		if kinds[card.ScriptID] != cardScript {
			return s.fail("canvas.shot.script")
		}
		if shots[card.ScriptID] > maxShotsPerScript {
			return s.fail("canvas.shot.max", "max", maxShotsPerScript)
		}
	}
	joined := make(map[CanvasLink]bool, len(c.Links)) // the same two cards and role, whatever the id
	pictures, texts := map[string]int{}, map[string]int{}
	chain := map[string][]string{} // 出图卡片 linked into other 出图卡片
	for _, link := range c.Links {
		if !validCanvasID(link.ID) || ids[link.ID] {
			return s.fail("canvas.link.invalid")
		}
		ids[link.ID] = true
		if kinds[link.From] == "" || kinds[link.To] == "" || link.From == link.To {
			return s.fail("canvas.link.invalid")
		}
		from, to := kinds[link.From], kinds[link.To]
		switch link.Role {
		case canvasRoleReference, canvasRoleCharacter:
			// A 角色图 goes to a 文字稿 and a 参考图 to a 镜头; both start at an image.
			want := cardShot
			if link.Role == canvasRoleCharacter {
				want = cardScript
			}
			if from != cardImage || to != want {
				return s.fail("canvas.link.kinds")
			}
		case canvasRoleInput:
			if inputKind(from, to) == "" {
				return s.fail("canvas.link.inputKinds")
			}
		default:
			return s.fail("canvas.link.role")
		}
		key := CanvasLink{From: link.From, To: link.To, Role: link.Role}
		if joined[key] {
			return s.fail("canvas.link.duplicate")
		}
		joined[key] = true
		if link.Role != canvasRoleInput {
			continue
		}
		switch inputKind(from, to) {
		case inputPicture:
			most := maxShotReferences
			if to == cardVideoGen {
				most = maxVideoRefs
			}
			if pictures[link.To]++; pictures[link.To] > most {
				return s.fail("canvas.link.pictures", "max", most)
			}
		case inputText:
			if texts[link.To]++; texts[link.To] > maxGenTexts {
				return s.fail("canvas.link.texts", "max", maxGenTexts)
			}
		}
		if from == cardImageGen && to == cardImageGen {
			chain[link.From] = append(chain[link.From], link.To)
		}
	}
	if hasCycle(chain) {
		return s.fail("canvas.link.cycle")
	}
	return nil
}

// hasCycle says whether following the edges can come back to where it started.
func hasCycle(edges map[string][]string) bool {
	done := map[string]bool{} // false while on the way through, true when left
	var visit func(string) bool
	visit = func(node string) bool {
		if left, seen := done[node]; seen {
			return !left
		}
		done[node] = false
		if slices.ContainsFunc(edges[node], visit) {
			return true
		}
		done[node] = true
		return false
	}
	for node := range edges {
		if visit(node) {
			return true
		}
	}
	return false
}

// checkCardFields checks what is particular to one kind of card: its own fields
// are in range and the fields of the other kinds are empty.
func (s *Service) checkCardFields(card CanvasCard) error {
	isImage, isScript, isShot, isFilm, isGroup := card.Kind == cardImage, card.Kind == cardScript, card.Kind == cardShot, card.Kind == cardFilm, card.Kind == cardGroup
	isImageGen, isVideoGen, isAudioGen := card.Kind == cardImageGen, card.Kind == cardVideoGen, card.Kind == cardAudioGen
	if !isImage && !isScript && !isShot && !isFilm && !isGroup && !isImageGen && !isVideoGen && !isAudioGen {
		return s.fail("canvas.card.kind")
	}
	foreign := (!isImage && card.AssetID != "") ||
		(!isScript && (card.Text != "" || card.Look != "" || card.SplitAt != "" || card.SplitJob != "" || card.Pace != "" || card.ShotCount != 0 || card.ShotGot != 0)) ||
		(!isShot && !isFilm && card.ScriptID != "") ||
		(!isShot && (card.Order != 0 || card.Narration != "" || card.Visual != "" || card.Check)) ||
		(!isShot && !isImageGen && (len(card.Candidates) > 0 || card.Chosen != "" || len(card.Requests) > 0 || card.Missed != 0)) ||
		(!isShot && !isVideoGen && (card.Seconds != 0 || len(card.Clips) > 0 || card.ChosenClip != "" || len(card.ClipRequests) > 0)) ||
		(!isImageGen && !isVideoGen && !isAudioGen && card.Prompt != "") ||
		(!isImageGen && card.Count != 0) ||
		(!isImageGen && !isVideoGen && card.Ratio != "") ||
		(!isAudioGen && (card.Voice != "" || len(card.Audios) > 0 || card.ChosenAudio != "" || len(card.AudioRequests) > 0)) ||
		(!isFilm && !isGroup && card.Title != "") ||
		(!isFilm && (card.Transition != "" || card.Subtitles != "" || card.MusicID != "" || card.MusicName != "" || card.MusicVolume != nil || len(card.Films) > 0 || card.ChosenFilm != ""))
	if foreign {
		return s.fail("canvas.card.fields")
	}
	runes := utf8.RuneCountInString
	switch {
	case isImage:
		if !validMediaID(card.AssetID) {
			return s.fail("canvas.card.asset")
		}
	case isScript:
		// An empty text is a card the customer has not written in yet; it cannot
		// be split (SplitScript asks for at least one character).
		if runes(card.Text) > maxScriptRunes {
			return s.fail("canvas.script.long", "max", maxScriptRunes)
		}
		if runes(card.Look) > maxLookRunes {
			return s.fail("canvas.script.lookLong", "max", maxLookRunes)
		}
		if !validFingerprint(card.SplitAt) {
			return s.fail("canvas.script.splitAt")
		}
		if !validPace(card.Pace) {
			return s.fail("canvas.script.pace")
		}
		if card.ShotCount < 0 || card.ShotCount > maxShotsPerScript || card.ShotGot < 0 || card.ShotGot > maxShotsPerScript {
			return s.fail("canvas.script.shotCount")
		}
		if card.SplitJob != "" && !validCanvasID(card.SplitJob) {
			return s.fail("canvas.script.splitJob")
		}
	case isShot:
		if !validCanvasID(card.ScriptID) || card.Order < 1 || card.Order > maxShotsPerScript || card.Seconds < minShotSeconds || card.Seconds > maxShotSeconds {
			return s.fail("canvas.shot.fields")
		}
		if n := runes(card.Narration); n < 1 || n > maxScriptRunes {
			return s.fail("canvas.shot.narration", "max", maxScriptRunes)
		}
		if n := runes(card.Visual); n < 1 || n > maxVisualRunes {
			return s.fail("canvas.shot.visual", "max", maxVisualRunes)
		}
		if len(card.Candidates) > maxCandidates || len(card.Requests) > maxShotRequests {
			return s.fail("canvas.shot.lists", "candidates", maxCandidates, "requests", maxShotRequests)
		}
		for i, id := range card.Candidates {
			if !validMediaID(id) || slices.Contains(card.Candidates[:i], id) {
				return s.fail("canvas.shot.lists", "candidates", maxCandidates, "requests", maxShotRequests)
			}
		}
		for i, id := range card.Requests {
			if !validCanvasID(id) || slices.Contains(card.Requests[:i], id) {
				return s.fail("canvas.shot.lists", "candidates", maxCandidates, "requests", maxShotRequests)
			}
		}
		if card.Chosen != "" && !slices.Contains(card.Candidates, card.Chosen) {
			return s.fail("canvas.shot.chosen")
		}
		if card.Missed < 0 || card.Missed > maxShotRequests*shotImageCount {
			return s.fail("canvas.shot.missed", "max", maxShotRequests*shotImageCount)
		}
		if len(card.Clips) > maxClips || len(card.ClipRequests) > maxClipRequests {
			return s.fail("canvas.shot.clipLists", "clips", maxClips, "requests", maxClipRequests)
		}
		for i, id := range card.Clips {
			if !validCanvasID(id) || slices.Contains(card.Clips[:i], id) {
				return s.fail("canvas.shot.clipLists", "clips", maxClips, "requests", maxClipRequests)
			}
		}
		for i, id := range card.ClipRequests {
			if !validCanvasID(id) || slices.Contains(card.ClipRequests[:i], id) {
				return s.fail("canvas.shot.clipLists", "clips", maxClips, "requests", maxClipRequests)
			}
		}
		if card.ChosenClip != "" && !slices.Contains(card.Clips, card.ChosenClip) {
			return s.fail("canvas.shot.chosenClip")
		}
	case isFilm:
		return s.checkFilmFields(card)
	case isGroup:
		if runes(card.Title) > maxGroupTitleRunes || strings.ContainsFunc(card.Title, unicode.IsControl) {
			return s.fail("canvas.group.title", "max", maxGroupTitleRunes)
		}
	case isImageGen, isVideoGen, isAudioGen:
		return s.checkGenFields(card)
	}
	return nil
}

// checkGenFields checks a card that generates: its prompt and options are in
// range and its lists hold what the page can have made. An empty prompt is a
// card nothing was written on yet.
func (s *Service) checkGenFields(card CanvasCard) error {
	most := maxGenPromptRunes
	switch card.Kind {
	case cardVideoGen:
		most = maxVideoPromptRunes
	case cardAudioGen:
		most = maxAudioPromptRunes
	}
	if utf8.RuneCountInString(card.Prompt) > most {
		return s.fail("canvas.gen.prompt", "max", most)
	}
	if card.Ratio != "" && !validRatio(card.Ratio) {
		return s.fail("canvas.gen.ratio")
	}
	// A list of ids, none twice, no longer than n.
	listed := func(ids []string, n int) bool { return len(ids) <= n && distinctCanvasIDs(ids) }
	switch card.Kind {
	case cardImageGen:
		if card.Count < 0 || card.Count > maxGenImages {
			return s.fail("canvas.imagegen.count", "max", maxGenImages)
		}
		if len(card.Candidates) > maxGenCandidates || !distinctMediaIDs(card.Candidates) || !listed(card.Requests, maxShotRequests) {
			return s.fail("canvas.imagegen.lists", "candidates", maxGenCandidates, "requests", maxShotRequests)
		}
		if card.Chosen != "" && !slices.Contains(card.Candidates, card.Chosen) {
			return s.fail("canvas.imagegen.chosen")
		}
		if card.Missed < 0 || card.Missed > maxShotRequests*maxGenImages {
			return s.fail("canvas.imagegen.missed", "max", maxShotRequests*maxGenImages)
		}
	case cardVideoGen:
		if card.Seconds != 0 && (card.Seconds < minShotSeconds || card.Seconds > maxShotSeconds) {
			return s.fail("canvas.videogen.seconds", "min", minShotSeconds, "max", maxShotSeconds)
		}
		if !listed(card.Clips, maxClips) || !listed(card.ClipRequests, maxClipRequests) {
			return s.fail("canvas.videogen.lists", "clips", maxClips, "requests", maxClipRequests)
		}
		if card.ChosenClip != "" && !slices.Contains(card.Clips, card.ChosenClip) {
			return s.fail("canvas.videogen.chosen")
		}
	case cardAudioGen:
		if card.Voice != "" && card.Voice != cardVoiceStella && card.Voice != cardVoiceTide {
			return s.fail("canvas.audiogen.voice")
		}
		if !listed(card.Audios, maxGenAudios) || !listed(card.AudioRequests, maxGenAudioRequests) {
			return s.fail("canvas.audiogen.lists", "audios", maxGenAudios, "requests", maxGenAudioRequests)
		}
		if card.ChosenAudio != "" && !slices.Contains(card.Audios, card.ChosenAudio) {
			return s.fail("canvas.audiogen.chosen")
		}
	}
	return nil
}

func (s *Service) loadCanvas(id string) (Canvas, error) {
	var c Canvas
	if e := s.store.Get("canvas", id, &c); e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			return c, localizedError{CanvasMissingMarker + s.msg("canvas.missing"), ErrCanvasMissing}
		}
		return c, e
	}
	return c, nil
}

// ListCanvases lists the canvases, the most recently changed first.
func (s *Service) ListCanvases() ([]CanvasSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, e := List[Canvas](s.store, "canvas")
	if e != nil {
		return nil, e
	}
	out := make([]CanvasSummary, 0, len(all))
	for _, c := range all {
		sum := CanvasSummary{ID: c.ID, Name: c.Name, ProjectID: c.ProjectID, Ratio: c.Ratio, CardCount: len(c.Cards), Revision: c.Revision, CreatedAt: c.CreatedAt, UpdatedAt: c.UpdatedAt}
		for _, card := range c.Cards {
			if card.Kind == cardImage {
				sum.CoverAssetID = card.AssetID
				break
			}
			if sum.CoverAssetID == "" {
				sum.CoverAssetID = card.picture() // an 出图卡片's, until an image card is found
			}
		}
		out = append(out, sum)
	}
	// Newest change first; canvases changed or made at the same moment keep a fixed
	// order (newest made first, then by id) whatever the clock resolution.
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if earlier(b.UpdatedAt, a.UpdatedAt) {
			return true
		}
		if earlier(a.UpdatedAt, b.UpdatedAt) {
			return false
		}
		if earlier(b.CreatedAt, a.CreatedAt) {
			return true
		}
		if earlier(a.CreatedAt, b.CreatedAt) {
			return false
		}
		return a.ID < b.ID
	})
	return out, nil
}

// canvasNow is the time stamped on canvas changes; tests replace the clock.
func (s *Service) canvasNow() string {
	if s.canvasClock != nil {
		return s.canvasClock()
	}
	return Now()
}

func (s *Service) GetCanvas(id string) (Canvas, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadCanvas(id)
}

// CreateCanvas makes an empty canvas and a project of the same name; images made
// on the canvas go into that project.
func (s *Service) CreateCanvas(name string) (Canvas, error) {
	name, e := cleanCanvasName(s, name)
	if e != nil {
		return Canvas{}, e
	}
	project, e := s.SaveProject(Project{Name: name})
	if e != nil {
		return Canvas{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.canvasNow()
	c := Canvas{ID: NewID(), Name: name, ProjectID: project.ID, Ratio: defaultRatio, Viewport: CanvasViewport{K: 1}, Cards: []CanvasCard{}, Links: []CanvasLink{}, Revision: 1, CreatedAt: now, UpdatedAt: now}
	if e = s.store.Put("canvas", c.ID, c); e != nil {
		// Do not leave a project behind that no canvas owns.
		s.store.Delete("project", project.ID)
		return Canvas{}, e
	}
	return c, nil
}

// RenameCanvas renames the canvas, and its project while the project still
// carries the canvas's old name (a project the customer renamed keeps its name).
// The revision stays as it is: a page with unsaved changes can still save them.
func (s *Service) RenameCanvas(id, name string) (Canvas, error) {
	name, e := cleanCanvasName(s, name)
	if e != nil {
		return Canvas{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(id)
	if e != nil {
		return c, e
	}
	var p Project
	if s.store.Get("project", c.ProjectID, &p) == nil && p.Name == c.Name && p.Name != name {
		p.Name = name
		if e = s.store.Put("project", p.ID, p); e != nil {
			return Canvas{}, e
		}
	}
	c.Name, c.UpdatedAt = name, s.canvasNow()
	if e = s.store.Put("canvas", id, c); e != nil {
		return Canvas{}, e
	}
	return c, nil
}

// SaveCanvas stores the whole document. It is refused when c.Revision is not the
// stored revision (the canvas was saved from somewhere else meanwhile); the
// error then starts with CanvasConflictMarker and the page fetches the latest
// with GetCanvas. A save bumps the revision and returns the stored document.
// The name, project and creation time belong to the canvas, not to the page.
func (s *Service) SaveCanvas(c Canvas) (Canvas, error) {
	if e := s.checkCanvas(&c); e != nil {
		return Canvas{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	stored, e := s.loadCanvas(c.ID)
	if e != nil {
		return Canvas{}, e
	}
	if c.Revision != stored.Revision {
		return Canvas{}, localizedError{CanvasConflictMarker + s.msg("canvas.conflict"), ErrCanvasConflict}
	}
	// Looking around (pan, zoom) is saved but is not a change of the canvas: it
	// must not move the canvas to the top of the list.
	// Every field of every card counts as a change (a card holds lists, which
	// == cannot compare), and so do the 出图设置.
	layoutSame := stored.Ratio == c.Ratio && stored.ImageConnectionID == c.ImageConnectionID && stored.ImageModel == c.ImageModel &&
		stored.VideoConnectionID == c.VideoConnectionID && stored.VideoModel == c.VideoModel && stored.VideoResolution == c.VideoResolution && stored.Voice == c.Voice &&
		slices.EqualFunc(stored.Cards, c.Cards, CanvasCard.same) && slices.Equal(stored.Links, c.Links) &&
		slices.EqualFunc(stored.Generations, c.Generations, CanvasGeneration.same)
	stored.Ratio, stored.Viewport, stored.Cards, stored.Links = c.Ratio, c.Viewport, c.Cards, c.Links
	stored.Generations = c.Generations
	stored.ImageConnectionID, stored.ImageModel = c.ImageConnectionID, c.ImageModel
	stored.VideoConnectionID, stored.VideoModel, stored.VideoResolution, stored.Voice = c.VideoConnectionID, c.VideoModel, c.VideoResolution, c.Voice
	stored.Revision++
	if !layoutSame {
		stored.UpdatedAt = s.canvasNow()
	}
	if e = s.store.Put("canvas", stored.ID, stored); e != nil {
		return Canvas{}, e
	}
	return stored, nil
}

// DeleteCanvas removes the canvas and the assistant's conversations kept for it;
// its project and the images stay.
func (s *Service) DeleteCanvas(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, e := s.loadCanvas(id); e != nil {
		return e
	}
	s.forgetSplitsLocked(id)
	s.dropUnsentClipsLocked(id)
	s.cancelFilmsOfLocked(id)
	if e := s.store.Delete("canvas", id); e != nil {
		return e
	}
	// Left behind they could never be listed again: the canvas is gone either way.
	_ = s.forgetChatsLocked(id)
	return nil
}

// checkFilmFields checks a 成片 card: its settings are in range and the lists
// of films hold what the page can have made.
func (s *Service) checkFilmFields(card CanvasCard) error {
	if !validCanvasID(card.ScriptID) {
		return s.fail("canvas.film.script")
	}
	if utf8.RuneCountInString(card.Title) > maxFilmTitleRunes || strings.ContainsFunc(card.Title, unicode.IsControl) {
		return s.fail("canvas.film.title", "max", maxFilmTitleRunes)
	}
	if card.Transition != "" && card.Transition != transitionFade && card.Transition != transitionCut {
		return s.fail("canvas.film.settings")
	}
	if card.Subtitles != "" && card.Subtitles != subtitlesOn && card.Subtitles != subtitlesOff {
		return s.fail("canvas.film.settings")
	}
	if (card.MusicID == "") != (card.MusicName == "") || (card.MusicID != "" && !validMediaID(card.MusicID)) ||
		utf8.RuneCountInString(card.MusicName) > maxMusicNameRunes || strings.ContainsFunc(card.MusicName, unicode.IsControl) {
		return s.fail("canvas.film.music")
	}
	if card.MusicVolume != nil && (*card.MusicVolume < 0 || *card.MusicVolume > 100) {
		return s.fail("canvas.film.volume")
	}
	if len(card.Films) > maxFilms {
		return s.fail("canvas.film.lists", "max", maxFilms)
	}
	for i, id := range card.Films {
		if !validCanvasID(id) || slices.Contains(card.Films[:i], id) {
			return s.fail("canvas.film.lists", "max", maxFilms)
		}
	}
	if card.ChosenFilm != "" && !slices.Contains(card.Films, card.ChosenFilm) {
		return s.fail("canvas.film.chosen")
	}
	return nil
}
