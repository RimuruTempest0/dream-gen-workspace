package core

// The pictures the assistant is shown that are not in the library (0.9.22,
// frames of a video for look_at_video): kept in memory only, sent like library
// pictures, and gone with the program.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"io/fs"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// testJPEG is a plain picture of one shade.
func testJPEG(t *testing.T, w, h int, shade uint8) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, w, h))
	for i := range img.Pix {
		img.Pix[i] = shade
	}
	return encodeJPEG(t, img, 90)
}

func encodeJPEG(t *testing.T, img image.Image, quality int) []byte {
	t.Helper()
	var b bytes.Buffer
	if e := jpeg.Encode(&b, img, &jpeg.Options{Quality: quality}); e != nil {
		t.Fatal(e)
	}
	return b.Bytes()
}

// sentJPEG is the picture an image block carries.
func sentJPEG(t *testing.T, block map[string]any) []byte {
	t.Helper()
	source, ok := block["source"].(map[string]any)
	if block["type"] != "image" || !ok || source["type"] != "base64" || source["media_type"] != "image/jpeg" {
		t.Fatal("not a JPEG block:", block["type"])
	}
	data, e := base64.StdEncoding.DecodeString(source["data"].(string))
	if e != nil {
		t.Fatal(e)
	}
	return data
}

func keep(t *testing.T, s *Service, data []byte) string {
	t.Helper()
	id, e := s.AssistKeepPicture(base64.StdEncoding.EncodeToString(data))
	if e != nil {
		t.Fatal(e)
	}
	return id
}

func TestAssistKeepsTheNewestPictures(t *testing.T) {
	s := testService(t)
	first := testJPEG(t, 32, 18, 10)
	id := keep(t, s, first)
	// An asset's id is hexadecimal: this one cannot be one.
	if !validMediaID(id) || !strings.HasPrefix(id, assistKeptPrefix) || strings.Trim(NewID(), "0123456789abcdef") != "" {
		t.Fatal(id)
	}
	block, e := s.assistPicture(id)
	if e != nil || !bytes.Equal(sentJPEG(t, block), first) {
		t.Fatal(e)
	}

	ids := []string{id}
	for i := range assistKeptMax - 1 {
		ids = append(ids, keep(t, s, testJPEG(t, 32, 18, uint8(20+i))))
	}
	if _, e := s.assistPicture(ids[0]); e != nil {
		t.Fatal("the eighth dropped the first:", e)
	}
	ids = append(ids, keep(t, s, testJPEG(t, 32, 18, 200)))
	if _, e := s.assistPicture(ids[0]); e == nil {
		t.Fatal("the ninth kept the first")
	}
	for _, kept := range ids[1:] {
		if _, e := s.assistPicture(kept); e != nil {
			t.Fatal(e)
		}
	}
	if len(s.assist.pictures) != assistKeptMax {
		t.Fatal(len(s.assist.pictures))
	}

	// They go when the program closes, and none is taken after.
	s.cancel()
	s.waitAssist()
	if len(s.assist.pictures) != 0 {
		t.Fatal("kept after closing")
	}
	if _, e := s.keepAssistPicture(first); e == nil || len(s.assist.pictures) != 0 {
		t.Fatal("kept while closing:", e)
	}
}

func TestAssistKeepsOnlyASmallEnoughJPEG(t *testing.T) {
	s := testService(t)
	good := testJPEG(t, 64, 64, 90)
	refused := s.msg("assist.err.picture")
	for name, data := range map[string][]byte{
		"nothing":   {},
		"words":     []byte("not a picture"),
		"a PNG":     tinyPNG(),
		"cut short": good[:len(good)/2],
		"too many":  append(bytes.Clone(good), make([]byte, assistKeptBytes)...),
		"too wide":  testJPEG(t, assistKeptSide+1, 1, 90),
		"too tall":  testJPEG(t, 1, assistKeptSide+1, 90),
	} {
		if id, e := s.keepAssistPicture(data); e == nil || id != "" || e.Error() != refused {
			t.Error(name, id, e)
		}
	}
	for _, text := range []string{"%%%", strings.Repeat("A", base64.StdEncoding.EncodedLen(assistKeptBytes)+4)} {
		if _, e := s.AssistKeepPicture(text); e == nil || e.Error() != refused {
			t.Error(e)
		}
	}
	if len(s.assist.pictures) != 0 {
		t.Fatal("something was kept")
	}
	// The longest side that is taken.
	keep(t, s, testJPEG(t, assistKeptSide, 2, 90))
}

func TestAssistSendsABigKeptPictureSmaller(t *testing.T) {
	s := testService(t)
	img := image.NewRGBA(image.Rect(0, 0, 1400, 1000))
	random := rand.New(rand.NewPCG(1, 2))
	for y := range 1000 {
		for x := range 1400 {
			shade := uint8(random.IntN(120))
			img.Set(x, y, color.RGBA{shade, shade, shade, 255})
		}
	}
	big := encodeJPEG(t, img, 95)
	if len(big) <= assistPictureBytes || len(big) > assistKeptBytes {
		t.Fatal("the picture of this test is", len(big), "bytes")
	}
	block, e := s.assistPicture(keep(t, s, big))
	if e != nil {
		t.Fatal(e)
	}
	sent := sentJPEG(t, block)
	if len(sent) > assistPictureBytes || len(sent) < 2 || sent[0] != 0xFF || sent[1] != 0xD8 {
		t.Fatal(len(sent))
	}
}

func TestAssistStepSendsAKeptPictureAndStoresNothingOfIt(t *testing.T) {
	fake := newAssistFake(t, func(n int, w http.ResponseWriter, r *http.Request) {
		if n == 2 {
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":{"message":"no"}}`))
			return
		}
		sseSaying(w, "看到了")
	})
	s, conn, canvas := assistService(t, fake.URL)
	picture := testJPEG(t, 320, 180, 123)
	id := keep(t, s, picture)
	in := stepInput(canvas, "看看结果")
	in.Turns = append(in.Turns,
		AssistTurn{Role: "assistant", Blocks: []map[string]any{{"type": "tool_use", "id": "t1", "name": "look_at_video", "input": map[string]any{"card": "v1"}}}},
		AssistTurn{Role: "tool", Results: []AssistToolResult{{ID: "t1", Content: "4 frames are attached", Image: id}}})
	sent := func() map[string]any {
		messages := fake.call(fake.hits() - 1).body["messages"].([]any)
		return contentBlocks(t, messages[len(messages)-1])[0]
	}
	step := func() error {
		in.RequestID = NewID()
		_, e := s.AssistStep(in)
		return e
	}

	// A line that does not see gets the sentence and no picture.
	if s.AssistSettings().Sees {
		t.Fatal("a line that was never checked sees")
	}
	if e := step(); e != nil {
		t.Fatal(e)
	}
	if content, _ := sent()["content"].(string); content != "4 frames are attached\nThis language model cannot see pictures." {
		t.Fatal(sent()["content"])
	}

	changeConnection(t, s, conn.ID, func(c *Connection) { c.Capabilities = LLMCapabilities{Model: c.Model, Vision: true} })
	if !s.AssistSettings().Sees {
		t.Fatal("a line that was checked does not see")
	}
	if e := step(); e != nil {
		t.Fatal(e)
	}
	parts := sent()["content"].([]any)
	if parts[0].(map[string]any)["text"] != "4 frames are attached" || !bytes.Equal(sentJPEG(t, parts[1].(map[string]any)), picture) {
		t.Fatal("the picture did not go along")
	}
	// A refused step too.
	failed := step()
	if failed == nil {
		t.Fatal("no refusal")
	}

	// Neither the picture nor its id is in the store, a log, a monitor row, an
	// error or a file.
	private := []string{id, base64.StdEncoding.EncodeToString(picture)[:64]}
	check := func(where, text string) {
		t.Helper()
		for _, p := range private {
			if strings.Contains(text, p) {
				t.Error(where, "holds the picture or its id")
			}
		}
	}
	check("the error", failed.Error())
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, query := range []string{`SELECT body FROM objects`, `SELECT message FROM app_logs`} {
		rows, e := s.store.db.Query(query)
		if e != nil {
			t.Fatal(e)
		}
		n := 0
		for rows.Next() {
			var text string
			if e = rows.Scan(&text); e != nil {
				t.Fatal(e)
			}
			n++
			check(query, text)
		}
		rows.Close()
		if n == 0 {
			t.Fatal("nothing was read:", query)
		}
	}
	files := 0
	if e := filepath.WalkDir(s.store.Root, func(path string, d fs.DirEntry, e error) error {
		if e != nil || d.IsDir() {
			return e
		}
		data, e := os.ReadFile(path)
		if e != nil {
			// (The database's own lock file cannot be read while it is open.)
			return nil
		}
		files++
		if bytes.Contains(data, picture) {
			t.Error("the picture is on disk:", path)
		}
		check(path, string(data))
		return nil
	}); e != nil || files == 0 {
		t.Fatal(files, e)
	}
}

// A picture goes with the steps of the exchange in which it was looked at, and
// with none after the person's next message: its kept bytes go then.
func TestAssistSendsAPictureOnlyInItsExchange(t *testing.T) {
	fake := newAssistFake(t, func(n int, w http.ResponseWriter, r *http.Request) { sseSaying(w, "好") })
	s, conn, canvas := assistService(t, fake.URL)
	changeConnection(t, s, conn.ID, func(c *Connection) { c.Capabilities = LLMCapabilities{Model: c.Model, Vision: true} })
	picture := testJPEG(t, 320, 180, 77)
	id := keep(t, s, picture)
	// Kept for no result (a stopped look): the next step drops it.
	keep(t, s, testJPEG(t, 32, 18, 5))

	in := stepInput(canvas, "看看结果")
	call := func(id, name string) AssistTurn {
		return AssistTurn{Role: "assistant", Blocks: []map[string]any{{"type": "tool_use", "id": id, "name": name, "input": map[string]any{}}}}
	}
	answer := func(r AssistToolResult) AssistTurn { return AssistTurn{Role: "tool", Results: []AssistToolResult{r}} }
	step := func() []any {
		t.Helper()
		in.RequestID = NewID()
		if _, e := s.AssistStep(in); e != nil {
			t.Fatal(e)
		}
		return fake.call(fake.hits() - 1).body["messages"].([]any)
	}
	// The content of the look's own result, wherever it stands by now.
	looked := func(messages []any) any {
		t.Helper()
		for _, m := range messages {
			for _, b := range contentBlocks(t, m) {
				if b["tool_use_id"] == "t1" && b["type"] == "tool_result" {
					return b["content"]
				}
			}
		}
		t.Fatal("the result is not sent")
		return nil
	}
	sent := func(content any) {
		t.Helper()
		parts, ok := content.([]any)
		if !ok || len(parts) != 2 || !bytes.Equal(sentJPEG(t, parts[1].(map[string]any)), picture) {
			t.Fatal("the picture did not go along:", content)
		}
	}

	in.Turns = append(in.Turns, call("t1", "look_at_video"), answer(AssistToolResult{ID: "t1", Content: "4 frames are attached", Image: id}))
	sent(looked(step()))
	if len(s.assist.pictures) != 1 || s.assist.pictures[0].id != id {
		t.Fatal("kept:", len(s.assist.pictures))
	}
	// An answer to ask_user is a result of a tool: the same exchange.
	in.Turns = append(in.Turns, call("t2", "ask_user"), answer(AssistToolResult{ID: "t2", Content: `{"answer":"继续"}`}))
	sent(looked(step()))

	in.Turns = append(in.Turns, AssistTurn{Role: "assistant", Blocks: []map[string]any{{"type": "text", "text": "看过了。"}}}, AssistTurn{Role: "user", Text: "换个话题"})
	messages := step()
	if content := looked(messages); content != "4 frames are attached\n(This picture was shown earlier and is not sent again.)" {
		t.Fatal(content)
	}
	body, e := json.Marshal(messages)
	if e != nil || bytes.Contains(body, []byte(`"type":"image"`)) {
		t.Fatal("a picture went with a later message:", e)
	}
	if len(s.assist.pictures) != 0 {
		t.Fatal("still kept:", len(s.assist.pictures))
	}
}
