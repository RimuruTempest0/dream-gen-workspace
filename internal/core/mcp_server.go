package core

// The HTTP side of the 外部工具连接 (see mcp.go): MCP Streamable HTTP on
// 127.0.0.1, POST /mcp only, every answer one JSON object (no stream, no
// session). The protocol versions are the Streamable HTTP ones that open with
// initialize (modelcontextprotocol.io/specification). 2026-07-28 dropped that
// handshake and is not served: its version header gets a plain 400, without a
// JSON-RPC error of that revision, so a client that knows both falls back to
// initialize.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// mcpProtocolVersions are the versions served, the latest first. A request
// without the MCP-Protocol-Version header is taken as it comes.
var mcpProtocolVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26"}

const (
	mcpMaxBody = 1 << 20
	// mcpStopWait is how long closing the port waits for the calls in progress.
	mcpStopWait = 5 * time.Second
	// mcpFlushWait is how long the written answers have to leave afterwards.
	mcpFlushWait = 500 * time.Millisecond
	// mcpProbeWait is how long the port is asked whether another program answers.
	mcpProbeWait = 200 * time.Millisecond
	// mcpWriteTimeout covers get_batch's longest wait (50 s) and the work after it.
	mcpWriteTimeout = 3 * time.Minute
)

// The states of MCPSettings.State.
const (
	mcpStateOff       = "off"
	mcpStateRunning   = "running"
	mcpStatePortInUse = "portInUse"
	mcpStateError     = "error"
)

// The JSON-RPC error codes.
const (
	rpcParseError     = -32700
	rpcInvalidRequest = -32600
	rpcMethodNotFound = -32601
	rpcInvalidParams  = -32602
)

// MCPServer is the local server of the 外部工具连接 (see mcp.go). It asks current for
// the Service on every request: the first start replaces the program's Service.
// A nil MCPServer does nothing.
type MCPServer struct {
	current func() *Service
	tools   func() []mcpTool
	// mu guards the fields below. A request never takes it, so closing the port
	// may wait for the requests while holding it. Service.mu is taken after it.
	mu  sync.Mutex
	run *mcpRun
	// failed is why failedPort could not be opened.
	failed     error
	failedPort int
}

// mcpRun is one open port.
type mcpRun struct {
	port     int
	listener net.Listener
	server   *http.Server
	// cancel ends the context of every call in progress.
	cancel context.CancelFunc
	mu     sync.Mutex
	closed bool
	calls  sync.WaitGroup
}

func NewMCPServer(current func() *Service) *MCPServer {
	return &MCPServer{current: current, tools: mcpTools}
}

// Sync makes the server match the saved settings: it starts, stops or moves to
// another port. Call it after every change of the settings or the data folder.
// A port that is taken is reported (Settings) and tried again by the next Sync;
// no other port is ever used.
func (m *MCPServer) Sync() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	port, wanted := m.current().mcpListening()
	if wanted && m.run != nil && m.run.port == port {
		return
	}
	m.closeLocked()
	m.failed = nil
	if !wanted {
		return
	}
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	// Windows lets a program take 127.0.0.1:port from one that listens on every
	// address, so an answer on the port also means it is taken.
	if c, e := net.DialTimeout("tcp4", address, mcpProbeWait); e == nil {
		_ = c.Close()
		m.failed, m.failedPort = syscall.EADDRINUSE, port
		return
	}
	listener, e := net.Listen("tcp4", address)
	if e != nil {
		m.failed, m.failedPort = e, port
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	run := &mcpRun{port: port, listener: listener, cancel: cancel}
	run.server = &http.Server{
		Handler:           m.handler(run),
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      mcpWriteTimeout,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
	}
	m.run = run
	go func() {
		e := run.server.Serve(listener)
		if errors.Is(e, http.ErrServerClosed) {
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.run == run {
			m.closeLocked()
			m.failed, m.failedPort = e, port
		}
	}()
}

// Stop closes the port and waits for the calls in progress. Call it before the
// Service is closed. A later Sync opens the port again.
func (m *MCPServer) Stop() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closeLocked()
	m.failed = nil
}

// closeLocked refuses new requests, cancels the calls in progress (a waiting
// get_batch answers at once), waits for them at most mcpStopWait and closes.
func (m *MCPServer) closeLocked() {
	run := m.run
	if run == nil {
		return
	}
	m.run = nil
	run.mu.Lock()
	run.closed = true
	run.mu.Unlock()
	run.cancel()
	// Here, not only in Shutdown: Serve may not have started yet.
	_ = run.listener.Close()
	finished := make(chan struct{})
	go func() {
		run.calls.Wait()
		close(finished)
	}()
	select {
	case <-finished:
	case <-time.After(mcpStopWait):
	}
	// Shutdown lets the last answers out; a connection that never sent anything
	// would hold it for seconds, hence the short limit.
	ctx, done := context.WithTimeout(context.Background(), mcpFlushWait)
	defer done()
	_ = run.server.Shutdown(ctx)
	_ = run.server.Close()
}

// Settings is the saved settings with the server's state.
func (m *MCPServer) Settings() (MCPSettings, error) {
	if m == nil {
		return MCPSettings{State: mcpStateOff, Folders: []string{}}, nil
	}
	s := m.current()
	v, e := s.MCPSettings()
	if e != nil || !v.Available || !v.Enabled {
		return v, e
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case m.run != nil:
		v.State = mcpStateRunning
	case m.failed != nil && mcpPortTaken(m.failed):
		v.State, v.Error = mcpStatePortInUse, s.msg("mcpServer.portInUse", "port", m.failedPort)
	case m.failed != nil:
		s.mu.Lock()
		reason := s.mcpScrubberLocked().message(m.failed.Error())
		s.mu.Unlock()
		v.State, v.Error = mcpStateError, s.msg("mcpServer.listenFailed", "port", m.failedPort, "error", reason)
	}
	return v, nil
}

// mcpPortTaken: in use (10048, WSAEADDRINUSE), or held exclusively or reserved
// by Windows (10013, WSAEACCES).
func mcpPortTaken(e error) bool {
	var n syscall.Errno
	return errors.Is(e, syscall.EADDRINUSE) || errors.As(e, &n) && (n == 10048 || n == 10013)
}

// mcpListening is the saved port and whether it should be open.
func (s *Service) mcpListening() (int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.store == nil { // a restore that could not reopen the data folder
		return 0, false
	}
	p := s.mcpPreferencesLocked()
	return p.Port, p.Enabled && s.mcpAvailableLocked()
}

// ---- one request ---------------------------------------------------------------

func (m *MCPServer) handler(run *mcpRun) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		run.mu.Lock()
		closed := run.closed
		if !closed {
			run.calls.Add(1)
		}
		run.mu.Unlock()
		if closed {
			http.Error(w, "closing", http.StatusServiceUnavailable)
			return
		}
		defer run.calls.Done()
		m.serve(run.port, w, r)
	})
}

// mcpAuthorized compares hashes, so neither the content nor the length of the
// token shows in the time taken. It is read for every request: a regenerated
// token stops the old one at once. No token, no access.
func mcpAuthorized(s *Service, header string) bool {
	token, e := s.MCPToken()
	if e != nil || token == "" {
		return false
	}
	got, want := sha256.Sum256([]byte(header)), sha256.Sum256([]byte("Bearer "+token))
	return subtle.ConstantTimeCompare(got[:], want[:]) == 1
}

func (m *MCPServer) serve(port int, w http.ResponseWriter, r *http.Request) {
	s := m.current()
	// The licence can change while the port is open (customer.dat).
	s.mu.Lock()
	available := s.mcpAvailableLocked()
	s.mu.Unlock()
	if !available {
		http.NotFound(w, r)
		return
	}
	// Host and Origin keep web pages (DNS rebinding included) out.
	if p := strconv.Itoa(port); r.Host != "127.0.0.1:"+p && r.Host != "localhost:"+p {
		http.Error(w, "host not allowed", http.StatusForbidden)
		return
	}
	if _, sent := r.Header["Origin"]; sent {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	if !mcpAuthorized(s, r.Header.Get("Authorization")) {
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if r.URL.Path != "/mcp" {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	body, e := io.ReadAll(http.MaxBytesReader(w, r.Body, mcpMaxBody))
	if e != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(e, &tooLarge) {
			http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "request not read", http.StatusBadRequest)
		}
		return
	}
	body = bytes.TrimSpace(body)
	if !json.Valid(body) {
		writeRPCError(w, http.StatusBadRequest, nil, rpcParseError, "parse error")
		return
	}
	var message struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params"`
		Result  json.RawMessage `json:"result"`
		Error   json.RawMessage `json:"error"`
	}
	// A batch (an array) is not part of Streamable HTTP since 2025-06-18.
	if body[0] != '{' || json.Unmarshal(body, &message) != nil {
		writeRPCError(w, http.StatusBadRequest, nil, rpcInvalidRequest, "one JSON-RPC message per request")
		return
	}
	response := message.Method == "" && (message.Result != nil || message.Error != nil)
	validID := message.ID == nil || message.ID[0] == '"' || message.ID[0] == '-' || message.ID[0] >= '0' && message.ID[0] <= '9'
	if message.JSONRPC != "2.0" || !response && (message.Method == "" || !validID) {
		writeRPCError(w, http.StatusBadRequest, nil, rpcInvalidRequest, "invalid request")
		return
	}
	// initialize negotiates in its body; every later message names the version.
	if v := r.Header.Get("MCP-Protocol-Version"); v != "" && message.Method != "initialize" && !slices.Contains(mcpProtocolVersions, v) {
		http.Error(w, "unsupported MCP-Protocol-Version; supported: "+strings.Join(mcpProtocolVersions, ", "), http.StatusBadRequest)
		return
	}
	// Notifications and responses get no answer.
	if response || message.ID == nil {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	switch message.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		if !mcpObject(message.Params, &p) {
			writeRPCError(w, http.StatusOK, message.ID, rpcInvalidParams, "invalid params")
			return
		}
		version := mcpProtocolVersions[0]
		if slices.Contains(mcpProtocolVersions, p.ProtocolVersion) {
			version = p.ProtocolVersion
		}
		writeRPCResult(w, message.ID, map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "image-workbench", "version": AppVersion},
		})
	case "ping":
		writeRPCResult(w, message.ID, map[string]any{})
	case "tools/list":
		tools := []any{}
		for _, t := range m.tools() {
			tools = append(tools, map[string]any{
				"name": t.name, "description": t.description, "inputSchema": t.schema,
				"annotations": map[string]any{"readOnlyHint": t.readOnly, "destructiveHint": t.destructive, "openWorldHint": t.openWorld},
			})
		}
		writeRPCResult(w, message.ID, map[string]any{"tools": tools})
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		valid := mcpObject(message.Params, &p) && (p.Arguments == nil || p.Arguments[0] == '{' || string(p.Arguments) == "null")
		if !valid {
			writeRPCError(w, http.StatusOK, message.ID, rpcInvalidParams, "invalid params")
			return
		}
		tools := m.tools()
		i := slices.IndexFunc(tools, func(t mcpTool) bool { return t.name == p.Name })
		if i < 0 {
			writeRPCError(w, http.StatusOK, message.ID, rpcInvalidParams, "unknown tool")
			return
		}
		writeRPCResult(w, message.ID, s.mcpCall(r.Context(), tools[i], p.Arguments))
	default:
		writeRPCError(w, http.StatusOK, message.ID, rpcMethodNotFound, "method not found")
	}
}

// mcpObject reads params, which must be a JSON object.
func mcpObject(params json.RawMessage, into any) bool {
	return len(params) > 0 && params[0] == '{' && json.Unmarshal(params, into) == nil
}

func writeRPCResult(w http.ResponseWriter, id json.RawMessage, result any) {
	writeRPC(w, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

func writeRPCError(w http.ResponseWriter, status int, id json.RawMessage, code int, message string) {
	writeRPC(w, status, map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": message}})
}

func writeRPC(w http.ResponseWriter, status int, answer any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(answer)
}

// ---- tools/call ----------------------------------------------------------------

// mcpCall runs a tool, writes the log line and returns the CallToolResult.
func (s *Service) mcpCall(ctx context.Context, tool mcpTool, args json.RawMessage) map[string]any {
	started := time.Now()
	reply, failure := s.mcpRun(ctx, tool, args)
	result, code := s.mcpResult(reply, failure)
	s.mcpLogCall(tool.name, code, reply.batchID, time.Since(started))
	return result
}

// mcpRun turns a panic in a tool into "internal"; its text is not passed on.
func (s *Service) mcpRun(ctx context.Context, tool mcpTool, args json.RawMessage) (reply mcpReply, failure error) {
	defer func() {
		if recover() != nil {
			reply, failure = mcpReply{}, s.mcpFail(mcpInternal, s.msg("mcpServer.toolCrashed"))
		}
	}()
	return tool.run(ctx, s, args)
}

// mcpResult is the CallToolResult and the code for the log ("ok" or the error's).
// Everything but the data of an image goes through the scrubber.
func (s *Service) mcpResult(reply mcpReply, failure error) (map[string]any, string) {
	s.mu.Lock()
	scrub := s.mcpScrubberLocked()
	s.mu.Unlock()
	code, data, content := "ok", reply.data, []any{}
	for _, block := range reply.content {
		if b, ok := block.(map[string]any); ok && b["type"] == "text" {
			block, _ = scrub.value(b)
		}
		content = append(content, block)
	}
	fail := func(e error) {
		known := *s.mcpErrorOf(e)
		known.Message = scrub.message(known.Message)
		code, data, content = known.Code, known, []any{}
	}
	if failure != nil {
		fail(failure)
	}
	plain, e := scrub.value(data)
	if e != nil {
		fail(e)
		plain, _ = scrub.value(data)
	}
	if plain == nil {
		plain = map[string]any{}
	}
	text, _ := json.Marshal(plain)
	return map[string]any{
		"content":           append(content, map[string]any{"type": "text", "text": string(text)}),
		"structuredContent": plain,
		"isError":           code != "ok",
	}, code
}

// mcpLogCall records the tool, the result, the batch and the time taken; never
// the arguments, a path or the token.
func (s *Service) mcpLogCall(tool, code, batch string, took time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	level := "info"
	if code != "ok" {
		level = "warn"
	}
	text := s.msg("mcpServer.log.call", "tool", tool, "result", code, "ms", took.Milliseconds())
	if batch != "" {
		text += s.msg("log.sep") + s.msg("mcpServer.log.batch", "batch", batch)
	}
	_ = s.store.appendLog(level, "mcp", batch, text)
}
