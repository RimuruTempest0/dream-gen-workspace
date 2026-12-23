//go:build windows

package core

// Acceptance tests of the 外部工具连接 (0.9.17, spec §8): the whole flow of spec §1
// and one test per item 1–11, all over real HTTP on a free port, with the real
// tool list and a fake upstream. Nothing here calls a tool function, and answers
// are read into types of this file, so the field names are the spec's.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// ---- the program and its client ------------------------------------------------

// accApp is the program as main.go wires it (a Service, and an MCPServer that asks
// for the current one) and a client whose configuration, the address and the
// Authorization header, is made once and never changed by the program.
type accApp struct {
	t    *testing.T
	dir  string
	mcp  *MCPServer
	port int
	// header is the client's saved Authorization header.
	header string
	id     atomic.Int64

	mu   sync.Mutex
	svc  *Service
	down bool
	seen []string // every answer the client received, headers and body
}

func (a *accApp) s() *Service {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.svc
}

func (a *accApp) use(s *Service) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.svc = s
}

// launch is the program starting on its data folder.
func (a *accApp) launch() {
	a.t.Helper()
	s, e := NewService(a.dir)
	if e != nil {
		a.t.Fatal(e)
	}
	s.Start(nil)
	a.use(s)
	a.down = false
	a.mcp = NewMCPServer(a.s)
	a.mcp.Sync()
}

// quit is app.shutdown: the port first, then the Service.
func (a *accApp) quit() {
	if a.down {
		return
	}
	a.down = true
	a.mcp.Stop()
	a.s().Close()
}

func (a *accApp) restart() {
	a.t.Helper()
	a.quit()
	a.launch()
}

// accStart launches the program on a new data folder and switches the connection
// on as the settings page does.
func accStart(t *testing.T) *accApp {
	t.Helper()
	a := &accApp{t: t, dir: filepath.Join(t.TempDir(), "数据"), port: freeMCPPort(t)}
	a.launch()
	t.Cleanup(a.quit)
	a.must(a.s().SetMCPPort(a.port))
	a.must(a.s().SetMCPEnabled(true))
	a.mcp.Sync()
	token, e := a.s().MCPToken()
	a.must(e)
	a.header = "Bearer " + token
	if v, e := a.mcp.Settings(); e != nil || v.State != "running" {
		t.Fatalf("not running: %+v %v", v, e)
	}
	return a
}

func (a *accApp) must(e error) {
	a.t.Helper()
	if e != nil {
		a.t.Fatal(e)
	}
}

func (a *accApp) token() string { return strings.TrimPrefix(a.header, "Bearer ") }

// send is one HTTP request with the client's configuration; change may spoil it.
func (a *accApp) send(method, path, body string, change func(*http.Request)) (int, string, error) {
	r, e := http.NewRequest(method, "http://127.0.0.1:"+strconv.Itoa(a.port)+path, strings.NewReader(body))
	if e != nil {
		return 0, "", e
	}
	r.Header.Set("Authorization", a.header)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	if change != nil {
		change(r)
	}
	client := &http.Client{Timeout: 90 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	resp, e := client.Do(r)
	if e != nil {
		return 0, "", e
	}
	defer resp.Body.Close()
	b, e := io.ReadAll(resp.Body)
	var head bytes.Buffer
	_ = resp.Header.Write(&head)
	a.mu.Lock()
	a.seen = append(a.seen, head.String()+string(b))
	a.mu.Unlock()
	return resp.StatusCode, string(b), e
}

type accRPC struct {
	Result map[string]any `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func (a *accApp) rpc(method string, params any) (accRPC, error) {
	var out accRPC
	message := map[string]any{"jsonrpc": "2.0", "id": a.id.Add(1), "method": method}
	if params != nil {
		message["params"] = params
	}
	b, e := json.Marshal(message)
	if e != nil {
		return out, e
	}
	status, body, e := a.send("POST", "/mcp", string(b), nil)
	if e != nil {
		return out, e
	}
	if status != 200 {
		return out, fmt.Errorf("%s: HTTP %d %s", method, status, body)
	}
	return out, json.Unmarshal([]byte(body), &out)
}

type accResult struct {
	data    map[string]any
	content []map[string]any
	failed  bool
}

// call is tools/call. It is safe in any goroutine.
func (a *accApp) call(name string, args any) (accResult, error) {
	var out accResult
	if args == nil {
		args = map[string]any{}
	}
	v, e := a.rpc("tools/call", map[string]any{"name": name, "arguments": args})
	if e != nil {
		return out, e
	}
	if v.Error != nil {
		return out, fmt.Errorf("%s: JSON-RPC %d %s", name, v.Error.Code, v.Error.Message)
	}
	out.data, _ = v.Result["structuredContent"].(map[string]any)
	blocks, _ := v.Result["content"].([]any)
	for _, b := range blocks {
		if m, ok := b.(map[string]any); ok {
			out.content = append(out.content, m)
		}
	}
	var ok bool
	out.failed, ok = v.Result["isError"].(bool)
	if !ok || out.data == nil || len(out.content) == 0 {
		return out, fmt.Errorf("%s: result %v", name, v.Result)
	}
	var text map[string]any
	last := out.content[len(out.content)-1]
	if s, _ := last["text"].(string); last["type"] != "text" || json.Unmarshal([]byte(s), &text) != nil || accJSON(text) != accJSON(out.data) {
		return out, fmt.Errorf("%s: the JSON text differs from structuredContent: %v", name, last)
	}
	return out, nil
}

func accJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func accInto(t *testing.T, data map[string]any, into any) {
	t.Helper()
	if e := json.Unmarshal([]byte(accJSON(data)), into); e != nil {
		t.Fatal(e)
	}
}

// ok is a call that must succeed.
func (a *accApp) ok(name string, args, into any) accResult {
	a.t.Helper()
	v, e := a.call(name, args)
	if e != nil {
		a.t.Fatal(e)
	}
	if v.failed {
		a.t.Fatalf("%s %s: %s", name, accJSON(args), accJSON(v.data))
	}
	if into != nil {
		accInto(a.t, v.data, into)
	}
	return v
}

type accError struct {
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	Retryable bool           `json:"retryable"`
	NextStep  string         `json:"nextStep"`
	Details   map[string]any `json:"details"`
}

// refused is a call that must end in isError with one of codes.
func (a *accApp) refused(name string, args any, codes ...string) accError {
	a.t.Helper()
	v, e := a.call(name, args)
	if e != nil {
		a.t.Fatal(e)
	}
	var out accError
	accInto(a.t, v.data, &out)
	if !v.failed || !slices.Contains(codes, out.Code) || out.Message == "" || out.NextStep == "" {
		a.t.Fatalf("%s %s: want %v, got %s", name, accJSON(args), codes, accJSON(v.data))
	}
	return out
}

type accImageRef struct {
	TaskID      string `json:"taskID"`
	PromptIndex int    `json:"promptIndex"`
	Status      string `json:"status"`
}

type accGenerated struct {
	BatchID string        `json:"batchID"`
	Reused  bool          `json:"reused"`
	Images  []accImageRef `json:"images"`
	Service struct {
		ID, Name string
	} `json:"service"`
	Model, Size, Quality string
	Estimate             struct {
		Images          int      `json:"images"`
		SecondsPerImage *int     `json:"secondsPerImage"`
		Cost            *float64 `json:"cost"`
		CostUnit        string   `json:"costUnit"`
	} `json:"estimate"`
	UsedToday int `json:"usedToday"`
}

type accImage struct {
	TaskID         string    `json:"taskID"`
	PromptIndex    int       `json:"promptIndex"`
	Status         string    `json:"status"`
	AssetIDs       []string  `json:"assetIDs"`
	Width          int       `json:"width"`
	Height         int       `json:"height"`
	SentPrompt     string    `json:"sentPrompt"`
	Attempts       int       `json:"attempts"`
	Error          *accError `json:"error"`
	ElapsedSeconds int       `json:"elapsedSeconds"`
}

type accCounts struct{ Succeeded, Failed, Active, Blocked int }

type accBatch struct {
	BatchID string     `json:"batchID"`
	Done    bool       `json:"done"`
	Counts  accCounts  `json:"counts"`
	Images  []accImage `json:"images"`
}

type accStatus struct {
	AppVersion     string   `json:"appVersion"`
	Ready          bool     `json:"ready"`
	NotReadyReason string   `json:"notReadyReason"`
	AllowedFolders []string `json:"allowedFolders"`
	Limits         struct {
		MaxImagesPerRequest, DailyLimit, UsedToday, MaxReferences, MaxImageBytes int
	} `json:"limits"`
	ActiveImages int `json:"activeImages"`
}

type accImported struct {
	Images []struct {
		AssetID, Name string
		Width, Height int
	}
}

type accExported struct {
	Files []struct {
		Path          string
		Width, Height int
		Bytes         int
	}
}

type accRecent struct {
	Batches []struct {
		BatchID, CreatedAt, Prompt string
		Counts                     accCounts
		AssetIDs                   []string
	}
}

type accRetried struct {
	BatchID, TaskID string
	Charged         bool
}

func accAsk(id string, more ...any) map[string]any {
	args := map[string]any{"requestID": id, "prompts": []string{"一只狐狸 " + id}}
	for i := 0; i+1 < len(more); i += 2 {
		args[more[i].(string)] = more[i+1]
	}
	return args
}

func (a *accApp) generate(args map[string]any) accGenerated {
	a.t.Helper()
	var v accGenerated
	a.ok("generate_images", args, &v)
	return v
}

func (a *accApp) batch(id string, wait int) accBatch {
	a.t.Helper()
	var v accBatch
	a.ok("get_batch", map[string]any{"batchID": id, "waitSeconds": wait}, &v)
	return v
}

// finished waits through get_batch until the batch is done.
func (a *accApp) finished(id string) accBatch {
	a.t.Helper()
	for range 4 {
		if v := a.batch(id, 20); v.Done {
			return v
		}
	}
	a.t.Fatalf("batch %s not done: %+v", id, a.batch(id, 0))
	return accBatch{}
}

func (a *accApp) used() int {
	a.t.Helper()
	var v accStatus
	a.ok("workbench_status", nil, &v)
	return v.Limits.UsedToday
}

func (a *accApp) tasks() []Task {
	a.t.Helper()
	page, e := a.s().ListTasks("", 0, 200) // what 生成记录 lists
	a.must(e)
	return page.Items
}

func (a *accApp) assets() []Asset {
	a.t.Helper()
	page, e := a.s().ListAssets("", 0, 200) // what 作品与素材 lists
	a.must(e)
	return page.Items
}

// allow makes a folder and allows it, as the settings page does.
func (a *accApp) allow(path string) string {
	a.t.Helper()
	a.must(os.MkdirAll(path, 0o700))
	real, e := realPath(path)
	a.must(e)
	a.must(a.s().AddMCPFolder(real))
	return real
}

// listening reports whether anything accepts connections on the port.
func listening(port int) bool {
	c, e := net.DialTimeout("tcp4", "127.0.0.1:"+strconv.Itoa(port), 300*time.Millisecond)
	if e != nil {
		return false
	}
	_ = c.Close()
	return true
}

// ---- the fake upstream -----------------------------------------------------------

// accSent is one image request the upstream received.
type accSent struct {
	path, prompt, model, size, quality, auth string
	images                                   [][]byte
}

// accRelay is a counting fake of the image relay, the LLM and the result host.
// answer picks the reply to the n-th image request (from 1); while hold is set,
// every image request waits for it to be closed.
type accRelay struct {
	server *httptest.Server

	mu       sync.Mutex
	sent     []accSent
	hold     chan struct{}
	answer   func(n int, r accSent) string
	llm      func() (status int, text string)
	llmCalls int
	picture  []byte
	// resultURL is what a "link" reply names; pictureStatus answers its download.
	resultURL     string
	pictureStatus int
	downloads     int
	// echo, if set, is quoted in every refusal, with the Authorization received.
	echo string
}

func newAccRelay(t *testing.T) *accRelay {
	t.Helper()
	r := &accRelay{picture: tinyPNG(), pictureStatus: 200}
	r.server = httptest.NewServer(http.HandlerFunc(r.serve))
	r.resultURL = r.server.URL + "/results/picture.png?sig=acc-signed-result"
	t.Cleanup(func() {
		r.release()
		r.server.CloseClientConnections()
		r.server.Close()
	})
	return r
}

func (r *accRelay) set(change func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	change()
}

func (r *accRelay) block() { r.set(func() { r.hold = make(chan struct{}) }) }

func (r *accRelay) release() {
	r.set(func() {
		if r.hold != nil {
			close(r.hold)
			r.hold = nil
		}
	})
}

func (r *accRelay) hits() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.sent)
}

func (r *accRelay) request(i int) accSent {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sent[i]
}

func (r *accRelay) always(kind string) {
	r.set(func() { r.answer = func(int, accSent) string { return kind } })
}

func (r *accRelay) serve(w http.ResponseWriter, req *http.Request) {
	path := req.URL.Path
	auth := req.Header.Get("Authorization") + req.Header.Get("x-api-key")
	reply := func(status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	r.mu.Lock()
	echo := r.echo
	r.mu.Unlock()
	refuse := func(status int, message string) {
		if echo != "" {
			message += " | " + echo + " auth=" + auth
		}
		reply(status, map[string]any{"error": map[string]string{"message": message}})
	}
	switch {
	case strings.HasSuffix(path, "/models"):
		_, _ = io.Copy(io.Discard, req.Body)
		reply(200, map[string]any{"data": []map[string]string{{"id": "test-image"}}})
		return
	case strings.HasSuffix(path, "/messages"):
		_, _ = io.Copy(io.Discard, req.Body)
		r.mu.Lock()
		r.llmCalls++
		llm := r.llm
		r.mu.Unlock()
		status, text := 500, "the LLM is down"
		if llm != nil {
			status, text = llm()
		}
		switch {
		case status == 0: // the connection is cut without an answer
			if c, _, e := w.(http.Hijacker).Hijack(); e == nil {
				_ = c.Close()
			}
		case status != 200:
			refuse(status, text)
		default:
			reply(200, map[string]any{"content": []map[string]string{{"type": "text", "text": text}}, "stop_reason": "end_turn"})
		}
		return
	case !strings.Contains(path, "/images/"):
		r.mu.Lock()
		r.downloads++
		status, picture := r.pictureStatus, r.picture
		r.mu.Unlock()
		if status != 200 {
			w.WriteHeader(status)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(picture)
		return
	}
	sent := accSent{path: path, auth: auth}
	if parts, e := req.MultipartReader(); e == nil {
		fields := map[string]string{}
		for {
			p, e := parts.NextPart()
			if e != nil {
				break
			}
			b, _ := io.ReadAll(p)
			if p.FileName() != "" {
				sent.images = append(sent.images, b)
			} else {
				fields[p.FormName()] = string(b)
			}
		}
		sent.prompt, sent.model, sent.size, sent.quality = fields["prompt"], fields["model"], fields["size"], fields["quality"]
	} else {
		var in struct{ Prompt, Model, Size, Quality string }
		_ = json.NewDecoder(req.Body).Decode(&in)
		sent.prompt, sent.model, sent.size, sent.quality = in.Prompt, in.Model, in.Size, in.Quality
	}
	r.mu.Lock()
	r.sent = append(r.sent, sent)
	n, hold, answer, picture, resultURL := len(r.sent), r.hold, r.answer, r.picture, r.resultURL
	r.mu.Unlock()
	if hold != nil {
		select {
		case <-hold:
		case <-req.Context().Done():
			return
		}
	}
	kind := "ok"
	if answer != nil {
		kind = answer(n, sent)
	}
	switch kind {
	case "ok":
		reply(200, map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(picture)}}})
	case "link":
		reply(200, map[string]any{"data": []map[string]string{{"url": resultURL}}})
	case "cut": // the reply stops half way: the result is unknown
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", "4096")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"AAAA`))
		w.(http.Flusher).Flush()
		if c, _, e := w.(http.Hijacker).Hijack(); e == nil {
			_ = c.Close()
		}
	case "drop": // closed without any reply
		if c, _, e := w.(http.Hijacker).Hijack(); e == nil {
			_ = c.Close()
		}
	case "slow": // longer than the client waits
		select {
		case <-req.Context().Done():
		case <-time.After(5 * time.Second):
		}
	case "policy":
		refuse(400, "Your request was rejected by the safety system")
	case "balance":
		refuse(402, "insufficient balance")
	case "auth":
		refuse(401, "invalid api key")
	case "gateway":
		refuse(504, "gateway timeout")
	case "redirect":
		w.Header().Set("Location", resultURL)
		refuse(302, "moved")
	case "garbage":
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<html>" + echo + " " + auth))
	default:
		refuse(400, "unsupported size")
	}
}

// service saves an image service on the relay, as the settings page does.
func (a *accApp) service(name, base, key string) Connection {
	a.t.Helper()
	c, e := a.s().SaveConnection(ConnectionInput{Name: name, BaseURL: base, Model: "test-image", Key: key})
	a.must(e)
	return c
}

// ---- pictures ----------------------------------------------------------------------

// accNoisePNG does not compress: the worst case for the size of a preview.
func accNoisePNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	rng := rand.New(rand.NewSource(int64(w*7 + h)))
	_, _ = rng.Read(img.Pix)
	for i := 3; i < len(img.Pix); i += 4 {
		img.Pix[i] = 255
	}
	var b bytes.Buffer
	if e := png.Encode(&b, img); e != nil {
		t.Fatal(e)
	}
	return b.Bytes()
}

func accJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	img, e := png.Decode(bytes.NewReader(accNoisePNG(t, w, h)))
	if e != nil {
		t.Fatal(e)
	}
	if e = jpeg.Encode(&b, img, &jpeg.Options{Quality: 92}); e != nil {
		t.Fatal(e)
	}
	return b.Bytes()
}

func accFile(t *testing.T, path string) []byte {
	t.Helper()
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	return b
}

func accKeys(v any) string {
	m, ok := v.(map[string]any)
	if !ok {
		return fmt.Sprintf("not an object: %v", v)
	}
	keys := []string{}
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return strings.Join(keys, " ")
}

func accFirst(v any) any {
	list, _ := v.([]any)
	if len(list) == 0 {
		return nil
	}
	return list[0]
}

// ---- the whole flow of spec §1 ----------------------------------------------------

// A client connects, looks at the services, imports references, submits, waits,
// looks at the picture and exports it, without the interface and without the
// language model. The answers carry exactly the fields of spec §4.
func TestMCPAcceptance00TheWholeFlow(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	result := accNoisePNG(t, 320, 200)
	relay.set(func() { relay.picture = result })
	connection := a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	if _, e := a.s().SaveConnection(ConnectionInput{Kind: "llm", Name: "语言模型", BaseURL: relay.server.URL + "/v1", Model: "m", Key: "sk-acc-llm-key"}); e != nil {
		t.Fatal(e)
	}
	folder := a.allow(filepath.Join(t.TempDir(), "concept"))

	// The handshake of a client.
	for asked, want := range map[string]string{"2025-06-18": "2025-06-18", "1999-01-01": mcpProtocolVersions[0]} {
		v, e := a.rpc("initialize", map[string]any{"protocolVersion": asked, "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "c", "version": "1"}})
		if e != nil || v.Error != nil || v.Result["protocolVersion"] != want {
			t.Fatalf("initialize %s: %+v %v", asked, v, e)
		}
	}
	if status, body, e := a.send("POST", "/mcp", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, nil); e != nil || status != 202 || body != "" {
		t.Fatalf("notification: %d %q %v", status, body, e)
	}
	if status, _, e := a.send("GET", "/mcp", "", nil); e != nil || status != 405 {
		t.Fatalf("GET: %d %v", status, e)
	}
	if v, e := a.rpc("resources/list", nil); e != nil || v.Error == nil || v.Error.Code != -32601 {
		t.Fatalf("unknown method: %+v %v", v, e)
	}
	listed, e := a.rpc("tools/list", nil)
	a.must(e)
	names := []string{}
	for _, raw := range listed.Result["tools"].([]any) {
		tool := raw.(map[string]any)
		name := tool["name"].(string)
		names = append(names, name)
		schema := tool["inputSchema"].(map[string]any)
		if schema["additionalProperties"] != false || tool["description"] == "" {
			t.Errorf("%s: %v", name, tool)
		}
		notes := tool["annotations"].(map[string]any)
		reads := slices.Contains([]string{"workbench_status", "list_image_services", "view_image", "get_batch", "list_recent_batches"}, name)
		pays := name == "generate_images" || name == "retry_image"
		if notes["readOnlyHint"] != reads || notes["openWorldHint"] != pays {
			t.Errorf("%s: annotations %v", name, notes)
		}
		// Those that pay say so (retry_image does only for some states).
		if pays && !strings.Contains(tool["description"].(string), "产生费用") {
			t.Errorf("%s: no word of the cost: %s", name, tool["description"])
		}
	}
	slices.Sort(names)
	if got := strings.Join(names, " "); got != "cancel_batch export_images generate_images get_batch import_references list_image_services list_recent_batches retry_image view_image workbench_status" {
		t.Fatal("tools:", got)
	}

	// 1. What is there.
	var status accStatus
	v := a.ok("workbench_status", nil, &status)
	if accKeys(v.data) != "activeImages allowedFolders appVersion limits notReadyReason ready" || accKeys(v.data["limits"]) != "dailyLimit maxImageBytes maxImagesPerRequest maxReferences usedToday" {
		t.Fatal("status fields:", accJSON(v.data))
	}
	if !status.Ready || status.AppVersion != AppVersion || !slices.Equal(status.AllowedFolders, []string{folder}) || status.Limits.MaxImagesPerRequest != 4 ||
		status.Limits.DailyLimit != 20 || status.Limits.UsedToday != 0 || status.Limits.MaxReferences != 4 || status.Limits.MaxImageBytes != 33554432 {
		t.Fatalf("%+v", status)
	}
	var services struct {
		Services []struct {
			ID, Name, DefaultModel string
			IsDefault              bool
		}
		Sizes, Qualities []string
	}
	v = a.ok("list_image_services", nil, &services)
	if accKeys(v.data) != "qualities services sizes" || accKeys(accFirst(v.data["services"])) != "defaultModel id isDefault name" {
		t.Fatal("service fields:", accJSON(v.data))
	}
	if len(services.Services) != 1 || services.Services[0].ID != connection.ID || !services.Services[0].IsDefault || services.Services[0].DefaultModel != "test-image" ||
		strings.Join(services.Sizes, " ") != "auto 1024x1024 1536x1024 1024x1536 1792x1024 1024x1792" || strings.Join(services.Qualities, " ") != "auto low medium high" {
		t.Fatalf("%+v", services)
	}

	// 2. Two references.
	first := writeFile(t, filepath.Join(folder, "参考", "正面.png"), accNoisePNG(t, 90, 60))
	second := writeFile(t, filepath.Join(folder, "参考", "side.jpg"), accJPEG(t, 60, 90))
	var imported accImported
	v = a.ok("import_references", map[string]any{"paths": []string{second, first}}, &imported)
	if accKeys(accFirst(v.data["images"])) != "assetID height name width" || len(imported.Images) != 2 || imported.Images[0].Name != "side.jpg" ||
		imported.Images[0].Width != 60 || imported.Images[1].Height != 60 {
		t.Fatal("import:", accJSON(v.data))
	}
	refs := []string{imported.Images[0].AssetID, imported.Images[1].AssetID}

	// 3. Submit: it answers while the image is still being made.
	relay.block()
	prompt := "  设定图：银色长发，\"STAR\" 字样。\n\t保留这些空白  "
	var made accGenerated
	v = a.ok("generate_images", map[string]any{"requestID": "flow-1", "prompts": []string{prompt}, "references": refs, "size": "1536x1024", "quality": "high", "projectName": "设定"}, &made)
	if accKeys(v.data) != "batchID estimate images model quality reused service size usedToday" || accKeys(v.data["estimate"]) != "cost costUnit images secondsPerImage" ||
		accKeys(v.data["service"]) != "id name" || accKeys(accFirst(v.data["images"])) != "promptIndex status taskID" {
		t.Fatal("generate fields:", accJSON(v.data))
	}
	if made.BatchID == "" || made.Reused || len(made.Images) != 1 || made.Images[0].Status != "queued" || made.Service.ID != connection.ID || made.Model != "test-image" ||
		made.Size != "1536x1024" || made.Quality != "high" || made.Estimate.Cost != nil || made.Estimate.Images != 1 || made.UsedToday != 1 {
		t.Fatalf("%+v", made)
	}

	// 4. Wait for it.
	time.AfterFunc(700*time.Millisecond, relay.release)
	v = a.ok("get_batch", map[string]any{"batchID": made.BatchID, "waitSeconds": 30}, nil)
	var batch accBatch
	accInto(t, v.data, &batch)
	if accKeys(v.data) != "batchID counts done images" || accKeys(v.data["counts"]) != "active blocked failed succeeded" ||
		accKeys(accFirst(v.data["images"])) != "assetIDs attempts elapsedSeconds error height promptIndex sentPrompt status taskID width" {
		t.Fatal("batch fields:", accJSON(v.data))
	}
	got := batch.Images[0]
	if !batch.Done || batch.Counts != (accCounts{Succeeded: 1}) || got.Status != "succeeded" || got.Attempts != 1 || got.Error != nil ||
		got.Width != 320 || got.Height != 200 || got.SentPrompt != prompt || len(got.AssetIDs) != 1 {
		t.Fatalf("%+v", batch)
	}
	sent := relay.request(0)
	if relay.hits() != 1 || sent.path != "/v1/images/edits" || sent.prompt != prompt || sent.model != "test-image" || sent.size != "1536x1024" || sent.quality != "high" ||
		len(sent.images) != 2 || !bytes.Equal(sent.images[0], accFile(t, second)) || !bytes.Equal(sent.images[1], accFile(t, first)) {
		t.Fatalf("upstream received %d requests; path %s prompt %q images %d", relay.hits(), sent.path, sent.prompt, len(sent.images))
	}
	if relay.llmCalls != 0 {
		t.Fatal("the language model was called", relay.llmCalls)
	}

	// 5. Look at it.
	v = a.ok("view_image", map[string]any{"assetID": got.AssetIDs[0]}, nil)
	if len(v.content) != 2 || v.content[0]["type"] != "image" || v.content[0]["mimeType"] != "image/jpeg" || accKeys(v.data) != "assetID height width" {
		t.Fatal("view:", accKeys(v.data), len(v.content))
	}

	// 6. Export the original.
	var files accExported
	v = a.ok("export_images", map[string]any{"folder": filepath.Join(folder, "角色"), "items": []map[string]string{{"assetID": got.AssetIDs[0], "fileName": "定稿 v1"}}}, &files)
	if accKeys(accFirst(v.data["files"])) != "bytes height path width" || len(files.Files) != 1 || files.Files[0].Path != filepath.Join(folder, "角色", "定稿 v1.png") ||
		files.Files[0].Bytes != len(result) || !bytes.Equal(accFile(t, files.Files[0].Path), result) {
		t.Fatal("export:", accJSON(v.data))
	}

	// It is in 生成记录 and 作品与素材 as an external tool's.
	tasks := a.tasks()
	if len(tasks) != 1 || tasks[0].Origin != "mcp" {
		t.Fatalf("tasks %+v", tasks)
	}
	for _, x := range a.assets() {
		if x.Origin != "mcp" {
			t.Fatalf("asset %+v", x)
		}
	}
	projects, e := a.s().ListProjects()
	a.must(e)
	if len(projects) != 1 || projects[0].Name != "设定" || tasks[0].ProjectID != projects[0].ID {
		t.Fatalf("projects %+v", projects)
	}
	var recent accRecent
	v = a.ok("list_recent_batches", nil, &recent)
	if accKeys(accFirst(v.data["batches"])) != "assetIDs batchID counts createdAt prompt" || len(recent.Batches) != 1 || recent.Batches[0].BatchID != made.BatchID ||
		!slices.Equal(recent.Batches[0].AssetIDs, got.AssetIDs) {
		t.Fatal("recent:", accJSON(v.data))
	}
	if _, e = time.Parse(time.RFC3339, recent.Batches[0].CreatedAt); e != nil {
		t.Fatal(e)
	}
	// The log has one line per call with the tool and the batch, and neither the
	// prompt nor the token.
	logs := accLogs(t, a.s())
	calls := map[string]int{}
	for _, line := range logs {
		if line.Source == "mcp" {
			for _, name := range names {
				if strings.Contains(line.Message, name) {
					calls[name]++
				}
			}
			if strings.Contains(line.Message, "generate_images") && !strings.Contains(line.Message, made.BatchID) {
				t.Error("no batch in", line.Message)
			}
		}
		if strings.Contains(line.Message, "银色长发") || strings.Contains(line.Message, a.token()) {
			t.Error("log:", line.Message)
		}
	}
	for _, name := range []string{"workbench_status", "list_image_services", "import_references", "generate_images", "get_batch", "view_image", "export_images", "list_recent_batches"} {
		if calls[name] != 1 {
			t.Errorf("%s: %d log lines", name, calls[name])
		}
	}
}

func accLogs(t *testing.T, s *Service) []LogEntry {
	t.Helper()
	out := []LogEntry{}
	for {
		page, e := s.ListLogs("", "", "", len(out), 200)
		if e != nil {
			t.Fatal(e)
		}
		out = append(out, page.Items...)
		if len(page.Items) == 0 || len(out) >= page.Total {
			return out
		}
	}
}

// ---- 1. strangers ------------------------------------------------------------------

// No token, a wrong token, an Origin header or a wrong Host: refused, and nothing
// is run, not even a tool that costs money.
func TestMCPAcceptance01StrangersAreRefused(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	port, token := strconv.Itoa(a.port), a.token()
	pay := accJSON(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": "generate_images", "arguments": accAsk("stranger")}})
	header := func(key, value string) func(*http.Request) {
		return func(r *http.Request) { r.Header.Set(key, value) }
	}
	auth := func(v string) func(*http.Request) { return header("Authorization", v) }
	host := func(h string) func(*http.Request) { return func(r *http.Request) { r.Host = h } }
	cases := map[string]func(*http.Request){
		"no token":              func(r *http.Request) { r.Header.Del("Authorization") },
		"empty header":          auth(""),
		"empty token":           auth("Bearer "),
		"wrong token":           auth("Bearer " + strings.Repeat("0", len(token))),
		"token without scheme":  auth(token),
		"token cut short":       auth("Bearer " + token[:len(token)-1]),
		"token made longer":     auth("Bearer " + token + "0"),
		"basic":                 auth("Basic " + base64.StdEncoding.EncodeToString([]byte(":"+token))),
		"two spaces":            auth("Bearer  " + token),
		"Origin of this server": header("Origin", "http://127.0.0.1:"+port),
		"Origin localhost":      header("Origin", "http://localhost:"+port),
		"Origin of a web page":  header("Origin", "https://evil.example"),
		"Origin null":           header("Origin", "null"),
		"Origin empty":          func(r *http.Request) { r.Header["Origin"] = []string{""} },
		"Host of a web page":    host("evil.example"),
		"Host rebound":          host("evil.example:" + port),
		"Host like ours":        host("localhost.evil.example:" + port),
		"Host without port":     host("127.0.0.1"),
		"Host other port":       host("127.0.0.1:1"),
		"Host IPv6":             host("[::1]:" + port),
		"Host other loopback":   host("127.0.0.2:" + port),
		"Host all addresses":    host("0.0.0.0:" + port),
	}
	for name, change := range cases {
		for _, path := range []string{"/mcp", "/", "/mcp?token=" + token} {
			status, body, e := a.send("POST", path, pay, change)
			if e != nil || status != 401 && status != 403 {
				t.Errorf("%s %s: %d %q %v", name, path, status, body, e)
			}
			if strings.Contains(body, token) {
				t.Errorf("%s: the token in %q", name, body)
			}
		}
	}
	// The token in the address does not count.
	if status, _, _ := a.send("POST", "/mcp?access_token="+token, pay, cases["no token"]); status != 401 {
		t.Error("token in the address:", status)
	}
	// Requests a library would not write.
	raw := func(head string) string {
		t.Helper()
		c, e := net.DialTimeout("tcp4", "127.0.0.1:"+port, time.Second)
		if e != nil {
			t.Fatal(e)
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(5 * time.Second))
		fmt.Fprintf(c, "%sContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s", head, len(pay), pay)
		b, _ := io.ReadAll(c)
		line, _, _ := strings.Cut(string(b), "\r\n")
		return line
	}
	right := "Authorization: Bearer " + token + "\r\n"
	for name, head := range map[string]string{
		"no Host at all":            "POST /mcp HTTP/1.0\r\n" + right,
		"two Host headers":          "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\nHost: evil.example\r\n" + right,
		"address with another host": "POST http://evil.example/mcp HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\n" + right,
		"a wrong token first":       "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\nAuthorization: Bearer x\r\n" + right,
	} {
		if line := raw(head); !strings.Contains(line, " 400 ") && !strings.Contains(line, " 401 ") && !strings.Contains(line, " 403 ") {
			t.Errorf("%s: %q", name, line)
		}
	}
	if relay.hits() != 0 || len(a.tasks()) != 0 {
		t.Fatal("a refused request ran:", relay.hits(), len(a.tasks()))
	}
	// Only 127.0.0.1 is listened on.
	if addr := a.mcp.run.listener.Addr().(*net.TCPAddr); !addr.IP.Equal(net.IPv4(127, 0, 0, 1)) {
		t.Fatal("listening on", addr)
	}
	others, _ := net.InterfaceAddrs()
	for _, x := range others {
		if ip, ok := x.(*net.IPNet); ok && ip.IP.To4() != nil && !ip.IP.IsLoopback() && !ip.IP.IsLinkLocalUnicast() {
			if c, e := net.DialTimeout("tcp4", net.JoinHostPort(ip.IP.String(), port), 300*time.Millisecond); e == nil {
				c.Close()
				t.Error("the port answers on", ip.IP)
			}
		}
	}
	// With the right token, both names of this computer work.
	for _, h := range []string{"127.0.0.1:" + port, "localhost:" + port} {
		if status, body, e := a.send("POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, host(h)); e != nil || status != 200 {
			t.Fatal(h, status, body, e)
		}
	}
	// A regenerated token takes over at once.
	a.must(a.s().RegenerateMCPToken())
	a.mcp.Sync()
	if status, _, e := a.send("POST", "/mcp", pay, nil); e != nil || status != 401 || relay.hits() != 0 {
		t.Fatal("the old token still works:", status, e)
	}
	fresh, e := a.s().MCPToken()
	a.must(e)
	a.header = "Bearer " + fresh
	a.ok("workbench_status", nil, nil)
}

// ---- 2. the switch -------------------------------------------------------------------

// Off: nothing listens. Off and on again, and after a restart of the program, the
// client configured before still works.
func TestMCPAcceptance02SwitchOffClosesThePort(t *testing.T) {
	// A new data folder is off and listens nowhere.
	fresh := &accApp{t: t, dir: t.TempDir(), port: freeMCPPort(t)}
	fresh.launch()
	t.Cleanup(fresh.quit)
	fresh.must(fresh.s().SetMCPPort(fresh.port))
	fresh.mcp.Sync()
	if v, e := fresh.mcp.Settings(); e != nil || v.Enabled || v.State != "off" || v.HasToken || listening(fresh.port) {
		t.Fatalf("a new folder: %+v %v", v, e)
	}
	fresh.quit()

	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	works := func(when, id string) {
		t.Helper()
		if v, e := a.mcp.Settings(); e != nil || v.State != "running" || v.Port != a.port {
			t.Fatalf("%s: %+v %v", when, v, e)
		}
		made := a.generate(accAsk(id))
		if v := a.finished(made.BatchID); v.Counts.Succeeded != 1 {
			t.Fatalf("%s: %+v", when, v)
		}
	}
	works("first", "a")
	a.must(a.s().SetMCPEnabled(false))
	a.mcp.Sync()
	if _, _, e := a.send("POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, nil); e == nil || listening(a.port) {
		t.Fatal("switched off and still listening")
	}
	// The port is really free.
	l, e := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(a.port))
	a.must(e)
	a.must(l.Close())
	// Restarted while off: stays off.
	a.restart()
	if v, _ := a.mcp.Settings(); v.State != "off" || listening(a.port) {
		t.Fatalf("off after a restart: %+v", v)
	}
	a.must(a.s().SetMCPEnabled(true))
	a.mcp.Sync()
	works("on again", "b")
	a.quit()
	if listening(a.port) {
		t.Fatal("listening after the program quit")
	}
	a.launch()
	works("after a restart", "c")
	a.restart()
	works("after another restart", "d")
	if relay.hits() != 4 {
		t.Fatal(relay.hits())
	}
}

// ---- 3. one requestID ------------------------------------------------------------------

// The same requestID, one after the other or at once, reaches the upstream once,
// also after a restart.
func TestMCPAcceptance03OneRequestIDPaysOnce(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	together := func(n int, name string, args any) []accResult {
		t.Helper()
		out := make([]accResult, n)
		var wait sync.WaitGroup
		start := make(chan struct{})
		for i := range n {
			wait.Add(1)
			go func() {
				defer wait.Done()
				<-start
				v, e := a.call(name, args)
				if e != nil {
					t.Error(e)
				}
				out[i] = v
			}()
		}
		close(start)
		wait.Wait()
		return out
	}
	one := accAsk("same-request")
	relay.block()
	batches, firsts := map[string]int{}, 0
	for _, r := range together(24, "generate_images", one) {
		if r.failed {
			t.Fatal(accJSON(r.data))
		}
		batches[r.data["batchID"].(string)]++
		if r.data["reused"] == false {
			firsts++
		}
	}
	if len(batches) != 1 || firsts != 1 {
		t.Fatalf("batches %v, not reused %d", batches, firsts)
	}
	relay.release()
	made := a.generate(one)
	a.finished(made.BatchID)
	if again := a.generate(one); !made.Reused || !again.Reused || again.BatchID != made.BatchID || relay.hits() != 1 || len(a.tasks()) != 1 || a.used() != 1 {
		t.Fatal(made, again, relay.hits(), len(a.tasks()), a.used())
	}
	a.restart()
	after := a.generate(one)
	a.finished(after.BatchID)
	if !after.Reused || after.BatchID != made.BatchID || after.Images[0].TaskID != made.Images[0].TaskID || relay.hits() != 1 || len(a.tasks()) != 1 {
		t.Fatal("after a restart:", after, relay.hits())
	}
	// Still the first answer when the limit is reached meanwhile.
	a.must(a.s().SetMCPLimits(1, 1))
	a.refused("generate_images", accAsk("another"), "daily_limit")
	if v := a.generate(one); !v.Reused {
		t.Fatal(v)
	}
	a.must(a.s().SetMCPLimits(4, 20))
	// Other arguments, or the other tool, conflict and send nothing.
	for _, changed := range []map[string]any{
		accAsk("same-request", "size", "1024x1024"),
		accAsk("same-request", "prompts", []string{"别的"}),
		accAsk("same-request", "countPerPrompt", 2),
	} {
		a.refused("generate_images", changed, "request_id_conflict")
	}
	a.refused("retry_image", map[string]any{"taskID": made.Images[0].TaskID, "requestID": "same-request"}, "request_id_conflict")
	if relay.hits() != 1 {
		t.Fatal(relay.hits())
	}

	// retry_image pays once for its requestID too.
	relay.always("bad")
	broken := a.generate(accAsk("broken"))
	if v := a.finished(broken.BatchID); v.Images[0].Status != "failed" {
		t.Fatalf("%+v", v)
	}
	relay.always("ok")
	retry := map[string]any{"taskID": broken.Images[0].TaskID, "requestID": "retry-once"}
	before := relay.hits()
	relay.block()
	tasks := map[string]bool{}
	for _, r := range together(16, "retry_image", retry) {
		if r.failed || r.data["charged"] != true {
			t.Fatal(accJSON(r.data))
		}
		tasks[r.data["taskID"].(string)+" "+r.data["batchID"].(string)] = true
	}
	relay.release()
	var retried accRetried
	a.ok("retry_image", retry, &retried)
	a.finished(retried.BatchID)
	if len(tasks) != 1 || relay.hits() != before+1 {
		t.Fatal("retried", len(tasks), "times; upstream", relay.hits()-before)
	}
	a.restart()
	var later accRetried
	a.ok("retry_image", retry, &later)
	a.finished(later.BatchID)
	if later != retried || relay.hits() != before+1 {
		t.Fatal("retry after a restart:", later, retried, relay.hits()-before)
	}

	// The program quits while the request is at the upstream: asking again after
	// the restart submits nothing. (The program's own resend of an image whose
	// result was lost is the automatic retry, not this request.)
	relay.block()
	cut := accAsk("in-flight")
	flight := a.generate(cut)
	sent := relay.hits()
	waitFor(t, "the request", func() bool { return relay.hits() == sent+1 })
	a.quit()
	relay.release()
	a.launch()
	a.finished(flight.BatchID)
	sent, count := relay.hits(), len(a.tasks())
	v := a.generate(cut)
	a.finished(v.BatchID)
	if !v.Reused || v.BatchID != flight.BatchID || relay.hits() != sent || len(a.tasks()) != count {
		t.Fatal("asked again after quitting mid-request:", v, relay.hits()-sent, len(a.tasks())-count)
	}
	ids := map[string]int{}
	for i := range relay.hits() {
		ids[relay.request(i).prompt]++
	}
	if ids["一只狐狸 in-flight"] > 2 {
		t.Fatal("sent", ids["一只狐狸 in-flight"], "times")
	}
}

// ---- 4. limits --------------------------------------------------------------------------

// Calls at the same time never pass the limit per request or per day, and the
// day's count is still there after a restart.
func TestMCPAcceptance04LimitsHoldUnderConcurrency(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	a.must(a.s().SetMCPLimits(3, 7))
	relay.block()

	// More than allowed in one request, however it is spelled.
	for i, args := range []map[string]any{
		accAsk("big-1", "countPerPrompt", 4),
		accAsk("big-2", "prompts", []string{"a", "b"}, "countPerPrompt", 2),
		accAsk("big-3", "prompts", []string{"a", "b", "c", "d"}),
		accAsk("big-4", "countPerPrompt", int64(1)<<62),
		accAsk("big-5", "prompts", []string{"a", "b", "c", "d"}, "countPerPrompt", int64(1)<<62),
	} {
		if v := a.refused("generate_images", args, "request_limit", "invalid_argument"); relay.hits() != 0 || len(a.tasks()) != 0 {
			t.Fatal(i, v, relay.hits())
		}
	}
	var wait sync.WaitGroup
	var accepted, refused atomic.Int32
	submit := func(n int, prefix string, more ...any) {
		start := make(chan struct{})
		for i := range n {
			wait.Add(1)
			go func() {
				defer wait.Done()
				<-start
				v, e := a.call("generate_images", accAsk(prefix+strconv.Itoa(i), more...))
				switch {
				case e != nil:
					t.Error(e)
				case !v.failed:
					accepted.Add(int32(len(v.data["images"].([]any))))
				case v.data["code"] == "daily_limit":
					refused.Add(1)
				default:
					t.Error(accJSON(v.data))
				}
			}()
		}
		close(start)
		wait.Wait()
	}
	submit(20, "two-", "countPerPrompt", 2)
	if accepted.Load() != 6 || refused.Load() != 17 {
		t.Fatal("accepted images", accepted.Load(), "refused calls", refused.Load())
	}
	submit(12, "one-")
	if accepted.Load() != 7 || len(a.tasks()) != 7 || a.used() != 7 {
		t.Fatal("accepted", accepted.Load(), "tasks", len(a.tasks()), "used", a.used())
	}
	relay.release()
	waitFor(t, "all images", func() bool { return countStatus(a.s(), "succeeded") == 7 })
	if relay.hits() != 7 {
		t.Fatal("upstream received", relay.hits())
	}

	// Not reset by a restart.
	a.restart()
	var status accStatus
	a.ok("workbench_status", nil, &status)
	if status.Limits.UsedToday != 7 || status.Limits.DailyLimit != 7 || status.Limits.MaxImagesPerRequest != 3 {
		t.Fatalf("after a restart: %+v", status.Limits)
	}
	a.refused("generate_images", accAsk("after-restart"), "daily_limit")
	submit(8, "restarted-")
	if relay.hits() != 7 || len(a.tasks()) != 7 {
		t.Fatal(relay.hits(), len(a.tasks()))
	}

	// retry_image generates again, so it is held by the same limit: four failed
	// images, room for two more, sixteen calls at once.
	a.must(a.s().SetMCPLimits(4, 11))
	relay.always("bad")
	broken := a.generate(accAsk("broken", "countPerPrompt", 4))
	batch := a.finished(broken.BatchID)
	if batch.Counts.Failed != 4 || a.used() != 11 {
		t.Fatalf("%+v used %d", batch.Counts, a.used())
	}
	a.must(a.s().SetMCPLimits(4, 13))
	a.restart()
	relay.always("ok")
	relay.block()
	before := relay.hits()
	var paid atomic.Int32
	codes := sync.Map{}
	start := make(chan struct{})
	for i := range 16 {
		wait.Add(1)
		go func() {
			defer wait.Done()
			<-start
			var v accResult
			var e error
			if i%4 == 3 { // generate_images competes for the same room
				v, e = a.call("generate_images", accAsk("mixed-"+strconv.Itoa(i)))
			} else {
				v, e = a.call("retry_image", map[string]any{"taskID": batch.Images[i%3].TaskID, "requestID": "r" + strconv.Itoa(i)})
			}
			switch {
			case e != nil:
				t.Error(e)
			case !v.failed:
				paid.Add(1)
			default:
				codes.Store(v.data["code"], true)
			}
		}()
	}
	close(start)
	wait.Wait()
	codes.Range(func(k, _ any) bool {
		if k != "daily_limit" && k != "not_retryable" {
			t.Error("refused with", k)
		}
		return true
	})
	if paid.Load() != 2 || a.used() != 13 {
		t.Fatal("charged", paid.Load(), "used", a.used())
	}
	relay.release()
	waitFor(t, "the retries", func() bool { return countStatus(a.s(), "succeeded") == 9 })
	if relay.hits() != before+2 {
		t.Fatal("upstream received", relay.hits()-before)
	}

	// An automatic resend goes on past the limit and counts towards it.
	a.must(a.s().SetMCPLimits(4, 14))
	relay.set(func() {
		relay.answer = func(n int, _ accSent) string {
			if n == before+3 {
				return "cut"
			}
			return "ok"
		}
	})
	last := a.generate(accAsk("resent"))
	if v := a.finished(last.BatchID); v.Images[0].Status != "succeeded" || v.Images[0].Attempts != 2 || a.used() != 15 {
		t.Fatalf("%+v used %d", v.Images[0], a.used())
	}
	a.refused("generate_images", accAsk("after-resend"), "daily_limit")
}

// ---- 5. outside the allowed folders ----------------------------------------------------

// Paths outside the allowed folders, .. and junctions that lead outside are
// refused for import and for export, and nothing is stored or written.
func TestMCPAcceptance05NothingOutsideTheAllowedFolders(t *testing.T) {
	a := accStart(t)
	base, e := realPath(t.TempDir())
	a.must(e)
	allowed := a.allow(filepath.Join(base, "allowed"))
	outside := filepath.Join(base, "outside")
	picture := accNoisePNG(t, 40, 30)
	inside := writeFile(t, filepath.Join(allowed, "in.png"), picture)
	secret := writeFile(t, filepath.Join(outside, "私有 folder", "secret picture.png"), accNoisePNG(t, 41, 30))
	sibling := writeFile(t, filepath.Join(base, "allowedX", "x.png"), accNoisePNG(t, 42, 30))
	junction(t, filepath.Join(allowed, "link"), outside)
	a.must(os.MkdirAll(filepath.Join(allowed, "sub", "deep"), 0o700))
	junction(t, filepath.Join(allowed, "sub", "deep", "up"), base)

	// One accepted import, so that there is something to export.
	var imported accImported
	a.ok("import_references", map[string]any{"paths": []string{inside}}, &imported)
	asset := imported.Images[0].AssetID
	beforeFiles, beforeAssets := tree(t, base), len(a.assets())

	sep := string(filepath.Separator)
	through := func(parts ...string) string { return allowed + sep + strings.Join(parts, sep) } // no Clean
	rel := []string{"私有 folder", "secret picture.png"}
	unc := `\\localhost\` + strings.Replace(secret, ":", "$", 1)
	paths := map[string]string{
		"outside":              secret,
		"dot dot":              through("..", "outside", rel[0], rel[1]),
		"dot dot twice":        through("sub", "..", "..", "outside", rel[0], rel[1]),
		"forward slashes":      filepath.ToSlash(through("..", "outside", rel[0], rel[1])),
		"sibling prefix":       sibling,
		"junction":             through("link", rel[0], rel[1]),
		"junction deep":        through("sub", "deep", "up", "outside", rel[0], rel[1]),
		"junction, other case": strings.ToUpper(through("LINK", rel[0])) + sep + rel[1],
		"short names":          shortPath(t, secret),
		"UNC":                  unc,
		"long prefix":          `\\?\` + secret,
		"device prefix":        `\\.\` + secret,
		"relative":             `allowed\in.png`,
		"rooted, no drive":     strings.TrimPrefix(inside, filepath.VolumeName(inside)),
		"drive relative":       filepath.VolumeName(inside) + "in.png",
		"stream":               inside + ":hidden",
		"stream of a folder":   allowed + ":x" + sep + "in.png",
		"device name":          through("CON"),
		"missing, outside":     filepath.Join(outside, "none.png"),
	}
	for name, path := range paths {
		v := a.refused("import_references", map[string]any{"paths": []string{path}}, "path_not_allowed", "invalid_argument")
		if v.Code != "path_not_allowed" {
			t.Log(name, "refused as", v.Code)
		}
		// With a good one before it: nothing at all is imported.
		a.refused("import_references", map[string]any{"paths": []string{writeFileOnce(t, filepath.Join(allowed, "good.png"), accNoisePNG(t, 43, 30)), path}}, "path_not_allowed", "invalid_argument")
		if n := len(a.assets()); n != beforeAssets {
			t.Fatal(name, "stored something:", n)
		}
	}
	a.must(os.Remove(filepath.Join(allowed, "good.png")))

	folders := map[string]string{
		"outside":          outside,
		"the parent":       base,
		"dot dot":          through("..", "outside"),
		"dot dot new":      through("..", "made-by-dot-dot"),
		"sibling prefix":   filepath.Join(base, "allowedX"),
		"junction":         through("link"),
		"junction new":     through("link", "new", "deeper"),
		"junction deep":    through("sub", "deep", "up", "outside"),
		"junction up":      through("sub", "deep", "up", "made-up"),
		"UNC":              `\\localhost\` + strings.Replace(allowed, ":", "$", 1),
		"long prefix":      `\\?\` + allowed,
		"relative":         "allowed",
		"rooted, no drive": strings.TrimPrefix(allowed, filepath.VolumeName(allowed)),
		"stream":           allowed + ":x",
		"device name":      through("NUL"),
	}
	one := []map[string]string{{"assetID": asset}}
	for name, folder := range folders {
		a.refused("export_images", map[string]any{"folder": folder, "items": one}, "path_not_allowed", "invalid_argument")
		a.refused("export_images", map[string]any{"folder": folder, "items": one, "overwrite": true}, "path_not_allowed", "invalid_argument")
		if now := tree(t, base); !slices.Equal(now, beforeFiles) {
			t.Fatal(name, "changed the disk:", now)
		}
	}
	// A file name is not a way out.
	for _, name := range []string{`..\escape.png`, "../escape.png", "..", ".", outside + `\escape.png`, `C:\escape.png`, `C:escape.png`, `sub\x.png`, `link\x.png`,
		"CON.png", "com¹", "a.png.", "a.png ", "a\nb", "x:stream", `a"b`, strings.Repeat("长", 300)} {
		a.refused("export_images", map[string]any{"folder": allowed, "items": []map[string]string{{"assetID": asset, "fileName": name}}}, "invalid_argument")
	}
	// A junction where the file would go is not written through.
	junction(t, filepath.Join(allowed, "aimed.png"), outside)
	a.refused("export_images", map[string]any{"folder": allowed, "items": []map[string]string{{"assetID": asset, "fileName": "aimed.png"}}, "overwrite": true}, "path_not_allowed", "invalid_argument")
	a.must(os.Remove(filepath.Join(allowed, "aimed.png")))
	if now := tree(t, base); !slices.Equal(now, beforeFiles) {
		t.Fatal("changed the disk:", now)
	}

	// The data folder is never readable or writable, also inside an allowed one.
	around := a.allow(filepath.Dir(a.dir))
	refs, e := filepath.Glob(filepath.Join(around, filepath.Base(a.dir), "references", "*.png"))
	a.must(e)
	a.refused("import_references", map[string]any{"paths": []string{refs[0]}}, "path_not_allowed")
	for _, folder := range []string{a.dir, filepath.Join(a.dir, "images"), filepath.Join(a.dir, "new"), filepath.Join(around, "x", "..", filepath.Base(a.dir))} {
		a.refused("export_images", map[string]any{"folder": folder, "items": one}, "path_not_allowed")
	}
	if _, e = os.Stat(filepath.Join(a.dir, "new")); e == nil {
		t.Fatal("made a folder in the data folder")
	}
	junction(t, filepath.Join(allowed, "data"), a.dir)
	a.refused("export_images", map[string]any{"folder": filepath.Join(allowed, "data", "images"), "items": one}, "path_not_allowed")
	a.must(os.Remove(filepath.Join(allowed, "data")))

	// An allowed folder later replaced by a junction gives no more than before.
	swapped := a.allow(filepath.Join(base, "swapped"))
	a.must(os.Remove(swapped))
	junction(t, swapped, outside)
	a.refused("import_references", map[string]any{"paths": []string{filepath.Join(swapped, rel[0], rel[1])}}, "path_not_allowed")
	a.refused("export_images", map[string]any{"folder": swapped, "items": one}, "path_not_allowed")
	a.must(os.Remove(swapped))
	if now := tree(t, base); !slices.Equal(now, beforeFiles) {
		t.Fatal("changed the disk:", now)
	}

	// The allowed folder itself works, until it is removed from the list.
	var files accExported
	a.ok("export_images", map[string]any{"folder": filepath.Join(allowed, "新的", "文件夹"), "items": one}, &files)
	if !bytes.Equal(accFile(t, files.Files[0].Path), picture) {
		t.Fatal("not the original")
	}
	a.must(a.s().RemoveMCPFolder(allowed))
	a.must(a.s().RemoveMCPFolder(around))
	a.refused("import_references", map[string]any{"paths": []string{inside}}, "path_not_allowed")
	a.refused("export_images", map[string]any{"folder": allowed, "items": one}, "path_not_allowed")
}

func writeFileOnce(t *testing.T, path string, data []byte) string {
	t.Helper()
	if _, e := os.Stat(path); e == nil {
		return path
	}
	return writeFile(t, path, data)
}

// ---- 6. automatic retries -----------------------------------------------------------

// The first attempt fails and the automatic one succeeds: get_batch shows one
// successful image with attempts 2, and never a finished failure on the way.
func TestMCPAcceptance06AutomaticRetryIsOneResult(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	a.must(a.s().SetImageConcurrency(1))
	// watch polls as fast as it can until the batch is done and checks each answer.
	watch := func(batch string, images int) accBatch {
		t.Helper()
		attempts := make([]int, images)
		deadline := time.Now().Add(30 * time.Second)
		for {
			v := a.batch(batch, 0)
			if len(v.Images) != images {
				t.Fatalf("%d entries for %d images: %+v", len(v.Images), images, v)
			}
			for i, x := range v.Images {
				if x.Attempts < attempts[i] || v.Done && x.Status != "succeeded" && x.Status != "unknown" && x.Status != "failed" {
					t.Fatalf("entry %d went back or stopped early: %+v", i, x)
				}
				attempts[i] = x.Attempts
			}
			if v.Done {
				return v
			}
			if time.Now().After(deadline) {
				t.Fatalf("not done: %+v", v)
			}
		}
	}
	failFirst := func(kind string, times int) {
		start := relay.hits()
		relay.set(func() {
			relay.answer = func(n int, _ accSent) string {
				if n <= start+times {
					return kind
				}
				return "ok"
			}
		})
	}
	for _, kind := range []string{"cut", "drop", "gateway"} {
		failFirst(kind, 1)
		before, used := relay.hits(), a.used()
		made := a.generate(accAsk("first-" + kind))
		v := watch(made.BatchID, 1)
		x := v.Images[0]
		if x.Status != "succeeded" || x.Attempts != 2 || x.Error != nil || v.Counts != (accCounts{Succeeded: 1}) || x.TaskID == made.Images[0].TaskID || len(x.AssetIDs) != 1 {
			t.Fatalf("%s: %+v %+v", kind, v.Counts, x)
		}
		if relay.hits() != before+2 || a.used() != used+2 {
			t.Fatal(kind, "upstream", relay.hits()-before, "used", a.used()-used)
		}
	}
	// One call that waits gets the same.
	failFirst("cut", 1)
	made := a.generate(accAsk("waited"))
	var v accBatch
	a.ok("get_batch", map[string]any{"batchID": made.BatchID, "waitSeconds": 30}, &v)
	if !v.Done || len(v.Images) != 1 || v.Images[0].Status != "succeeded" || v.Images[0].Attempts != 2 {
		t.Fatalf("%+v", v)
	}
	// One of three needs two attempts: still three entries in the order asked.
	var lost atomic.Bool
	relay.set(func() {
		relay.answer = func(_ int, r accSent) string {
			if r.prompt == "乙" && lost.CompareAndSwap(false, true) {
				return "cut"
			}
			return "ok"
		}
	})
	made = a.generate(accAsk("three", "prompts", []string{"甲", "乙", "丙"}))
	v = watch(made.BatchID, 3)
	got := []string{}
	for _, x := range v.Images {
		got = append(got, fmt.Sprint(x.PromptIndex, x.SentPrompt, x.Status, x.Attempts))
	}
	if s := strings.Join(got, ","); s != "0甲succeeded1,1乙succeeded2,2丙succeeded1" || v.Counts != (accCounts{Succeeded: 3}) {
		t.Fatal(s, v.Counts)
	}
	// Both attempts lost: one entry, unknown, and it says a retry may be charged.
	relay.always("cut")
	made = a.generate(accAsk("twice"))
	v = watch(made.BatchID, 1)
	x := v.Images[0]
	if x.Status != "unknown" || x.Attempts != 2 || x.Error == nil || x.Error.Code != "upstream_error" || !strings.Contains(x.Error.Message, "再次收费") || v.Counts.Failed != 1 {
		t.Fatalf("%+v %+v", x, x.Error)
	}

	// Refused by the content check twice: the third attempt carries the prompt the
	// language model wrote, and get_batch says which.
	if _, e := a.s().SaveConnection(ConnectionInput{Kind: "llm", Name: "语言模型", BaseURL: relay.server.URL + "/v1", Model: "m", Key: "sk-acc-llm-key"}); e != nil {
		t.Fatal(e)
	}
	relay.set(func() {
		relay.llm = func() (int, string) { return 200, "改写后的提示词：一位穿长外套的角色" }
	})
	for times, want := range map[int]int{1: 2, 2: 3} {
		failFirst("policy", times)
		original := "原来的提示词 " + strconv.Itoa(times)
		made = a.generate(accAsk("policy-"+strconv.Itoa(times), "prompts", []string{original}))
		v = watch(made.BatchID, 1)
		x = v.Images[0]
		sent := relay.request(relay.hits() - 1).prompt
		if x.Status != "succeeded" || x.Attempts != want || x.SentPrompt != sent || (times == 2) != (sent == "改写后的提示词：一位穿长外套的角色") || times == 1 && sent != original {
			t.Fatalf("refused %d times: %+v, sent %q", times, x, sent)
		}
		var recent accRecent
		a.ok("list_recent_batches", map[string]any{"limit": 1}, &recent)
		if recent.Batches[0].Prompt != original || recent.Batches[0].Counts != (accCounts{Succeeded: 1}) {
			t.Fatalf("%+v", recent.Batches[0])
		}
	}
}

// ---- 7. waiting blocks nothing --------------------------------------------------------

// While get_batch waits, workbench_status and everything else answer at once, the
// interface's own calls too.
func TestMCPAcceptance07StatusAnswersWhileGetBatchWaits(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	relay.block()
	made := a.generate(accAsk("slow", "countPerPrompt", 4))
	// A full wait that ends at its time.
	start := time.Now()
	if v := a.batch(made.BatchID, 2); v.Done || v.Counts.Active != 4 || time.Since(start) < 2*time.Second || time.Since(start) > 4*time.Second {
		t.Fatalf("%+v after %v", v, time.Since(start))
	}
	got := make(chan accResult, 8)
	for range 8 {
		go func() {
			v, e := a.call("get_batch", map[string]any{"batchID": made.BatchID, "waitSeconds": 40})
			if e != nil {
				t.Error(e)
			}
			got <- v
		}()
	}
	time.Sleep(time.Second)
	if len(got) != 0 {
		t.Fatal("get_batch did not wait")
	}
	quick := func(what string, run func()) {
		t.Helper()
		start := time.Now()
		run()
		if took := time.Since(start); took > time.Second {
			t.Error(what, "took", took)
		} else {
			t.Log(what, took)
		}
	}
	for range 3 {
		quick("workbench_status", func() {
			var v accStatus
			a.ok("workbench_status", nil, &v)
			if v.ActiveImages != 4 {
				t.Error(v.ActiveImages)
			}
		})
		time.Sleep(300 * time.Millisecond)
	}
	quick("list_image_services", func() { a.ok("list_image_services", nil, nil) })
	quick("dry run", func() { a.ok("generate_images", accAsk("dry", "dryRun", true), nil) })
	quick("another submission", func() { a.generate(accAsk("meanwhile")) })
	quick("the pages of the interface", func() {
		a.tasks()
		a.assets()
		if _, e := a.s().Dashboard(); e != nil {
			t.Error(e)
		}
		if _, e := a.mcp.Settings(); e != nil {
			t.Error(e)
		}
	})
	if len(got) != 0 {
		t.Fatal("get_batch ended early")
	}
	relay.release()
	for range 8 {
		select {
		case v := <-got:
			if v.data["done"] != true {
				t.Fatal(accJSON(v.data))
			}
		case <-time.After(20 * time.Second):
			t.Fatal("still waiting after the images ended")
		}
	}
	// Switching off ends a wait at once instead of after 50 seconds.
	relay.block()
	held := a.generate(accAsk("held"))
	left := make(chan error, 1)
	go func() {
		_, e := a.call("get_batch", map[string]any{"batchID": held.BatchID, "waitSeconds": 50})
		left <- e
	}()
	time.Sleep(500 * time.Millisecond)
	quick("switching off", func() {
		a.must(a.s().SetMCPEnabled(false))
		a.mcp.Sync()
	})
	select {
	case <-left:
	case <-time.After(3 * time.Second):
		t.Fatal("the waiting call was not ended")
	}
}

// ---- 8. preview and export ----------------------------------------------------------------

// view_image keeps the long edge asked for (never enlarging, at most about 1 MB,
// turned as the EXIF says); export_images writes the original byte for byte.
func TestMCPAcceptance08PreviewSizeAndExactExport(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	folder := a.allow(filepath.Join(t.TempDir(), "allowed"))

	transparent := pngOf(t, 1500, 700, color.NRGBA{10, 20, 30, 120})
	sources := []struct {
		file          string
		data          []byte
		width, height int // as seen
		mime          string
	}{
		{"noise.png", accNoisePNG(t, 2400, 1600), 2400, 1600, "image/jpeg"},
		{"turned.jpg", orientedJPEG(t, 1800, 900, 6, false), 900, 1800, "image/jpeg"},
		{"small.png", accNoisePNG(t, 100, 60), 100, 60, "image/jpeg"},
		{"clear.png", transparent, 1500, 700, "image/png"},
		// Noise at exactly the largest edge: over 1 MB unless reduced.
		{"dense.png", accNoisePNG(t, 1568, 1568), 1568, 1568, "image/jpeg"},
	}
	paths := []string{}
	for _, x := range sources {
		paths = append(paths, writeFile(t, filepath.Join(folder, x.file), x.data))
	}
	var imported accImported
	a.ok("import_references", map[string]any{"paths": paths[:4]}, &imported)
	var more accImported
	a.ok("import_references", map[string]any{"paths": paths[4:]}, &more)
	imported.Images = append(imported.Images, more.Images...)

	// dense is the asset whose preview may come out smaller to stay under 1 MB.
	dense := ""
	check := func(id string, maxEdge, width, height int, mime string) {
		t.Helper()
		args := map[string]any{"assetID": id}
		edge := 1024
		if maxEdge != 0 {
			args["maxEdge"], edge = maxEdge, maxEdge
		}
		v := a.ok("view_image", args, nil)
		block := v.content[0]
		data, e := base64.StdEncoding.DecodeString(block["data"].(string))
		a.must(e)
		config, format, e := image.DecodeConfig(bytes.NewReader(data))
		a.must(e)
		want, got := min(edge, max(width, height)), max(config.Width, config.Height)
		if got > want || got != want && id != dense {
			t.Errorf("maxEdge %d of %dx%d: %dx%d", edge, width, height, config.Width, config.Height)
		}
		if got != want {
			t.Log("reduced below the asked edge to stay under 1 MB:", edge, "->", got, len(data), "bytes")
		}
		if (config.Width > config.Height) != (width > height) {
			t.Errorf("not turned: %dx%d for %dx%d", config.Width, config.Height, width, height)
		}
		if block["mimeType"] != mime || "image/"+format != mime || len(data) > 1<<20 {
			t.Errorf("%s %s %d bytes", block["mimeType"], format, len(data))
		}
		if v.data["assetID"] != id || v.data["width"] != float64(width) || v.data["height"] != float64(height) {
			t.Errorf("text block %s, original %dx%d", accJSON(v.data), width, height)
		}
	}
	dense = imported.Images[len(sources)-1].AssetID
	for i, x := range sources {
		id := imported.Images[i].AssetID
		for _, edge := range []int{0, 256, 1024, 1568} {
			check(id, edge, x.width, x.height, x.mime)
		}
	}
	for _, edge := range []any{255, 1569, 0, -1, 512.5, "512"} {
		a.refused("view_image", map[string]any{"assetID": imported.Images[0].AssetID, "maxEdge": edge}, "invalid_argument")
	}

	// Generated images, returned in the reply or by a link, as PNG and JPEG.
	ids, originals := []string{}, [][]byte{}
	for _, x := range imported.Images {
		ids = append(ids, x.AssetID)
	}
	for _, x := range sources {
		originals = append(originals, x.data)
	}
	for i, x := range []struct {
		kind string
		data []byte
	}{{"ok", accNoisePNG(t, 1536, 1024)}, {"ok", accJPEG(t, 640, 960)}, {"link", accNoisePNG(t, 333, 222)}} {
		relay.set(func() { relay.picture = x.data })
		relay.always(x.kind)
		made := a.generate(accAsk("image-" + strconv.Itoa(i)))
		v := a.finished(made.BatchID)
		if v.Counts.Succeeded != 1 {
			t.Fatalf("%+v", v.Images[0])
		}
		ids = append(ids, v.Images[0].AssetIDs[0])
		originals = append(originals, x.data)
	}
	check(ids[len(ids)-3], 0, 1536, 1024, "image/jpeg")

	items := []map[string]string{}
	for _, id := range ids {
		items = append(items, map[string]string{"assetID": id})
	}
	items[0]["fileName"] = "角色·主视图"
	out := filepath.Join(folder, "导出")
	var files accExported
	a.ok("export_images", map[string]any{"folder": out, "items": items}, &files)
	stored := map[string]string{}
	for _, x := range a.assets() {
		stored[x.ID] = x.Path
	}
	for i, f := range files.Files {
		data := accFile(t, f.Path)
		if !bytes.Equal(data, originals[i]) || !bytes.Equal(data, accFile(t, filepath.Join(a.dir, filepath.FromSlash(stored[ids[i]])))) || f.Bytes != len(originals[i]) || filepath.Dir(f.Path) != out {
			t.Errorf("file %d %s: %d bytes, original %d", i, f.Path, len(data), len(originals[i]))
		}
		_, format, e := image.DecodeConfig(bytes.NewReader(data))
		a.must(e)
		if ext := strings.TrimPrefix(filepath.Ext(f.Path), "."); ext != format && !(ext == "jpg" && format == "jpeg") {
			t.Errorf("%s holds %s", f.Path, format)
		}
	}
	// Existing files: the whole call is refused and they are listed.
	v := a.refused("export_images", map[string]any{"folder": out, "items": items}, "file_exists")
	if list, _ := v.Details["files"].([]any); len(list) != len(items) {
		t.Fatal(accJSON(v.Details))
	}
	a.ok("export_images", map[string]any{"folder": out, "items": items, "overwrite": true}, nil)
	if !bytes.Equal(accFile(t, files.Files[0].Path), originals[0]) {
		t.Fatal("overwrite changed the file")
	}
}

// ---- 9. nothing secret ------------------------------------------------------------------

// accNet gives the fake upstreams host names of their own, so that any trace of an
// address is unmistakable: names under acceptance-fake.invalid are dialled to
// the test servers, without a proxy. Nothing leaves this computer.
func accNet(t *testing.T, hosts map[string]string) {
	t.Helper()
	old := http.DefaultTransport
	transport := old.(*http.Transport).Clone()
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		host, _, e := net.SplitHostPort(address)
		if e == nil && strings.HasSuffix(host, ".acceptance-fake.invalid") {
			to, ok := hosts[host]
			if !ok {
				return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
			}
			address = to
		}
		return dialer.DialContext(ctx, network, address)
	}
	http.DefaultTransport = transport
	t.Cleanup(func() { http.DefaultTransport = old })
	t.Setenv("HTTP_PROXY", "")
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("NO_PROXY", ".acceptance-fake.invalid")
}

// A run with successes, refusals, balance and key errors, timeouts, cut
// connections, failed downloads from another host, automatic resends and a failed
// prompt rewrite: no answer and no log line holds a key, the token, a credential
// reference, a service's address or a result URL.
func TestMCPAcceptance09NothingSecretInAnswersErrorsOrLogs(t *testing.T) {
	relay := newAccRelay(t)
	llm := newAccRelay(t)
	cdn := newAccRelay(t)
	dead := "127.0.0.1:" + strconv.Itoa(freeMCPPort(t))
	address := func(r *accRelay) string { return strings.TrimPrefix(r.server.URL, "http://") }
	accNet(t, map[string]string{
		"relay.acceptance-fake.invalid":  address(relay),
		"backup.acceptance-fake.invalid": address(relay),
		"llm.acceptance-fake.invalid":    address(llm),
		"cdn.acceptance-fake.invalid":    address(cdn),
		"down.acceptance-fake.invalid":   dead,
	})
	delays := autoDownloadDelays
	autoDownloadDelays = []time.Duration{50 * time.Millisecond}
	t.Cleanup(func() { autoDownloadDelays = delays })

	a := accStart(t)
	base := "http://relay.acceptance-fake.invalid:18443/secret-route/v1"
	result := "http://cdn.acceptance-fake.invalid/out/picture.png?sig=acc-signed-result"
	echo := "POST " + base + "/images/generations (relay.acceptance-fake.invalid:18443) from 203.0.113.9:443; result " + result + "; llm http://llm.acceptance-fake.invalid/v1"
	relay.set(func() { relay.echo, relay.resultURL = echo, result })
	llm.set(func() { llm.echo = echo })
	primary := a.service("主力", base, "sk-acc-image-key-7f3a")
	down := a.service("断开的", "http://down.acceptance-fake.invalid:18444/secret-route/v1", "sk-acc-down-key-91bd")
	if _, e := a.s().SaveConnection(ConnectionInput{Kind: "llm", Name: "语言模型", BaseURL: "http://llm.acceptance-fake.invalid:18445/secret-route/v1", Model: "m", Key: "sk-acc-llm-key-55c0"}); e != nil {
		t.Fatal(e)
	}
	a.must(a.s().SetImageConcurrency(1))
	a.must(a.s().SetMCPLimits(4, 200))
	folder := a.allow(filepath.Join(t.TempDir(), "allowed"))
	reference := writeFile(t, filepath.Join(folder, "ref.png"), accNoisePNG(t, 64, 48))
	var imported accImported
	a.ok("import_references", map[string]any{"paths": []string{reference}}, &imported)

	n := 0
	run := func(name string, more ...any) accBatch {
		t.Helper()
		n++
		args := accAsk("secret-"+name, more...)
		args["serviceID"] = primary.ID
		for i := 0; i+1 < len(more); i += 2 {
			args[more[i].(string)] = more[i+1]
		}
		made := a.generate(args)
		v := a.finished(made.BatchID)
		a.generate(args) // the repeated answer
		a.ok("list_recent_batches", map[string]any{"limit": 50}, nil)
		return v
	}
	expect := func(v accBatch, status, code string) accImage {
		t.Helper()
		x := v.Images[0]
		if x.Status != status || (code != "") != (x.Error != nil) || x.Error != nil && x.Error.Code != code {
			t.Fatalf("want %s %s, got %+v %+v", status, code, x, x.Error)
		}
		if x.Error != nil {
			t.Log(x.Status, x.Attempts, x.Error.Message)
		}
		return x
	}

	// Successes, with the address written into a prompt as well.
	relay.always("ok")
	expect(run("ok", "references", []string{imported.Images[0].AssetID}), "succeeded", "")
	// (A URL the client wrote itself and that is no service of this program comes
	// back as written: it is the sentPrompt.)
	expect(run("address-in-prompt", "prompts", []string{"照着 " + base + " 画"}), "succeeded", "")
	cdn.set(func() { cdn.pictureStatus = 200 })
	relay.always("link")
	expect(run("link"), "succeeded", "")

	// Refusals: content check with the rewrite failing three ways, a plain refusal.
	relay.always("policy")
	for _, mode := range []int{500, 0, 401} {
		llm.set(func() { llm.llm = func() (int, string) { return mode, "rewrite refused" } })
		expect(run("policy-"+strconv.Itoa(mode)), "failed", "content_refused")
	}
	llm.set(func() { llm.llm = func() (int, string) { return 200, "改写后，见 " + base } })
	expect(run("policy-reworded"), "failed", "content_refused")
	relay.always("bad")
	broken := run("bad")
	expect(broken, "failed", "upstream_error")

	// Balance and key: the rest of the batch pauses; retry_image continues it.
	for _, kind := range []string{"balance", "auth"} {
		relay.always(kind)
		v := run(kind, "countPerPrompt", 3)
		if v.Counts != (accCounts{Failed: 1, Blocked: 2}) {
			t.Fatalf("%s: %+v", kind, v)
		}
		paused := ""
		for _, x := range v.Images {
			if x.Error == nil || x.Error.Code != "upstream_error" || x.Status != "failed" && x.Status != "blocked" {
				t.Fatalf("%s: %+v %+v", kind, x, x.Error)
			}
			t.Log(kind, x.Status, x.Error.Message)
			if x.Status == "blocked" {
				paused = x.TaskID
			}
		}
		relay.always("ok")
		var again accRetried
		a.ok("retry_image", map[string]any{"taskID": paused, "requestID": "continue-" + kind}, &again)
		if again.Charged || again.TaskID != paused {
			t.Fatalf("%+v", again)
		}
		a.finished(again.BatchID)
		a.ok("cancel_batch", map[string]any{"batchID": v.BatchID}, nil)
		if after := a.finished(v.BatchID); after.Counts != (accCounts{Succeeded: 1, Failed: 2}) {
			t.Fatalf("%s: %+v", kind, after)
		}
	}

	// Timeouts, cut and dropped connections, redirects, unreadable replies: each
	// is resent once by itself.
	for _, kind := range []string{"gateway", "cut", "drop", "garbage", "redirect"} {
		relay.always(kind)
		v := run(kind)
		x := v.Images[0]
		if x.Error == nil || x.Status != "unknown" && x.Status != "failed" {
			t.Fatalf("%s: %+v", kind, x)
		}
		t.Log(kind, x.Status, x.Attempts, x.Error.Message)
	}
	a.s().provider.Client.Timeout = 500 * time.Millisecond
	relay.always("slow")
	slow := run("slow")
	expect(slow, "unknown", "upstream_error")
	a.s().provider.Client.Timeout = 10 * time.Minute
	// A service that cannot be reached.
	relay.always("ok")
	unreached := run("unreachable", "serviceID", down.ID)
	if unreached.Images[0].Error == nil {
		t.Fatalf("%+v", unreached)
	}
	t.Log("unreachable", unreached.Images[0].Status, unreached.Images[0].Error.Message)

	// Downloads from another host that fail, and the retry that only downloads.
	relay.always("link")
	for name, status := range map[string]int{"server-error": 500, "expired": 403, "moved": 302, "no-such-host": 200} {
		cdn.set(func() { cdn.pictureStatus = status })
		url := result
		if name == "no-such-host" {
			url = "http://gone.acceptance-fake.invalid/out/picture.png?sig=acc-signed-result"
		}
		relay.set(func() { relay.resultURL = url })
		v := run("download-" + name)
		x := expect(v, "download_failed", "upstream_error")
		var again accRetried
		a.ok("retry_image", map[string]any{"taskID": x.TaskID, "requestID": "download-" + name}, &again)
		if again.Charged {
			t.Fatal("a download was charged")
		}
		expect(a.finished(again.BatchID), "download_failed", "upstream_error")
	}
	relay.set(func() { relay.resultURL = result })
	cdn.set(func() { cdn.pictureStatus = 200 })

	// A resend that goes to a backup service.
	backup := a.service("备用", "http://backup.acceptance-fake.invalid:18446/secret-route/v1", "sk-acc-backup-key-30ee")
	a.must(a.s().SetGatewaySettings(GatewaySettings{PrimaryID: primary.ID, BackupIDs: []string{backup.ID}, AutoReroute: true}))
	start := relay.hits()
	relay.set(func() {
		relay.answer = func(k int, _ accSent) string {
			if k == start+1 {
				return "cut"
			}
			return "ok"
		}
	})
	expect(run("on-backup"), "succeeded", "")

	// Everything else a client can provoke.
	relay.always("ok")
	a.ok("workbench_status", nil, nil)
	a.ok("list_image_services", nil, nil)
	a.ok("view_image", map[string]any{"assetID": imported.Images[0].AssetID}, nil)
	a.ok("export_images", map[string]any{"folder": folder, "items": []map[string]string{{"assetID": imported.Images[0].AssetID, "fileName": "out"}}}, nil)
	a.ok("generate_images", accAsk("dry", "dryRun", true), nil)
	a.refused("export_images", map[string]any{"folder": folder, "items": []map[string]string{{"assetID": imported.Images[0].AssetID, "fileName": "out"}}}, "file_exists")
	a.refused("export_images", map[string]any{"folder": a.dir, "items": []map[string]string{{"assetID": imported.Images[0].AssetID}}}, "path_not_allowed")
	a.refused("import_references", map[string]any{"paths": []string{filepath.Join(a.dir, "app.db")}}, "path_not_allowed")
	a.refused("view_image", map[string]any{"assetID": "nothing"}, "not_found")
	a.refused("get_batch", map[string]any{"batchID": "nothing"}, "not_found")
	a.refused("cancel_batch", map[string]any{"batchID": "nothing"}, "not_found")
	a.refused("retry_image", map[string]any{"taskID": "nothing", "requestID": "x"}, "not_found")
	a.refused("retry_image", map[string]any{"taskID": broken.Images[0].TaskID, "requestID": "secret-bad"}, "request_id_conflict")
	a.refused("generate_images", accAsk("x", "serviceID", "nothing"), "invalid_argument")
	a.refused("generate_images", accAsk("x", "references", []string{"nothing"}), "not_found")
	a.refused("generate_images", accAsk("x", "countPerPrompt", 9), "request_limit")
	a.refused("generate_images", accAsk("x", "unknown", 1), "invalid_argument")
	a.must(a.s().SetMCPLimits(4, 1))
	a.refused("generate_images", accAsk("x"), "daily_limit")
	a.refused("retry_image", map[string]any{"taskID": broken.Images[0].TaskID, "requestID": "y"}, "daily_limit")
	for _, body := range []string{"{", "[]", `{"jsonrpc":"2.0","id":1,"method":"nothing"}`, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nothing"}}`} {
		if _, _, e := a.send("POST", "/mcp", body, nil); e != nil {
			t.Fatal(e)
		}
	}
	a.send("POST", "/mcp", `{}`, func(r *http.Request) { r.Header.Set("Authorization", "Bearer no") })
	a.send("GET", "/mcp", "", nil)
	a.send("POST", "/elsewhere", "", nil)
	a.restart()
	a.ok("list_recent_batches", map[string]any{"limit": 50}, nil)

	// The run really carried what it must hide.
	stored := accJSON(a.tasks())
	if !strings.Contains(stored, "acceptance-fake.invalid") || llm.llmCalls == 0 || cdn.downloads == 0 {
		t.Fatal("the run did not meet the addresses:", llm.llmCalls, cdn.downloads)
	}
	forbidden := map[string]string{
		"a key": "sk-acc-", "the token": a.token(), "a service's host": "acceptance-fake", "a base URL path": "secret-route",
		"the signed result URL": "acc-signed-result", "an address the upstream quoted": "203.0.113.9", "a URL": "://",
	}
	a.s().mu.Lock()
	connections, e := List[Connection](a.s().store, "connection")
	prefs := a.s().mcpPreferencesLocked()
	a.s().mu.Unlock()
	a.must(e)
	for _, c := range connections {
		forbidden["the credential reference of "+c.Name] = c.Credential
	}
	forbidden["the token's reference"] = prefs.TokenRef
	for name, x := range forbidden {
		if len(x) < 3 {
			t.Fatal("nothing to look for:", name)
		}
	}
	settings, e := a.mcp.Settings()
	a.must(e)
	logs := accLogs(t, a.s())
	sources := map[string]int{}
	texts := append([]string{}, a.seen...)
	texts = append(texts, accJSON(settings))
	answers := len(texts)
	for _, line := range logs {
		sources[line.Source]++
		texts = append(texts, line.Source+" "+line.Level+" "+line.RelatedID+" "+line.Message)
	}
	found := map[string]bool{}
	for i, text := range texts {
		for name, x := range forbidden {
			if strings.Contains(text, x) {
				where := "answer"
				if i >= answers {
					where = "log"
				}
				if at := strings.Index(text, x); !found[where+name] {
					found[where+name] = true
					t.Errorf("%s holds %s: …%s…", where, name, text[max(0, at-200):min(len(text), at+120)])
				}
			}
		}
	}
	t.Log("scanned", len(a.seen), "answers and", len(logs), "log lines", sources, "batches", n)
	if sources["mcp"] < 30 || sources["image"] < 30 {
		t.Fatal("too few log lines to mean anything", sources)
	}
}

// ---- 10. another data folder ---------------------------------------------------------

// After the data folder is switched the connection works on the new folder's data.
func TestMCPAcceptance10FollowsTheDataFolder(t *testing.T) {
	a := accStart(t)
	relay := newAccRelay(t)
	a.service("主力", relay.server.URL+"/v1", "sk-acc-image-key")
	folder := a.allow(filepath.Join(t.TempDir(), "allowed"))
	var imported accImported
	a.ok("import_references", map[string]any{"paths": []string{writeFile(t, filepath.Join(folder, "a.png"), accNoisePNG(t, 40, 30))}}, &imported)
	old := a.generate(accAsk("before"))
	a.finished(old.BatchID)

	// 设置 → 更改数据目录 (app.ChangeDataDirectory).
	oldDir, next := a.dir, filepath.Join(t.TempDir(), "新数据")
	a.must(a.s().ChangeDataDirectory(next, func(string) error { return nil }))
	a.dir = next
	a.mcp.Sync()
	var status accStatus
	a.ok("workbench_status", nil, &status)
	if status.Limits.UsedToday != 1 || !slices.Equal(status.AllowedFolders, []string{folder}) {
		t.Fatalf("%+v", status)
	}
	if v := a.finished(old.BatchID); v.Counts.Succeeded != 1 {
		t.Fatalf("%+v", v)
	}
	var again accImported
	a.ok("import_references", map[string]any{"paths": []string{writeFile(t, filepath.Join(folder, "b.png"), accNoisePNG(t, 50, 30))}}, &again)
	made := a.generate(accAsk("after", "references", []string{again.Images[0].AssetID}))
	v := a.finished(made.BatchID)
	a.ok("view_image", map[string]any{"assetID": v.Images[0].AssetIDs[0]}, nil)
	// The new things are in the new folder only.
	for _, dir := range []struct {
		path string
		new  bool
	}{{next, true}, {oldDir, false}} {
		st, e := Open(dir.path)
		a.must(e)
		var task Task
		var asset Asset
		haveTask := st.Get("task", made.Images[0].TaskID, &task) == nil
		haveAsset := st.Get("asset", again.Images[0].AssetID, &asset) == nil
		a.must(st.Close())
		files, e := filepath.Glob(filepath.Join(dir.path, "images", "*"))
		a.must(e)
		if haveTask != dir.new || haveAsset != dir.new || len(files) != map[bool]int{true: 2, false: 1}[dir.new] {
			t.Fatal(dir.path, haveTask, haveAsset, len(files))
		}
	}
	// The protected data folder is the new one.
	wide := a.allow(filepath.Dir(next))
	a.refused("export_images", map[string]any{"folder": filepath.Join(wide, filepath.Base(next), "images"), "items": []map[string]string{{"assetID": v.Images[0].AssetIDs[0]}}}, "path_not_allowed")
	// And after a restart on the new folder.
	a.restart()
	if x := a.finished(made.BatchID); x.Counts.Succeeded != 1 || a.used() != 2 {
		t.Fatalf("%+v", x)
	}

	// The whole Service replaced by one on another folder (as at the first start):
	// the next request is answered from it, with its token.
	other, e := NewService(filepath.Join(t.TempDir(), "另一个"))
	a.must(e)
	a.must(other.SetMCPPort(a.port))
	a.must(other.SetMCPEnabled(true))
	other.Start(nil)
	previous := a.s()
	a.use(other)
	// Closed only at the end, so that a server still holding it would be seen to
	// answer from it.
	t.Cleanup(previous.Close)
	a.mcp.Sync()
	if code, _, e := a.send("POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, nil); e != nil || code != 401 {
		t.Fatal("the other folder's token was not asked for:", code, e)
	}
	token, e := other.MCPToken()
	a.must(e)
	a.header = "Bearer " + token
	a.ok("workbench_status", nil, &status)
	var services struct{ Services []any }
	a.ok("list_image_services", nil, &services)
	var recent accRecent
	a.ok("list_recent_batches", nil, &recent)
	if status.Ready || status.Limits.UsedToday != 0 || len(status.AllowedFolders) != 0 || len(services.Services) != 0 || len(recent.Batches) != 0 {
		t.Fatalf("%+v %d %d", status, len(services.Services), len(recent.Batches))
	}
	a.refused("get_batch", map[string]any{"batchID": made.BatchID}, "not_found")
	a.refused("view_image", map[string]any{"assetID": again.Images[0].AssetID}, "not_found")
}

// ---- 11. other editions ---------------------------------------------------------------

// Customer, trial and mass-market builds do not have the feature: the settings say
// so (the panel shows nothing then), it cannot be switched on, and no port opens,
// even on a data folder where it was on.
func TestMCPAcceptance11OtherEditionsHaveNoSuchDoor(t *testing.T) {
	// prepared is a data folder with the connection switched on by the user's own build.
	prepared := func(t *testing.T) (string, int) {
		t.Helper()
		dir, port := t.TempDir(), freeMCPPort(t)
		s, e := NewService(dir)
		if e != nil {
			t.Fatal(e)
		}
		defer s.Dispose()
		if e = errors.Join(s.SetMCPPort(port), s.SetMCPEnabled(true)); e != nil {
			t.Fatal(e)
		}
		m := NewMCPServer(func() *Service { return s })
		m.Sync()
		defer m.Stop()
		if !listening(port) {
			t.Fatal("the developer build does not listen")
		}
		return dir, port
	}
	hidden := func(t *testing.T, dir string, port int, program string) {
		t.Helper()
		s, e := NewService(dir)
		if e != nil {
			t.Fatal(e)
		}
		if e = s.LoadLicense(program); e != nil {
			t.Fatal(e)
		}
		s.Start(nil)
		m := NewMCPServer(func() *Service { return s })
		defer func() { m.Stop(); s.Close() }()
		m.Sync()
		status := s.LicenseStatus()
		t.Log("mode", status.Mode, "hosted", status.Hosted)
		if listening(port) {
			t.Fatal("listening in mode", status.Mode)
		}
		v, e := m.Settings()
		if e != nil || v.Available || v.Enabled || v.Confirm || v.State != "off" || v.HasToken || v.Port != 0 || len(v.Folders) != 0 {
			t.Fatalf("settings in mode %s: %+v %v", status.Mode, v, e)
		}
		for name, e := range map[string]error{
			"enable": s.SetMCPEnabled(true), "port": s.SetMCPPort(port + 1), "limits": s.SetMCPLimits(1, 1),
			"folder": s.AddMCPFolder(t.TempDir()), "token": s.RegenerateMCPToken(), "confirm": s.SetMCPConfirm(true),
		} {
			if e == nil {
				t.Error(name, "was accepted in mode", status.Mode)
			}
		}
		if token, e := s.MCPToken(); e == nil || token != "" {
			t.Error("the token is given out in mode", status.Mode)
		}
		m.Sync()
		if listening(port) {
			t.Fatal("listening after the attempts")
		}
		// Not even for whoever still has the token: the port is free.
		l, e := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
		if e != nil {
			t.Fatal(e)
		}
		_ = l.Close()
	}
	customer := func(t *testing.T, expiresAt string) (testCustomer, string) {
		t.Helper()
		isolateLicenseState(t)
		_, relay := newKeyRelay(t)
		testExpiresAt = expiresAt
		t.Cleanup(func() { testExpiresAt = "" })
		return writeCustomer(t, relay.URL, 2, 1, "line-image-1", nil), relay.URL
	}
	t.Run("customer trial", func(t *testing.T) {
		dir, port := prepared(t)
		c, _ := customer(t, "")
		hidden(t, dir, port, c.dir)
	})
	t.Run("customer activated", func(t *testing.T) {
		dir, port := prepared(t)
		c, _ := customer(t, "")
		s, e := NewService(dir)
		if e != nil {
			t.Fatal(e)
		}
		if e = s.LoadLicense(c.dir); e != nil {
			t.Fatal(e)
		}
		if st, e := s.Activate(c.code); e != nil || st.Mode != "active" {
			t.Fatal(st, e)
		}
		s.Dispose()
		hidden(t, dir, port, c.dir)
	})
	t.Run("customer expired", func(t *testing.T) {
		dir, port := prepared(t)
		c, _ := customer(t, time.Now().Add(-time.Hour).UTC().Format(time.RFC3339))
		hidden(t, dir, port, c.dir)
	})
	t.Run("customer build without its file", func(t *testing.T) {
		dir, port := prepared(t)
		customer(t, "")
		hidden(t, dir, port, t.TempDir())
	})
	t.Run("a licence file beside a build without a key", func(t *testing.T) {
		dir, port := prepared(t)
		c, _ := customer(t, "")
		licensePublicKey = ""
		hidden(t, dir, port, c.dir)
	})
	t.Run("mass-market open edition", func(t *testing.T) {
		dir, port := prepared(t)
		customer(t, "")
		massMarket(t)
		hidden(t, dir, port, t.TempDir())
	})
	t.Run("mass-market trial", func(t *testing.T) {
		dir, port := prepared(t)
		c, _ := customer(t, "")
		massMarket(t)
		hidden(t, dir, port, c.dir)
	})
	// A licence that arrives while the port is open shuts it.
	t.Run("licence loaded while open", func(t *testing.T) {
		c, _ := customer(t, "")
		key := licensePublicKey
		licensePublicKey = ""
		a := accStart(t)
		licensePublicKey = key
		a.must(a.s().LoadLicense(c.dir))
		code, _, e := a.send("POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, nil)
		if e != nil || code != 404 {
			t.Fatal("answered under a licence:", code, e)
		}
		a.mcp.Sync()
		if listening(a.port) {
			t.Fatal("still listening under a licence")
		}
	})
}
