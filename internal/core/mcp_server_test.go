package core

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func freeMCPPort(t *testing.T) int {
	t.Helper()
	l, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

type mcpTestClient struct {
	t     *testing.T
	s     *Service
	m     *MCPServer
	port  int
	token string
}

// startMCP opens the server over real HTTP on a free port; extra tools are
// served beside the real ones.
func startMCP(t *testing.T, extra ...mcpTool) *mcpTestClient {
	t.Helper()
	s := newMCPService(t)
	c := &mcpTestClient{t: t, s: s, port: freeMCPPort(t)}
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPPort(c.port); e != nil {
		t.Fatal(e)
	}
	c.token, _ = s.MCPToken()
	c.m = NewMCPServer(func() *Service { return s })
	if len(extra) > 0 {
		c.m.tools = func() []mcpTool { return append(mcpTools(), extra...) }
	}
	c.m.Sync()
	t.Cleanup(c.m.Stop)
	if v, e := c.m.Settings(); e != nil || v.State != "running" || v.Error != "" {
		t.Fatalf("settings = %+v, %v", v, e)
	}
	return c
}

type mcpHTTPAnswer struct {
	status int
	header http.Header
	body   string
}

// send makes one request with the right token; change may spoil it. Each request
// has a connection of its own, so a closed port is seen as refused.
func (c *mcpTestClient) send(method, path, body string, change func(*http.Request)) (mcpHTTPAnswer, error) {
	r, e := http.NewRequest(method, "http://127.0.0.1:"+strconv.Itoa(c.port)+path, strings.NewReader(body))
	if e != nil {
		return mcpHTTPAnswer{}, e
	}
	r.Header.Set("Authorization", "Bearer "+c.token)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Accept", "application/json, text/event-stream")
	if change != nil {
		change(r)
	}
	client := &http.Client{Timeout: 20 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	resp, e := client.Do(r)
	if e != nil {
		return mcpHTTPAnswer{}, e
	}
	defer resp.Body.Close()
	b, e := io.ReadAll(resp.Body)
	return mcpHTTPAnswer{resp.StatusCode, resp.Header, string(b)}, e
}

func (c *mcpTestClient) post(body string, change func(*http.Request)) mcpHTTPAnswer {
	c.t.Helper()
	a, e := c.send("POST", "/mcp", body, change)
	if e != nil {
		c.t.Fatal(e)
	}
	return a
}

type rpcAnswer struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  map[string]any  `json:"result"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func (c *mcpTestClient) rpc(method, params string) rpcAnswer {
	c.t.Helper()
	a := c.post(`{"jsonrpc":"2.0","id":7,"method":"`+method+`","params":`+params+`}`, nil)
	var v rpcAnswer
	if a.status != 200 || json.Unmarshal([]byte(a.body), &v) != nil || v.JSONRPC != "2.0" || string(v.ID) != "7" {
		c.t.Fatalf("%s: %d %s", method, a.status, a.body)
	}
	return v
}

// call is tools/call: the structured content, the content blocks and isError. It
// checks that the last block is the same data as text.
func (c *mcpTestClient) call(name, args string) (map[string]any, []any, bool) {
	c.t.Helper()
	v := c.rpc("tools/call", `{"name":"`+name+`","arguments":`+args+`}`)
	if v.Error != nil {
		c.t.Fatalf("%s: %+v", name, v.Error)
	}
	data, _ := v.Result["structuredContent"].(map[string]any)
	content, _ := v.Result["content"].([]any)
	failed, ok := v.Result["isError"].(bool)
	if data == nil || len(content) == 0 || !ok {
		c.t.Fatalf("%s: result %v", name, v.Result)
	}
	last, _ := content[len(content)-1].(map[string]any)
	var text map[string]any
	if last["type"] != "text" || json.Unmarshal([]byte(last["text"].(string)), &text) != nil {
		c.t.Fatalf("%s: last block %v", name, last)
	}
	a, _ := json.Marshal(data)
	b, _ := json.Marshal(text)
	if !bytes.Equal(a, b) {
		c.t.Fatalf("%s: text %s differs from structuredContent %s", name, b, a)
	}
	return data, content, failed
}

func testMCPTool(name string, run func(context.Context, *Service) (mcpReply, error)) mcpTool {
	return mcpTool{name: name, description: name, schema: toolSchema(map[string]any{}), readOnly: true,
		run: func(ctx context.Context, s *Service, _ json.RawMessage) (mcpReply, error) { return run(ctx, s) }}
}

const mcpPing = `{"jsonrpc":"2.0","id":1,"method":"ping"}`

func TestMCPServerRefusesStrangers(t *testing.T) {
	c := startMCP(t)
	port := strconv.Itoa(c.port)
	set := func(k, v string) func(*http.Request) { return func(r *http.Request) { r.Header.Set(k, v) } }
	host := func(h string) func(*http.Request) { return func(r *http.Request) { r.Host = h } }
	for name, test := range map[string]struct {
		change func(*http.Request)
		status int
	}{
		"ours":            {nil, 200},
		"localhost":       {host("localhost:" + port), 200},
		"no token":        {func(r *http.Request) { r.Header.Del("Authorization") }, 401},
		"wrong token":     {set("Authorization", "Bearer "+strings.Repeat("0", len(c.token))), 401},
		"part of token":   {set("Authorization", "Bearer "+c.token[:len(c.token)-1]), 401},
		"no scheme":       {set("Authorization", c.token), 401},
		"other host":      {host("example.com"), 403},
		"host other port": {host("127.0.0.1:1"), 403},
		"host no port":    {host("127.0.0.1"), 403},
		"other loopback":  {host("127.0.0.2:" + port), 403},
		"origin":          {set("Origin", "http://127.0.0.1:"+port), 403},
		"origin null":     {set("Origin", "null"), 403},
		"origin empty":    {func(r *http.Request) { r.Header["Origin"] = []string{""} }, 403},
	} {
		if a := c.post(mcpPing, test.change); a.status != test.status {
			t.Errorf("%s: %d %s, want %d", name, a.status, a.body, test.status)
		}
	}
	// A regenerated token takes over at once, without a restart.
	old := c.token
	if e := c.s.RegenerateMCPToken(); e != nil {
		t.Fatal(e)
	}
	if a := c.post(mcpPing, nil); a.status != 401 {
		t.Fatalf("old token: %d", a.status)
	}
	c.token, _ = c.s.MCPToken()
	if a := c.post(mcpPing, nil); a.status != 200 || c.token == old {
		t.Fatalf("new token: %d", a.status)
	}
	// Without a readable token nothing matches, the empty one included.
	files, _ := os.ReadDir(filepath.Join(c.s.store.Root, "secrets"))
	for _, f := range files {
		os.Remove(filepath.Join(c.s.store.Root, "secrets", f.Name()))
	}
	for _, header := range []string{"Bearer " + c.token, "Bearer ", ""} {
		if a := c.post(mcpPing, set("Authorization", header)); a.status != 401 {
			t.Errorf("%q with no token saved: %d", header, a.status)
		}
	}
}

func TestMCPServerProtocol(t *testing.T) {
	c := startMCP(t)
	for asked, want := range map[string]string{"2025-03-26": "2025-03-26", "2025-06-18": "2025-06-18", "2025-11-25": "2025-11-25",
		"2024-11-05": "2025-11-25", "2026-07-28": "2025-11-25", "nonsense": "2025-11-25"} {
		v := c.rpc("initialize", `{"protocolVersion":"`+asked+`","capabilities":{},"clientInfo":{"name":"t","version":"1"}}`)
		if v.Result["protocolVersion"] != want {
			t.Errorf("asked %s: %v, want %s", asked, v.Result["protocolVersion"], want)
		}
		if info, _ := v.Result["serverInfo"].(map[string]any); info["name"] != "image-workbench" || info["version"] != AppVersion {
			t.Errorf("serverInfo %v", v.Result["serverInfo"])
		}
		if capabilities, _ := v.Result["capabilities"].(map[string]any); capabilities["tools"] == nil {
			t.Errorf("capabilities %v", v.Result["capabilities"])
		}
	}
	if v := c.rpc("ping", `{}`); v.Error != nil || v.Result == nil {
		t.Fatalf("ping %+v", v)
	}
	for body, want := range map[string]struct{ status, code int }{
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`:           {202, 0},
		`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{}}`: {202, 0},
		`{"jsonrpc":"2.0","id":3,"result":{}}`:                             {202, 0},
		`[{"jsonrpc":"2.0","id":1,"method":"ping"}]`:                       {400, -32600},
		`[]`:     {400, -32600},
		`"ping"`: {400, -32600},
		`{"jsonrpc":"1.0","id":1,"method":"ping"}`:                                               {400, -32600},
		`{"jsonrpc":"2.0","id":null,"method":"ping"}`:                                            {400, -32600},
		`{"jsonrpc":"2.0","id":{},"method":"ping"}`:                                              {400, -32600},
		`{"jsonrpc":"2.0","id":1,"method":5}`:                                                    {400, -32600},
		`{"jsonrpc":"2.0","id":1}`:                                                               {400, -32600},
		`{"jsonrpc":"2.0",`:                                                                      {400, -32700},
		``:                                                                                       {400, -32700},
		`{"jsonrpc":"2.0","id":1,"method":"resources/list"}`:                                     {200, -32601},
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":[]}`:                             {200, -32602},
		`{"jsonrpc":"2.0","id":1,"method":"tools/call"}`:                                         {200, -32602},
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":5}}`:                     {200, -32602},
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"no_such"}}`:             {200, -32602},
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"arguments":{}}}`:               {200, -32602},
		`{"jsonrpc":"2.0","id":"a","method":"tools/call","params":{"name":"x","arguments":[1]}}`: {200, -32602},
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"workbench_status","arguments":[1]}}`: {200, -32602},
	} {
		a := c.post(body, nil)
		var v rpcAnswer
		if want.code == 0 {
			if a.status != want.status || a.body != "" {
				t.Errorf("%s: %d %q, want an empty %d", body, a.status, a.body, want.status)
			}
		} else if json.Unmarshal([]byte(a.body), &v) != nil || v.Error == nil || v.Error.Code != want.code || a.status != want.status {
			t.Errorf("%s: %d %s, want %d %d", body, a.status, a.body, want.status, want.code)
		}
	}
	// Arguments a tool refuses are a result, not a protocol error; no arguments at all are fine.
	data, _, failed := c.call("workbench_status", `{"extra":1}`)
	if !failed || data["code"] != "invalid_argument" || !strings.Contains(data["message"].(string), "extra") || data["nextStep"] == "" || data["retryable"] != false {
		t.Fatalf("unknown argument: %v %v", failed, data)
	}
	if v := c.rpc("tools/call", `{"name":"workbench_status"}`); v.Result["isError"] != false {
		t.Fatalf("no arguments: %+v", v)
	}
	if _, _, failed = c.call("workbench_status", `null`); failed {
		t.Fatal("null arguments refused")
	}

	// Only POST /mcp. GET offers no stream.
	for _, method := range []string{"GET", "DELETE", "PUT", "OPTIONS"} {
		a, e := c.send(method, "/mcp", "", nil)
		if e != nil || a.status != 405 || a.header.Get("Allow") != "POST" {
			t.Errorf("%s: %d %q %v", method, a.status, a.header.Get("Allow"), e)
		}
	}
	for _, path := range []string{"/", "/mcp/", "/sse", "/.well-known/oauth-protected-resource"} {
		if a, e := c.send("POST", path, mcpPing, nil); e != nil || a.status != 404 {
			t.Errorf("%s: %d %v", path, a.status, e)
		}
	}

	// The version header: served versions and none are fine; another is a plain
	// 400, which tells a client of a newer revision to open with initialize.
	version := func(v string) func(*http.Request) {
		return func(r *http.Request) { r.Header.Set("MCP-Protocol-Version", v) }
	}
	for _, v := range []string{"2025-03-26", "2025-06-18", "2025-11-25"} {
		if a := c.post(mcpPing, version(v)); a.status != 200 {
			t.Errorf("version %s: %d", v, a.status)
		}
	}
	a := c.post(`{"jsonrpc":"2.0","id":1,"method":"server/discover"}`, version("2026-07-28"))
	if a.status != 400 || strings.Contains(a.body, "jsonrpc") {
		t.Errorf("modern probe: %d %s", a.status, a.body)
	}
	if a = c.post(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`, version("2026-07-28")); a.status != 200 {
		t.Errorf("initialize with a newer header: %d", a.status)
	}
	// Lenient about Accept and Content-Type: the answer is always JSON.
	a = c.post(mcpPing, func(r *http.Request) { r.Header.Del("Accept"); r.Header.Del("Content-Type") })
	if a.status != 200 || a.header.Get("Content-Type") != "application/json" {
		t.Errorf("no Accept: %d %s", a.status, a.header.Get("Content-Type"))
	}

	// 1 MB is the most a request may be.
	big := func(n int) string {
		return `{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"` + strings.Repeat("a", n) + `"}}`
	}
	if a = c.post(big(1<<20-100), nil); a.status != 200 {
		t.Errorf("just under 1 MB: %d", a.status)
	}
	if a, e := c.send("POST", "/mcp", big(1<<20), nil); e == nil && a.status != 413 {
		t.Errorf("over 1 MB: %d %s", a.status, a.body)
	}
}

func TestMCPServerListsTools(t *testing.T) {
	c := startMCP(t)
	v := c.rpc("tools/list", `{}`)
	tools, _ := v.Result["tools"].([]any)
	seen := map[string]bool{}
	for _, raw := range tools {
		tool := raw.(map[string]any)
		name := tool["name"].(string)
		seen[name] = true
		schema, _ := tool["inputSchema"].(map[string]any)
		if tool["description"] == "" || schema["type"] != "object" || schema["additionalProperties"] != false {
			t.Errorf("%s: %v", name, tool)
		}
		annotations, _ := tool["annotations"].(map[string]any)
		if len(annotations) != 2 {
			t.Errorf("%s: annotations %v", name, annotations)
		}
		if (name == "workbench_status" || name == "list_image_services") && (annotations["readOnlyHint"] != true || annotations["openWorldHint"] != false) {
			t.Errorf("%s: annotations %v", name, annotations)
		}
	}
	if !seen["workbench_status"] || !seen["list_image_services"] {
		t.Fatalf("tools %v", seen)
	}
}

func refused(c *mcpTestClient) bool {
	_, e := c.send("POST", "/mcp", mcpPing, nil)
	return e != nil
}

func TestMCPServerLifeCycle(t *testing.T) {
	c := startMCP(t)
	run := c.m.run
	c.m.Sync()
	if c.m.run != run {
		t.Fatal("Sync with the same port replaced the listener")
	}
	if a := c.m.run.listener.Addr().(*net.TCPAddr); !a.IP.Equal(net.IPv4(127, 0, 0, 1)) {
		t.Fatalf("listening on %v", a)
	}

	// Another port: the old one is gone at once.
	second := freeMCPPort(t)
	if e := c.s.SetMCPPort(second); e != nil {
		t.Fatal(e)
	}
	c.m.Sync()
	if !refused(c) {
		t.Fatal("the old port still answers")
	}
	c.port = second
	if a := c.post(mcpPing, nil); a.status != 200 {
		t.Fatal(a)
	}

	// Off: nothing listens. On again, the same token and port work.
	if e := c.s.SetMCPEnabled(false); e != nil {
		t.Fatal(e)
	}
	c.m.Sync()
	if v, _ := c.m.Settings(); v.State != "off" || !refused(c) {
		t.Fatalf("switched off: %+v", v)
	}
	if e := c.s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	c.m.Sync()
	if a := c.post(mcpPing, nil); a.status != 200 {
		t.Fatal(a)
	}

	// A taken port is reported, not replaced; once free, Sync opens it.
	taken, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer taken.Close()
	port := taken.Addr().(*net.TCPAddr).Port
	if e = c.s.SetMCPPort(port); e != nil {
		t.Fatal(e)
	}
	c.m.Sync()
	v, e := c.m.Settings()
	if e != nil || v.State != "portInUse" || v.Port != port || !strings.Contains(v.Error, strconv.Itoa(port)) || c.m.run != nil {
		t.Fatalf("taken port: %+v, %v", v, e)
	}
	taken.Close()
	c.m.Sync()
	c.port = port
	if v, _ = c.m.Settings(); v.State != "running" || v.Error != "" {
		t.Fatalf("freed port: %+v", v)
	}
	if a := c.post(mcpPing, nil); a.status != 200 {
		t.Fatal(a)
	}

	// Stop, then Sync again (the desktop QA reset does this).
	c.m.Stop()
	c.m.Stop()
	if !refused(c) {
		t.Fatal("stopped server answers")
	}
	c.m.Sync()
	if a := c.post(mcpPing, nil); a.status != 200 {
		t.Fatal(a)
	}

	// A licence that arrives while the port is open shuts the door, and the next
	// Sync closes the port.
	c.s.mu.Lock()
	c.s.lic.mode = "trial"
	c.s.mu.Unlock()
	if a := c.post(mcpPing, nil); a.status != 404 {
		t.Fatalf("under a licence: %d", a.status)
	}
	if v, _ = c.m.Settings(); v.Available || v.State != "off" {
		t.Fatalf("under a licence: %+v", v)
	}
	c.m.Sync()
	if c.m.run != nil || !refused(c) {
		t.Fatal("still listening under a licence")
	}
}

func TestMCPServerNilAndConcurrent(t *testing.T) {
	var none *MCPServer
	none.Sync()
	none.Stop()
	if v, e := none.Settings(); e != nil || v.State != "off" || v.Folders == nil || v.Available {
		t.Fatalf("nil server: %+v, %v", v, e)
	}
	c := startMCP(t)
	var wait sync.WaitGroup
	for i := range 24 {
		wait.Add(1)
		go func() {
			defer wait.Done()
			switch i % 4 {
			case 0:
				c.m.Sync()
			case 1:
				c.m.Stop()
			case 2:
				_, _ = c.m.Settings()
			default:
				_, _ = c.send("POST", "/mcp", mcpPing, nil)
			}
		}()
	}
	wait.Wait()
	c.m.Sync()
	if a := c.post(mcpPing, nil); a.status != 200 {
		t.Fatal(a)
	}
}

func TestMCPServerStopEndsWaitingCalls(t *testing.T) {
	entered, left := make(chan struct{}), make(chan struct{})
	c := startMCP(t, testMCPTool("wait", func(ctx context.Context, _ *Service) (mcpReply, error) {
		close(entered)
		select {
		case <-ctx.Done():
		case <-time.After(15 * time.Second):
		}
		time.Sleep(100 * time.Millisecond) // work after the wait, which Stop waits for
		close(left)
		return mcpReply{data: map[string]any{"done": false}}, nil
	}))
	type answer struct {
		a mcpHTTPAnswer
		e error
	}
	got := make(chan answer, 1)
	go func() {
		a, e := c.send("POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"wait"}}`, nil)
		got <- answer{a, e}
	}()
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the call did not start")
	}
	// Other calls are answered while one waits.
	if _, _, failed := c.call("workbench_status", `{}`); failed {
		t.Fatal("workbench_status failed")
	}
	started := time.Now()
	c.m.Stop()
	if took := time.Since(started); took > 4*time.Second {
		t.Fatalf("Stop took %v", took)
	}
	select {
	case <-left:
	default:
		t.Fatal("Stop returned before the call had finished")
	}
	v := <-got
	if v.e != nil || v.a.status != 200 || !strings.Contains(v.a.body, `"done":false`) {
		t.Fatalf("the waiting call: %+v %v", v.a, v.e)
	}
	if !refused(c) {
		t.Fatal("still listening")
	}
}

func TestMCPServerRecoversPanics(t *testing.T) {
	c := startMCP(t, testMCPTool("broken", func(context.Context, *Service) (mcpReply, error) { panic("secret detail") }))
	data, _, failed := c.call("broken", `{}`)
	if !failed || data["code"] != "internal" || strings.Contains(data["message"].(string), "secret") || data["message"] == "" {
		t.Fatalf("%v %v", failed, data)
	}
	if a := c.post(mcpPing, nil); a.status != 200 {
		t.Fatal(a)
	}
}

func TestMCPServerScrubsAnswersAndLogsCalls(t *testing.T) {
	var secretToken string
	leak := testMCPTool("leak", func(context.Context, *Service) (mcpReply, error) {
		return mcpReply{
			data:    map[string]any{"a": "https://relay.example.com/v1/x", "b": []string{"sk-very-secret", secretToken}},
			content: []any{map[string]any{"type": "image", "data": "sk-very-secret", "mimeType": "image/png"}},
			batchID: "batch-1",
		}, nil
	})
	boom := testMCPTool("boom", func(context.Context, *Service) (mcpReply, error) {
		return mcpReply{}, errors.New(`Post "https://cdn.example.net/a.png?sig=1": dial tcp 203.0.113.7:443: refused`)
	})
	refuse := testMCPTool("refuse", func(_ context.Context, s *Service) (mcpReply, error) {
		e := s.mcpFail(mcpFileExists, "see https://relay.example.com/v1")
		e.Details = []string{"sk-very-secret"}
		return mcpReply{}, e
	})
	c := startMCP(t, leak, boom, refuse)
	secretToken = c.token
	if _, e := c.s.SaveConnection(ConnectionInput{Name: "A", BaseURL: "https://relay.example.com/v1", Model: "m", Key: "sk-very-secret"}); e != nil {
		t.Fatal(e)
	}
	clean := func(what, text string) {
		for _, bad := range []string{"relay.example", "cdn.example", "203.0.113", "sk-very-secret", c.token, "sig=1"} {
			if strings.Contains(text, bad) {
				t.Errorf("%s: %q is in %s", what, bad, text)
			}
		}
	}
	data, content, failed := c.call("leak", `{}`)
	// The tool's own content blocks are passed on as they are (image base64).
	if failed || len(content) != 2 || content[0].(map[string]any)["data"] != "sk-very-secret" {
		t.Fatalf("content %v", content)
	}
	b, _ := json.Marshal([]any{data, content[1]})
	clean("leak", string(b))
	for _, name := range []string{"boom", "refuse"} {
		data, content, failed = c.call(name, `{}`)
		if !failed || data["code"] == "" || len(content) != 1 {
			t.Fatalf("%s: %v %v", name, data, content)
		}
		b, _ = json.Marshal([]any{data, content})
		clean(name, string(b))
	}
	if data["code"] != "file_exists" || data["details"] == nil {
		t.Fatalf("refuse: %v", data)
	}
	// An argument never reaches the log.
	c.call("workbench_status", `{"prompt-in-an-argument":"a cat in the rain"}`)
	page, e := c.s.ListLogs("", "mcp", "", 0, 50)
	if e != nil || page.Total != 4 {
		t.Fatalf("logs %+v, %v", page, e)
	}
	var lines []string
	for _, l := range page.Items {
		lines = append(lines, l.Level+"|"+l.RelatedID+"|"+l.Message)
		clean("log", l.Message)
	}
	all := strings.Join(lines, "\n")
	for _, want := range []string{"info|batch-1|", "leak", "ok", "batch-1", "warn||", "boom", "internal", "refuse", "file_exists", "workbench_status", "invalid_argument", "毫秒"} {
		if !strings.Contains(all, want) {
			t.Errorf("%q is not in the log:\n%s", want, all)
		}
	}
	for _, bad := range []string{"prompt-in-an-argument", "a cat"} {
		if strings.Contains(all, bad) {
			t.Errorf("%q is in the log:\n%s", bad, all)
		}
	}
}

func TestMCPWorkbenchStatusAndImageServices(t *testing.T) {
	c := startMCP(t)
	gateway := httptest.NewServer(http.NotFoundHandler())
	defer gateway.Close()
	status, _, failed := c.call("workbench_status", `{}`)
	if failed || status["ready"] != false || status["notReadyReason"] == "" || status["appVersion"] != AppVersion || status["activeImages"] != float64(0) {
		t.Fatalf("empty status %v", status)
	}
	list, _, _ := c.call("list_image_services", `{}`)
	if services, ok := list["services"].([]any); !ok || len(services) != 0 {
		t.Fatalf("empty list %v", list)
	}

	save := func(in ConnectionInput) Connection {
		v, e := c.s.SaveConnection(in)
		if e != nil {
			t.Fatal(e)
		}
		return v
	}
	noKey := save(ConnectionInput{Name: "no key", BaseURL: gateway.URL + "/v1", Model: "m0"})
	save(ConnectionInput{Name: "language", Kind: "llm", BaseURL: gateway.URL + "/v1", Model: "l", Key: "sk-llm"})
	a := save(ConnectionInput{Name: "A", BaseURL: gateway.URL + "/v1", Model: "model-a", Key: "sk-a"})
	b := save(ConnectionInput{Name: "B", BaseURL: gateway.URL + "/v1", Model: "model-b", Key: "sk-b"})
	d := save(ConnectionInput{Name: "C", BaseURL: gateway.URL + "/v1", Model: "model-c", Key: "sk-c"})
	folder := t.TempDir()
	if e := c.s.AddMCPFolder(folder); e != nil {
		t.Fatal(e)
	}
	for _, task := range []Task{{ID: "q", Status: "queued"}, {ID: "r", Status: "running", Origin: originMCP}, {ID: "s", Status: "succeeded"}} {
		if e := c.s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}

	status, _, _ = c.call("workbench_status", `{}`)
	folders, _ := status["allowedFolders"].([]any)
	limits, _ := status["limits"].(map[string]any)
	if status["ready"] != true || status["notReadyReason"] != "" || status["activeImages"] != float64(2) || len(folders) != 1 || len(status) != 6 {
		t.Fatalf("status %v", status)
	}
	want := map[string]float64{"maxImagesPerRequest": 4, "dailyLimit": 20, "usedToday": 1, "maxReferences": 4, "maxImageBytes": 33554432}
	if len(limits) != len(want) {
		t.Fatalf("limits %v", limits)
	}
	for k, v := range want {
		if limits[k] != v {
			t.Errorf("limits.%s = %v, want %v", k, limits[k], v)
		}
	}

	// The default follows the pro mode: the draft's service, else the primary
	// gateway, else the first that can be used.
	chosen := func() string {
		c.t.Helper()
		list, _, failed := c.call("list_image_services", `{}`)
		if failed || len(list) != 3 {
			t.Fatalf("list %v", list)
		}
		ids, marked := []string{}, []string{}
		for _, raw := range list["services"].([]any) {
			v := raw.(map[string]any)
			if len(v) != 4 || v["name"] == "" || v["defaultModel"] == "" {
				t.Fatalf("service %v", v)
			}
			ids = append(ids, v["id"].(string))
			if v["isDefault"] == true {
				marked = append(marked, v["id"].(string))
			}
		}
		if len(ids) != 3 || slices.Contains(ids, noKey.ID) || len(marked) != 1 {
			t.Fatalf("services %v, default %v", ids, marked)
		}
		c.s.mu.Lock()
		defer c.s.mu.Unlock()
		if got, ok := c.s.mcpDefaultServiceLocked(); !ok || got.ID != marked[0] {
			t.Fatalf("mcpDefaultServiceLocked = %v %v, list marks %v", got.ID, ok, marked[0])
		}
		return marked[0]
	}
	first := chosen()
	ordered, _ := c.s.ListConnections()
	for _, x := range ordered {
		if x.Kind == "image" && x.HasKey {
			if x.ID != first {
				t.Fatalf("without a choice the default is %s, want the first, %s", first, x.ID)
			}
			break
		}
	}
	others := slices.DeleteFunc([]string{a.ID, b.ID, d.ID}, func(id string) bool { return id == first })
	if e := c.s.SetGatewaySettings(GatewaySettings{PrimaryID: others[0]}); e != nil {
		t.Fatal(e)
	}
	if got := chosen(); got != others[0] {
		t.Fatalf("primary: %s", got)
	}
	if e := c.s.SetDraft(GenerateInput{ConnectionID: others[1]}); e != nil {
		t.Fatal(e)
	}
	if got := chosen(); got != others[1] {
		t.Fatalf("draft: %s", got)
	}
	// A draft pointing at a service that cannot be used does not count.
	if e := c.s.SetDraft(GenerateInput{ConnectionID: noKey.ID}); e != nil {
		t.Fatal(e)
	}
	if got := chosen(); got != others[0] {
		t.Fatalf("unusable draft: %s", got)
	}
	list, _, _ = c.call("list_image_services", `{}`)
	text, _ := json.Marshal(list)
	for _, bad := range []string{gateway.URL, "sk-", "baseURL", "credential"} {
		if strings.Contains(string(text), bad) {
			t.Errorf("%q is in %s", bad, text)
		}
	}
	if len(list["sizes"].([]any)) != 6 || len(list["qualities"].([]any)) != 4 {
		t.Errorf("sizes %v, qualities %v", list["sizes"], list["qualities"])
	}
}

func TestMCPServerUsesTheCurrentService(t *testing.T) {
	c := startMCP(t)
	other := newMCPService(t)
	if e := other.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	if e := other.SetMCPPort(c.port); e != nil {
		t.Fatal(e)
	}
	// The program's Service is replaced (first start): the next request uses it,
	// and with it its token.
	var mu sync.Mutex
	current := c.s
	m := NewMCPServer(func() *Service { mu.Lock(); defer mu.Unlock(); return current })
	c.m.Stop()
	m.Sync()
	defer m.Stop()
	mu.Lock()
	current = other
	mu.Unlock()
	if a := c.post(mcpPing, nil); a.status != 401 {
		t.Fatalf("old service's token: %d", a.status)
	}
	c.token, _ = other.MCPToken()
	if a := c.post(mcpPing, nil); a.status != 200 {
		t.Fatalf("new service's token: %d", a.status)
	}
}
