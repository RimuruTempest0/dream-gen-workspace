//go:build desktopqa

package main

// What the page is served in each edition when the lines fail the way real ones
// do. Every upstream is a server of this test on this computer.

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows/registry"

	"imageworkbench/internal/core"
)

// dialled is the number a connection to a provider goes to (a documentation
// address), and typed one the person wrote on a card of their own.
const dialled, typed = "203.0.113.9", "198.51.100.7:8080"

// named is a number a gateway names in its own words.
const named = "203.0.113.7:8443"

// failing is a line that fails in one way, and what of it nobody may read in the
// hosted edition.
type failing struct {
	base    string
	secrets []string
}

func standIn(t *testing.T, kind string) failing {
	t.Helper()
	of := func(url string, extra ...string) failing {
		host := url[strings.Index(url, "//")+2:]
		return failing{url + "/v1", append([]string{host}, extra...)}
	}
	switch kind {
	case "refused":
		l, e := net.Listen("tcp", "127.0.0.1:0")
		if e != nil {
			t.Fatal(e)
		}
		address := l.Addr().String()
		l.Close()
		return of("http://" + address)
	case "tls":
		// A certificate nobody trusts, for other names than the one asked.
		server := httptest.NewTLSServer(http.NotFoundHandler())
		t.Cleanup(server.Close)
		return of(strings.Replace(server.URL, "127.0.0.1", "localhost", 1), "example.com")
	}
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if kind == "dropped" {
			// The connection is gone before any answer: Go's own error, with
			// the whole address.
			if c, _, e := w.(http.Hijacker).Hijack(); e == nil {
				c.Close()
			}
			return
		}
		_, _ = io.Copy(io.Discard, r.Body)
		status := map[string]int{"400": 400, "502": 502, "504": 504}[kind]
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		fmt.Fprintf(w, `{"error":{"message":"upstream %s/chat at %s did not answer (gateway %s): dial tcp %s:443: i/o timeout"}}`, server.URL, server.Listener.Addr(), named, dialled)
	}))
	t.Cleanup(server.Close)
	return of(server.URL)
}

var pixel, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

// served is what the page got from each call, by the method's name.
type served map[string]string

func (got served) add(a *App, name string, v any, e error) {
	if e != nil {
		got[name+" (refused)"] += fmt.Sprint(a.pageError(e)) + "\n"
		return
	}
	b, _ := json.Marshal(v)
	got[name] += string(b) + "\n"
}

// use makes the program ask every line for something, as the pages do, and
// returns what they are served afterwards.
func use(t *testing.T, a *App) served {
	t.Helper()
	got := served{}
	connections, e := a.ListConnections()
	got.add(a, "ListConnections", connections, e)
	line := map[string]core.Connection{}
	for _, c := range connections {
		if _, has := line[c.Kind]; !has || strings.HasSuffix(c.Managed, "-1") {
			line[c.Kind] = c
		}
	}
	image, llm := line["image"], line["llm"]

	// 专业模式.
	id, e := a.Submit(core.GenerateInput{RequestID: core.NewID(), ConnectionID: image.ID, Model: image.Model, Prompts: []string{"海边"}, Count: 1, Size: "auto", Quality: "auto", References: []string{}})
	got.add(a, "Submit", id, e)

	// A canvas with a 文字稿, a shot with a picture, an 出图卡片 and a 视频卡片.
	canvas, e := a.CreateCanvas("画布")
	if e != nil {
		t.Fatal(e)
	}
	picture, e := a.ImportImage("p.png", base64.StdEncoding.EncodeToString(pixel))
	if e != nil {
		t.Fatal(e)
	}
	canvas.Cards = []core.CanvasCard{
		{ID: "s1", Kind: "script", W: 360, H: 448, Text: "清晨的海边。渔船出港。"},
		{ID: "s2", Kind: "script", Y: 1200, W: 360, H: 448, Text: "服务器在 " + typed},
		{ID: "h1", Kind: "shot", ScriptID: "s1", Order: 1, X: 500, W: 280, H: 440, Narration: "清晨的海边。", Visual: "海边日出", Seconds: 4, Candidates: []string{picture.ID}, Chosen: picture.ID},
		{ID: "h2", Kind: "shot", ScriptID: "s1", Order: 2, X: 800, W: 280, H: 440, Narration: "渔船出港。", Visual: "渔船", Seconds: 4},
		{ID: "g1", Kind: "imagegen", Y: 600, W: 320, H: 300, Prompt: "一艘船"},
		{ID: "v1", Kind: "videogen", Y: 600, X: 400, W: 320, H: 300, Prompt: "海浪"},
	}
	canvas, e = a.SaveCanvas(canvas)
	if e != nil {
		t.Fatal(e)
	}
	card := func(id string, change func(*core.CanvasCard)) {
		t.Helper()
		now, e := a.GetCanvas(canvas.ID)
		if e != nil {
			t.Fatal(e)
		}
		for i := range now.Cards {
			if now.Cards[i].ID == id {
				change(&now.Cards[i])
			}
		}
		if canvas, e = a.SaveCanvas(now); e != nil {
			t.Fatal(e)
		}
	}

	// The 语言模型: a split, 帮我写旁白, the model list, the capability test.
	split, e := a.StartSplit(canvas.ID, "s1", "清晨的海边。渔船出港。", "", 0)
	got.add(a, "StartSplit", split, e)
	draft, e := a.DraftNarration(canvas.ID, "海边的早晨", "short", core.NewID())
	got.add(a, "DraftNarration", draft, e)
	models, e := a.ListConnectionModels(llm.ID)
	got.add(a, "ListConnectionModels", models, e)
	models, e = a.ListConnectionModels(image.ID)
	got.add(a, "ListConnectionModels", models, e)
	capabilities, e := a.ValidateLLMCapabilities(llm.ID, core.NewID())
	got.add(a, "ValidateLLMCapabilities", capabilities, e)

	// The shot's picture and the 出图卡片's.
	imageRequests := []string{}
	plan, e := a.PlanShotImages(canvas.ID, []string{"h2"})
	got.add(a, "PlanShotImages", plan, e)
	shotRequest := core.NewID()
	card("h2", func(c *core.CanvasCard) { c.Requests = append(c.Requests, shotRequest) })
	sent, e := a.GenerateShotImages(canvas.ID, []core.ShotImageRequest{{CardID: "h2", RequestID: shotRequest}})
	got.add(a, "GenerateShotImages", sent, e)
	imageRequests = append(imageRequests, shotRequest)
	cardImage, e := a.PlanCardImage(canvas.ID, "g1")
	got.add(a, "PlanCardImage", cardImage, e)
	cardRequest := core.NewID()
	card("g1", func(c *core.CanvasCard) { c.Requests = append(c.Requests, cardRequest) })
	got.add(a, "GenerateCardImage", nil, a.GenerateCardImage(canvas.ID, "g1", cardRequest))
	imageRequests = append(imageRequests, cardRequest)

	// The clips: the shot's (the 语言模型 writes its prompt) and the 视频卡片's.
	clipRequests := []string{}
	clips, e := a.PlanClips(canvas.ID, []string{"h1"})
	got.add(a, "PlanClips", clips, e)
	clipRequest := core.NewID()
	card("h1", func(c *core.CanvasCard) { c.ClipRequests = append(c.ClipRequests, clipRequest) })
	queued, e := a.GenerateClips(canvas.ID, []core.ClipRequest{{CardID: "h1", RequestID: clipRequest}}, clips.Token)
	got.add(a, "GenerateClips", queued, e)
	clipRequests = append(clipRequests, clipRequest)
	cardClip, e := a.PlanCardClip(canvas.ID, "v1")
	got.add(a, "PlanCardClip", cardClip, e)
	videoRequest := core.NewID()
	card("v1", func(c *core.CanvasCard) { c.ClipRequests = append(c.ClipRequests, videoRequest) })
	got.add(a, "GenerateCardClip", nil, a.GenerateCardClip(canvas.ID, "v1", videoRequest, cardClip.Token))
	clipRequests = append(clipRequests, videoRequest)

	// Until every request has said something (some then wait a long while to be
	// tried again, which is of no interest here).
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		page, _ := a.ListTasks("", 0, 50)
		states, _ := a.CanvasClipStates(clipRequests)
		splits, _ := a.ListSplits(canvas.ID)
		busy := false
		for _, task := range page.Items {
			busy = busy || task.Error == ""
		}
		for _, st := range states {
			busy = busy || (st.State == "waiting" && st.Resends == 0 && st.Problem == "")
		}
		for _, sp := range splits {
			busy = busy || sp.State == "running"
		}
		if !busy {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}

	// What the pages read.
	page, e := a.ListTasks("", 0, 50)
	got.add(a, "ListTasks", page, e)
	for _, task := range page.Items {
		one, e := a.GetTask(task.ID)
		got.add(a, "GetTask", one, e)
	}
	recent, e := a.ListRecentSession(0, 20)
	got.add(a, "ListRecentSession", recent, e)
	runs, e := a.ListAgentRuns(0, 20)
	got.add(a, "ListAgentRuns", runs, e)
	progress, e := a.CurrentSmartProgress()
	got.add(a, "CurrentSmartProgress", progress, e)
	images, e := a.CanvasImageStates(imageRequests)
	got.add(a, "CanvasImageStates", images, e)
	states, e := a.CanvasClipStates(clipRequests)
	got.add(a, "CanvasClipStates", states, e)
	splits, e := a.ListSplits(canvas.ID)
	got.add(a, "ListSplits", splits, e)
	doc, e := a.GetCanvas(canvas.ID)
	got.add(a, "GetCanvas", doc, e)
	health, e := a.CheckGateways()
	got.add(a, "CheckGateways", health, e)
	health, e = a.GatewayHealth()
	got.add(a, "GatewayHealth", health, e)
	health, e = a.CheckStaleGateways()
	got.add(a, "CheckStaleGateways", health, e)
	calls, e := a.GatewayMonitor(core.MonitorQuery{})
	got.add(a, "GatewayMonitor", calls, e)
	model, e := a.LLMMonitor(core.MonitorQuery{})
	got.add(a, "LLMMonitor", model, e)
	logs, e := a.ListLogs("", "", "", 0, 200)
	got.add(a, "ListLogs", logs, e)
	summary, e := a.Dashboard()
	got.add(a, "Dashboard", summary, e)
	connections, e = a.ListConnections()
	got.add(a, "ListConnections", connections, e)
	for name, export := range map[string]func(string) (int, error){
		"ExportGatewayCallsToPath": func(path string) (int, error) { return a.ExportGatewayCallsToPath(core.MonitorQuery{}, path) },
		"ExportLLMCallsToPath":     func(path string) (int, error) { return a.ExportLLMCallsToPath(core.MonitorQuery{}, path) },
	} {
		path := filepath.Join(t.TempDir(), "calls.csv")
		_, e := export(path)
		b, _ := os.ReadFile(path)
		got.add(a, name, string(b), e)
	}
	return got
}

// naming lists the calls whose answer names one of the secrets.
func (got served) naming(secrets []string) []string {
	out := []string{}
	for name, text := range got {
		for _, secret := range secrets {
			if at := strings.Index(text, secret); at >= 0 {
				out = append(out, name+": …"+text[max(0, at-60):min(len(text), at+len(secret)+40)]+"…")
				break
			}
		}
	}
	sort.Strings(out)
	return out
}

// dataFiles is every file of the data folder but the database and the keys,
// which hold the lines themselves (as the licence file does).
func dataFiles(t *testing.T, a *App) served {
	t.Helper()
	root := a.service.Root()
	got := served{}
	e := filepath.Walk(root, func(path string, info os.FileInfo, e error) error {
		if e != nil || info.IsDir() {
			return e
		}
		name, _ := filepath.Rel(root, path)
		if strings.HasPrefix(name, "app.db") || strings.HasPrefix(name, "secrets") {
			return nil
		}
		b, e := os.ReadFile(path)
		got[filepath.ToSlash(name)] = string(b)
		return e
	})
	if e != nil {
		t.Fatal(e)
	}
	// The clips that were sent are in the ledger, whatever became of them.
	if got["videos/video-ledger.jsonl"] == "" {
		t.Error("no ledger to read:", got)
	}
	return got
}

// program is a running App of the given edition on lines that fail in one way:
// "trial" and "active" are the hosted edition, "open" the open one with the
// same lines as the person's own, "self-use" the personal build.
func program(t *testing.T, edition, way string) (*App, []string) {
	t.Helper()
	dir := t.TempDir()
	s, e := core.NewService(filepath.Join(dir, "data"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		s.Close()
		core.ForgetTestLicenseKey()
	})
	image, llm, video := standIn(t, way), standIn(t, way), standIn(t, way)
	secrets := append(append(append([]string{}, image.secrets...), llm.secrets...), video.secrets...)
	a := &App{service: s}
	switch edition {
	case "trial", "active":
		folder := filepath.Join(dir, "program")
		if e = os.MkdirAll(folder, 0o700); e != nil {
			t.Fatal(e)
		}
		id, code, e := core.WriteTestHostedWithVideo(filepath.Join(dir, "licence"), image.base, llm.base, video.base, 9, 9)
		if e != nil {
			t.Fatal(e)
		}
		// The licence keeps its trial count in the registry too.
		t.Cleanup(func() { _ = registry.DeleteKey(registry.CURRENT_USER, `Software\ImageWorkbench\QA\`+id) })
		if e = s.LoadLicense(folder); e != nil {
			t.Fatal(e)
		}
		if _, e = s.ImportCustomerFile(filepath.Join(dir, "licence", "customer.dat")); e != nil {
			t.Fatal(e)
		}
		if edition == "active" {
			if _, e = s.Activate(code); e != nil {
				t.Fatal(e)
			}
		}
	default:
		if edition == "open" {
			// The mass-market program without a licence file.
			if _, _, e = core.WriteTestHosted(filepath.Join(dir, "licence"), image.base, llm.base, 9); e != nil {
				t.Fatal(e)
			}
			folder := filepath.Join(dir, "program")
			if e = os.MkdirAll(folder, 0o700); e != nil {
				t.Fatal(e)
			}
			if e = s.LoadLicense(folder); e != nil {
				t.Fatal(e)
			}
		}
		for _, in := range []core.ConnectionInput{
			{Kind: "image", Name: "我的图片模型", BaseURL: image.base, Model: "mock-image", Key: "own-image-key"},
			{Kind: "llm", Name: "我的语言模型", BaseURL: llm.base, Model: "mock-agent", Key: "own-llm-key", Mode: "compatible", AuthMode: "api-key"},
			{Kind: "video", Name: "我的视频模型", BaseURL: video.base, Key: "own-video-key"},
		} {
			if _, e = s.SaveConnection(in); e != nil {
				t.Fatal(e)
			}
		}
	}
	core.SetTestVideoTimes(20*time.Millisecond, 20*time.Millisecond, 20*time.Millisecond)
	s.Start(func() {})
	return a, secrets
}

var ways = []string{"refused", "400", "502", "504", "dropped", "tls"}

func TestHostedPageIsServedNoLineAddress(t *testing.T) {
	for _, edition := range []string{"trial", "active"} {
		for _, way := range ways {
			t.Run(edition+" "+way, func(t *testing.T) {
				a, secrets := program(t, edition, way)
				if way == "400" || way == "502" || way == "504" {
					secrets = append(secrets, dialled, named)
				}
				got := use(t, a)
				if named := got.naming(secrets); len(named) > 0 {
					t.Errorf("%d calls name a line:\n%s", len(named), strings.Join(named, "\n"))
				}
				// What the person wrote is theirs, numbers and all.
				if !strings.Contains(got["GetCanvas"], typed) {
					t.Error("the card lost what was typed:", got["GetCanvas"])
				}
				// Nor does a file the program writes in the data folder name one.
				if named := dataFiles(t, a).naming(secrets); len(named) > 0 {
					t.Errorf("files name a line:\n%s", strings.Join(named, "\n"))
				}
				// The calls answered: the failures are there to be read.
				for _, name := range []string{"ListTasks", "GetTask", "CanvasImageStates", "CanvasClipStates", "ListLogs", "LLMMonitor"} {
					if got[name] == "" {
						t.Errorf("%s answered nothing: %v", name, got)
					}
				}
			})
		}
	}
}

func TestOtherEditionsAreServedTheirOwnAddresses(t *testing.T) {
	for _, edition := range []string{"open", "self-use"} {
		t.Run(edition, func(t *testing.T) {
			a, secrets := program(t, edition, "refused")
			got := use(t, a)
			named := strings.Join(got.naming(secrets), "\n")
			for _, name := range []string{"ListConnections:", "ListTasks:", "GetTask:", "ListLogs:", "ListConnectionModels (refused):"} {
				if !strings.Contains(named, name) {
					t.Errorf("%s lost the person's own address:\n%s", name, named)
				}
			}
			// The ledger keeps it too: it is the person's own to check against.
			if len(dataFiles(t, a).naming(secrets)) == 0 {
				t.Error("the ledger lost the person's own address")
			}
		})
	}
}
