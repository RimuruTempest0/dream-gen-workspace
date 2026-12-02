package core

// 视频服务 and 片段 (0.9.2): the pure parts. A 视频服务 is the third kind of
// connection (kind "video") next to the image service and the AI model; this
// file holds what a request to it is made of: the line and its price, the
// prompt (人物与画风, 画面说明, the 旁白 said aloud and the line that keeps text
// out of the picture), the seconds, the 参考图 shrunk to about 100 KB, and the
// request body. The queue that sends, polls and downloads is video_run.go; what
// the canvas asks for (plan, generate, states) is canvas_clips.go.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"image"
	"image/jpeg"
	"imageworkbench/internal/license"
	"strings"
	"time"
	"unicode"

	"golang.org/x/image/draw"
)

const (
	kindVideo      = "video"
	protocolVideos = "openai-videos"
	// defaultVideoModel is the line a new 视频服务 starts with (H3, the fast one).
	defaultVideoModel = "h3-enhanced-fast"
	// defaultVideoResolution is the 清晰度 a canvas uses unless it is set otherwise.
	defaultVideoResolution = "768p"
	voiceFemale            = "female"
	voiceMale              = "male"
	// maxVideoResends is how many times a request whose result is unknown is sent
	// again by itself (the provider's decision for the test phase, 2026-11-25).
	maxVideoResends = 2
	// maxVideoRefs is how many 参考图 a clip request can carry.
	maxVideoRefs = 9
	// maxVideoInflight is how many video requests are under way at once (sending,
	// waiting for the result or downloading); the others queue.
	maxVideoInflight = 6
	videoDir         = "videos"
	// A clip file is never larger than this.
	maxClipBytes = 300 << 20
	// The 参考图 of a clip go along as JPEGs of about this size and long side.
	clipRefMaxBytes = 100 * 1024
	clipRefLongEdge = 768
)

// Times of the video queue; variables so tests can shorten them.
var (
	// videoFirstPoll is the wait between an accepted request and the first look at it.
	videoFirstPoll = 30 * time.Second
	videoPollEvery = 15 * time.Second
	// videoGiveUp is how long a request may be unfinished before its result counts
	// as unknown.
	videoGiveUp = 30 * time.Minute
	// videoPostTimeout is how long the request that carries the 参考图 may take.
	videoPostTimeout = 10 * time.Minute
	videoTick        = time.Second
	// videoResendWait is the least time between a request whose result is unknown
	// and the automatic resend of it (a network that is only just back must not
	// burn both resends in seconds).
	videoResendWait = time.Minute
	// A request whose result is unknown (or that cannot be asked about) is still
	// asked about, which is free: every videoLostPollEvery, and with a growing
	// wait (up to videoCheckBackoffMax) while the asking itself fails. After
	// videoWatchMax the program stops asking.
	videoLostPollEvery   = 5 * time.Minute
	videoCheckBackoffMax = 10 * time.Minute
	videoWatchMax        = 24 * time.Hour
)

func validResolution(r string) bool { return license.ValidVideoResolution(r) }

// VideoBase is the API prefix of a 视频服务: the address may be given ending in
// /videos, which is not part of it.
func VideoBase(base string) string {
	base = strings.TrimRight(base, "/")
	if len(base) >= 7 && strings.EqualFold(base[len(base)-7:], "/videos") {
		base = strings.TrimRight(base[:len(base)-7], "/")
	}
	return base
}

// videoLines keeps the ids of a model list that are video lines: H3 ids, and
// others that name themselves video.
func videoLines(ids []string) []string {
	out := []string{}
	for _, id := range ids {
		l := strings.ToLower(id)
		if strings.HasPrefix(l, "h3-") || strings.Contains(l, "video") || strings.Contains(l, "seedance") {
			out = append(out, id)
		}
	}
	return out
}

// ---- price ------------------------------------------------------------------------

// builtinVideoPrice is the provider's price list (yuan per second) for the
// estimate; lines not in it have no price.
func builtinVideoPrice(model, resolution string) (float64, bool) {
	switch strings.ToLower(model) {
	case "h3-enhanced-fast":
		switch resolution {
		case "480p":
			return 0.05, true
		case "768p":
			return 0.064, true
		}
	case "h3-turbo":
		if resolution == "480p" || resolution == "608p" {
			return 0.03, true
		}
	}
	return 0, false
}

// videoPrice is the price per second used for the estimate: the one the
// connection says, else the built-in list.
func videoPrice(c Connection, model, resolution string) (float64, bool) {
	if c.PerSecond > 0 {
		return c.PerSecond, true
	}
	return builtinVideoPrice(model, resolution)
}

// roundYuan keeps estimates free of floating point dust (to a tenth of a fen).
func roundYuan(v float64) float64 {
	return float64(int64(v*10000+0.5)) / 10000
}

// ---- seconds ------------------------------------------------------------------------

// clipSeconds is the length asked for a shot: its estimated narration time plus
// one second to finish the last word, between 3 and 15.
func clipSeconds(shotSeconds int) int {
	return min(maxShotSeconds, max(minShotSeconds, shotSeconds+1))
}

// ---- the prompt ---------------------------------------------------------------------

// clipNegativePrompt goes along as negative_prompt (case 8 of the H3 probe).
const clipNegativePrompt = "字幕, 文字, 标题, 水印, subtitles, captions, text"

// vietnameseOnly are letters that no other Latin-script language uses: ă đ ơ ư,
// and the forms with a dot below, a hook or a tone mark on â ê ô. (Plain â ê ô ã õ
// are French or Portuguese too.)
const vietnameseOnly = "ăđơưĩũạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ"

// narrationLanguage names the language of a 旁白 for the sentence that has it
// said aloud: "zh" (said in Mandarin) or an English name; "" when it is a
// language the sentence cannot name (the spoken text then has no language tag).
func narrationLanguage(text string) string {
	var han, kana, hangul, latin, ascii, vi int
	for _, r := range strings.ToLower(text) {
		switch {
		case unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r):
			kana++
		case unicode.Is(unicode.Hangul, r):
			hangul++
		case unicode.Is(unicode.Han, r):
			han++
		case unicode.IsLetter(r):
			latin++
			if r < 128 {
				ascii++
			} else if strings.ContainsRune(vietnameseOnly, r) {
				vi++
			}
		}
	}
	switch {
	case kana > 0:
		return "Japanese"
	case hangul > 0:
		return "Korean"
	case han > 0:
		return "zh"
	case vi > 0:
		return "Vietnamese"
	case latin > 0 && ascii == latin:
		return "English"
	}
	return ""
}

// clipRefKind says what one 参考图 of a clip is for.
type clipRefKind int

const (
	refShot      clipRefKind = iota // the picture chosen for the shot
	refCharacter                    // a 角色图 of the shot's script
	refExtra                        // a 参考图 linked to the shot itself
)

// ---- the 参考图 ---------------------------------------------------------------------

// clipReferences are the images a shot's clip is made from, in this order: the
// picture chosen for the shot, the 角色图 of its script, then the shot's own
// 参考图 (a last frame linked to it, for instance). kinds says what each is for.
// At most nine go along; cut is how many were left out.
func clipReferences(c Canvas, shot CanvasCard) (assets []string, kinds []clipRefKind, cut int) {
	if pic := shotPicture(shot); pic != "" {
		assets, kinds = append(assets, pic), append(kinds, refShot)
	}
	cards := map[string]CanvasCard{}
	for _, card := range c.Cards {
		cards[card.ID] = card
	}
	for _, role := range []struct {
		name, to string
		kind     clipRefKind
	}{{canvasRoleCharacter, shot.ScriptID, refCharacter}, {canvasRoleReference, shot.ID, refExtra}} {
		for _, l := range c.Links {
			from := cards[l.From]
			if l.Role == role.name && l.To == role.to && from.Kind == cardImage && !contains(assets, from.AssetID) {
				assets, kinds = append(assets, from.AssetID), append(kinds, role.kind)
			}
		}
	}
	if len(assets) > maxVideoRefs {
		cut = len(assets) - maxVideoRefs
		assets, kinds = assets[:maxVideoRefs], kinds[:maxVideoRefs]
	}
	return assets, kinds, cut
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// shotPicture is the image a shot shows as its own: the chosen candidate, else
// the first; "" when it has none.
func shotPicture(shot CanvasCard) string {
	if shot.Chosen != "" && contains(shot.Candidates, shot.Chosen) {
		return shot.Chosen
	}
	if len(shot.Candidates) > 0 {
		return shot.Candidates[0]
	}
	return ""
}

// compressReference shrinks an image for a clip request: long side at most 768
// pixels, flattened on white and encoded as JPEG of at most about 100 KB. (A
// 3 MB reference made the provider cut the connection while still charging.)
func compressReference(data []byte) ([]byte, error) {
	config, _, e := image.DecodeConfig(bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	if config.Width < 1 || config.Height < 1 || config.Width*config.Height > maxPreviewPixels {
		return nil, errors.New("image too large")
	}
	img, _, e := image.Decode(bytes.NewReader(data))
	if e != nil {
		return nil, e
	}
	w, h := config.Width, config.Height
	if long := max(w, h); long > clipRefLongEdge {
		w, h = max(1, w*clipRefLongEdge/long), max(1, h*clipRefLongEdge/long)
	}
	for {
		out := image.NewRGBA(image.Rect(0, 0, w, h))
		draw.Draw(out, out.Bounds(), image.White, image.Point{}, draw.Src)
		if w == config.Width && h == config.Height {
			draw.Draw(out, out.Bounds(), img, img.Bounds().Min, draw.Over)
		} else {
			draw.CatmullRom.Scale(out, out.Bounds(), img, img.Bounds(), draw.Over, nil)
		}
		out = orient(out, jpegOrientation(data))
		for quality := 85; quality >= 35; quality -= 10 {
			var b bytes.Buffer
			if e = jpeg.Encode(&b, out, &jpeg.Options{Quality: quality}); e != nil {
				return nil, e
			}
			if b.Len() <= clipRefMaxBytes {
				return b.Bytes(), nil
			}
		}
		if max(w, h) <= 64 {
			return nil, errors.New("image cannot be made small enough")
		}
		w, h = max(1, w*85/100), max(1, h*85/100)
	}
}

// ---- the request --------------------------------------------------------------------

// videoBody is the JSON of POST /videos for a task, with its 参考图 already
// shrunk (the order is the order of the task's References).
func videoBody(t VideoTask, refs [][]byte) ([]byte, error) {
	// A task made before 0.9.9 has no negative prompt of its own: it had this one.
	negative := t.NegativePrompt
	if negative == "" {
		negative = clipNegativePrompt
	}
	body := map[string]any{
		"model":           t.Model,
		"prompt":          t.Prompt,
		"seconds":         t.Seconds,
		"resolution":      t.Resolution,
		"ratio":           t.Ratio,
		"negative_prompt": negative,
	}
	if len(refs) > 0 {
		list := make([]map[string]string, 0, len(refs))
		for _, b := range refs {
			list = append(list, map[string]string{"url": "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(b), "role": "reference_image"})
		}
		body["extra"] = map[string]any{"reference_images": list}
	}
	return json.Marshal(body)
}

// ---- the plan: what a confirmation shows and what is sent -----------------------------

// clipJob is one clip to ask for: everything that goes into its request.
type clipJob struct {
	shot    CanvasCard
	seconds int
	// input is what the prompt is made from and key its clipRewriteKey (the prompt
	// itself does not exist yet: a 语言模型 writes it after the customer confirmed).
	input clipPromptInput
	key   string
	refs  []string
	cut   int
}

// planToken says what a plan consisted of (the line, and for every shot its
// seconds, rewrite key and 参考图). The confirmation shows a plan; the request
// that follows must carry its token, so the numbers the customer agreed to are the
// numbers that are sent.
func planToken(line CanvasVideoLine, ratio string, jobs []clipJob) string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%s|%s|%s|%s|%s|%v|%v", line.ConnectionID, line.Model, line.Resolution, line.Voice, ratio, line.Priced, line.PerSecond)
	for _, j := range jobs {
		fmt.Fprintf(h, "\x00%s|%d|%s|%s", j.shot.ID, j.seconds, j.key, strings.Join(j.refs, ","))
	}
	return fmt.Sprintf("%016x", h.Sum64())
}
