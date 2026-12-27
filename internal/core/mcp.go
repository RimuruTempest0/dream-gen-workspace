package core

// 外部工具连接 (0.9.17): an MCP server inside the running program, so that a coding
// tool on this computer can make images through the same Service as the interface.
// This file holds what every part of it shares: the tool registry, the error
// format, argument decoding, the records that make a request repeatable without
// a second charge, and the scrubber no answer leaves without.
//
//	mcp_settings.go  switch, port, token, folders, limits, images used today
//	mcp_server.go    HTTP, JSON-RPC, life cycle, the log line of each call
//	mcp_services.go  workbench_status, list_image_services, the default image service
//	mcp_files.go     import_references, view_image, export_images
//	mcp_tasks.go     generate_images, get_batch, cancel_batch, retry_image, list_recent_batches
//	mcp_confirm.go   每次生成前在软件里确认: requests waiting for the user

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/url"
	"regexp"
	"sort"
	"strings"

	"imageworkbench/internal/i18n"
)

// originMCP marks the tasks and assets an external tool asked for (Task.Origin,
// Asset.Origin). It is set inside the program only and kept by every retry.
const originMCP = "mcp"

// mcpTool is one tool of the server. run works on the Service that is current
// when the call arrives, and never holds Service.mu while it waits, decodes an
// image or touches a file outside the data folder.
type mcpTool struct {
	name, description string
	schema            map[string]any
	// readOnly and openWorld are the MCP annotations of those names.
	readOnly, openWorld bool
	// destructive is destructiveHint: it can replace a file or drop waiting work.
	destructive bool
	run         func(ctx context.Context, s *Service, args json.RawMessage) (mcpReply, error)
}

// mcpReply is a tool's answer: data goes out as structuredContent and as one JSON
// text; content holds blocks that come before that text (an image). batchID is
// for the log line only.
type mcpReply struct {
	data    any
	content []any
	batchID string
}

func mcpTools() []mcpTool {
	out := []mcpTool{}
	out = append(out, mcpServiceTools()...)
	out = append(out, mcpFileTools()...)
	return append(out, mcpTaskTools()...)
}

// The stable error codes. They never change with the interface language.
const (
	mcpNotReady         = "not_ready"
	mcpInvalidArgument  = "invalid_argument"
	mcpPathNotAllowed   = "path_not_allowed"
	mcpFileExists       = "file_exists"
	mcpUnsupportedImage = "unsupported_image"
	mcpNotFound         = "not_found"
	mcpRequestLimit     = "request_limit"
	mcpDailyLimit       = "daily_limit"
	mcpRequestConflict  = "request_id_conflict"
	mcpNotRetryable     = "not_retryable"
	mcpContentRefused   = "content_refused"
	mcpUpstreamError    = "upstream_error"
	mcpInternal         = "internal"
)

// mcpNextStep is the message key of what to do about each code.
var mcpNextStep = map[string]string{
	mcpNotReady:         "mcp.next.notReady",
	mcpInvalidArgument:  "mcp.next.invalidArgument",
	mcpPathNotAllowed:   "mcp.next.pathNotAllowed",
	mcpFileExists:       "mcp.next.fileExists",
	mcpUnsupportedImage: "mcp.next.unsupportedImage",
	mcpNotFound:         "mcp.next.notFound",
	mcpRequestLimit:     "mcp.next.requestLimit",
	mcpDailyLimit:       "mcp.next.dailyLimit",
	mcpRequestConflict:  "mcp.next.requestConflict",
	mcpNotRetryable:     "mcp.next.notRetryable",
	mcpContentRefused:   "mcp.next.contentRefused",
	mcpUpstreamError:    "mcp.next.upstreamError",
	mcpInternal:         "mcp.next.internal",
	mcpDeclined:         "mcpConfirm.nextDeclined",
}

// mcpError is the error format of every tool. Details is optional structured
// information (the files that already exist, for example).
type mcpError struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
	NextStep  string `json:"nextStep"`
	Details   any    `json:"details,omitempty"`
}

func (e *mcpError) Error() string { return e.Message }

// mcpFail is an error with a stable code; message is finished text in the
// interface language (s.msg with a literal key, so the catalog test sees it).
func (s *Service) mcpFail(code, message string) *mcpError {
	return &mcpError{Code: code, Message: message, Retryable: code == mcpUpstreamError, NextStep: s.msg(mcpNextStep[code])}
}

// mcpErrorOf is any error in the error format; one without a code is "internal".
func (s *Service) mcpErrorOf(e error) *mcpError {
	var known *mcpError
	if errors.As(e, &known) {
		return known
	}
	return s.mcpFail(mcpInternal, s.errText(e))
}

// decodeMCPArgs reads a tool's arguments strictly: an unknown field, a wrong type
// or trailing data is invalid_argument and names the argument.
func decodeMCPArgs(s *Service, args json.RawMessage, into any) error {
	if len(bytes.TrimSpace(args)) == 0 || string(bytes.TrimSpace(args)) == "null" {
		args = json.RawMessage(`{}`)
	}
	d := json.NewDecoder(bytes.NewReader(args))
	d.DisallowUnknownFields()
	e := d.Decode(into)
	if e == nil {
		if _, e = d.Token(); e == io.EOF {
			return nil
		}
		return s.mcpFail(mcpInvalidArgument, s.msg("mcp.args.invalid"))
	}
	var wrong *json.UnmarshalTypeError
	if errors.As(e, &wrong) && wrong.Field != "" {
		return s.mcpFail(mcpInvalidArgument, s.msg("mcp.args.type", "name", wrong.Field))
	}
	if name, ok := strings.CutPrefix(e.Error(), "json: unknown field "); ok {
		return s.mcpFail(mcpInvalidArgument, s.msg("mcp.args.unknown", "name", strings.Trim(name, `"`)))
	}
	return s.mcpFail(mcpInvalidArgument, s.msg("mcp.args.invalid"))
}

// ---- records -----------------------------------------------------------------

// storeRecord is an object saved in the same transaction as the tasks of a
// submission (Store.Submit).
type storeRecord struct {
	kind, id string
	value    any
}

const (
	mcpRequestKind = "mcp_request" // id: the caller's requestID
	mcpBatchKind   = "mcp_batch"   // id: the batch ID
)

// mcpRequest remembers what a requestID was used for. It is saved together with
// the tasks, so after a crash there are either both or neither and the same
// request never pays twice.
type mcpRequest struct {
	// Fingerprint covers the tool and every argument that changes the result.
	Fingerprint string `json:"fingerprint"`
	BatchID     string `json:"batchID"`
	// TaskID and Charged answer a repeated retry_image.
	TaskID    string `json:"taskID,omitempty"`
	Charged   bool   `json:"charged,omitempty"`
	CreatedAt string `json:"createdAt"`
}

// mcpBatch lists the images of a batch as they were asked for. Automatic
// attempts are not in it: they are found through AutoRetriedAs/PolicyRetriedAs.
// Only batches with this record can be read, cancelled or retried by a tool.
type mcpBatch struct {
	ID        string          `json:"id"`
	Images    []mcpBatchImage `json:"images"`
	CreatedAt string          `json:"createdAt"`
}
type mcpBatchImage struct {
	TaskID      string `json:"taskID"`
	PromptIndex int    `json:"promptIndex"`
}

// ---- what no answer may contain ------------------------------------------------

var (
	mcpAnyURL     = regexp.MustCompile(`(?i)\b[a-z][a-z0-9+.-]*://[^\s"'<>，。；、（）]+`)
	mcpLookupHost = regexp.MustCompile(`(?i)(\blookup\s+)[^\s:]+`)
	mcpAddress    = regexp.MustCompile(`\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b|\[[0-9a-fA-F:.%]+\]:\d+\b`)
	mcpHostPort   = regexp.MustCompile(`(?i)\b(?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*:\d+\b`)
	// Go's x509 errors name the host asked for and those of the certificate.
	mcpCertHosts = regexp.MustCompile(`(?i)(certificate is (?:not )?valid for )[^\n]*`)
)

// mcpScrubber hides keys, the token and the addresses of the services.
type mcpScrubber struct {
	secrets []string
	short   []string         // saved keys so short that they are also ordinary words
	hosts   []*regexp.Regexp // in any case: addresses are saved as they were typed
	certs   bool             // hide the hosts a certificate error lists, too
	numbers bool             // hide the IP addresses with a port, too (hideNumbers)
	lang    string
}

// certificateNames matches the hosts Go lists in an x509 name error, and no
// more of the sentence around it (mcpCertHosts takes the rest of the line).
var certificateNames = regexp.MustCompile(`(certificate is (?:not )?valid for )(?:any names|[*\w-]+(?:\.[\w-]+)*)(?:, (?:not |but wanted to match )?[*\w-]+(?:\.[\w-]+)*)*`)

// finds says whether known would change anything in b.
func (c mcpScrubber) finds(b []byte) bool {
	for _, v := range c.hosts {
		if v.Match(b) {
			return true
		}
	}
	return c.certs && certificateNames.Match(b) || c.numbers && mcpAddress.Match(b)
}

// mcpScrubberLocked also hides the addresses given: those of tasks whose service
// was deleted or moved since.
func (s *Service) mcpScrubberLocked(addresses ...string) mcpScrubber {
	return newMCPScrubber(s.store, s.Language(), addresses...)
}

func newMCPScrubber(st *Store, lang string, addresses ...string) mcpScrubber {
	c := mcpScrubber{lang: lang}
	for _, v := range st.savedSecrets() {
		// Anything shorter is no key, and hiding it would garble every answer. A
		// short one ("test") is also part of paths and prompts: it is hidden only in
		// error text, the only place where a service can quote it.
		switch {
		case len(v) >= 8:
			c.secrets = append(c.secrets, v)
		case len(v) > 3:
			c.short = append(c.short, v)
		}
	}
	connections, _ := List[Connection](st, "connection")
	for _, x := range connections {
		addresses = append(addresses, x.BaseURL)
	}
	c.hosts = addressPatterns(addresses)
	return c
}

// addressPatterns matches each address, its host with the port and its host, in
// any case.
func addressPatterns(addresses []string) []*regexp.Regexp {
	hosts := []string{}
	seen := map[string]bool{}
	add := func(v string) {
		if v != "" && !seen[v] {
			seen[v] = true
			hosts = append(hosts, v)
		}
	}
	for _, address := range addresses {
		add(strings.TrimRight(address, "/"))
		if u, e := url.Parse(address); e == nil {
			if strings.ContainsAny(u.Host, ".:") {
				add(u.Host)
			}
			// "localhost" and "127.0.0.1" alone say nothing and are this server's own.
			if h := u.Hostname(); strings.Contains(h, ".") && h != "127.0.0.1" {
				add(h)
			}
		}
	}
	// The longest first, or a host would be cut out of the middle of an address.
	sort.Slice(hosts, func(i, j int) bool { return len(hosts[i]) > len(hosts[j]) })
	patterns := make([]*regexp.Regexp, 0, len(hosts))
	for _, v := range hosts {
		patterns = append(patterns, regexp.MustCompile(`(?i)`+regexp.QuoteMeta(v)))
	}
	return patterns
}

// dialledBefore matches what stands before an address in Go's network errors
// ("dial tcp A", "read tcp A->B", "lookup host on A"): an address found there is
// one the program connected to, not one a person wrote.
var dialledBefore = regexp.MustCompile(`(?:\b(?:dial|read|write) (?:tcp|udp)[46]? (?:\S+->)?|\blookup \S+ on )$`)

// hideNumbers hides the IP addresses with a port in text, but this computer's
// own. Without report, text may be a person's own writing, which keeps every
// address but a dialled one.
func (c mcpScrubber) hideNumbers(text string, report bool) string {
	found := mcpAddress.FindAllStringIndex(text, -1)
	// From the last, so that the places before stay where they were found.
	for i := len(found) - 1; i >= 0; i-- {
		from, to := found[i][0], found[i][1]
		host, _, e := net.SplitHostPort(text[from:to])
		if e != nil || net.ParseIP(host).IsLoopback() || !report && !dialledBefore.MatchString(text[:from]) {
			continue
		}
		text = text[:from] + i18n.T(c.lang, "log.addressHidden") + text[to:]
	}
	return text
}

// known hides the saved secrets and the services' own addresses; it is safe on
// any text (a prompt, a path). With numbers it is for what the program writes: a
// failure, a log line, a file.
func (c mcpScrubber) known(text string) string { return c.hide(text, true) }

// hide is known, of a text that report says is no person's own writing.
func (c mcpScrubber) hide(text string, report bool) string {
	for _, v := range c.secrets {
		text = strings.ReplaceAll(text, v, i18n.T(c.lang, "log.hidden"))
	}
	for _, v := range c.hosts {
		text = v.ReplaceAllLiteralString(text, i18n.T(c.lang, "log.addressHidden"))
	}
	if c.certs {
		text = certificateNames.ReplaceAllString(text, "${1}"+i18n.T(c.lang, "log.addressHidden"))
	}
	if c.numbers {
		text = c.hideNumbers(text, report)
	}
	return text
}

// message is for error text, which may quote any upstream address: every URL,
// looked-up host and IP address goes.
func (c mcpScrubber) message(text string) string {
	hidden := i18n.T(c.lang, "log.addressHidden")
	text = c.known(text)
	for _, v := range c.short {
		text = strings.ReplaceAll(text, v, i18n.T(c.lang, "log.hidden"))
	}
	text = mcpAnyURL.ReplaceAllString(text, hidden)
	text = mcpLookupHost.ReplaceAllString(text, "${1}"+hidden)
	text = mcpCertHosts.ReplaceAllString(text, "${1}"+hidden)
	text = mcpAddress.ReplaceAllString(text, hidden)
	text = mcpHostPort.ReplaceAllString(text, hidden)
	return redactText(text, nil, c.lang)
}

// failureFields are the names, in the program's records, of what says how
// something failed: the program writes these, so every address in them is its own.
var failureFields = map[string]bool{
	"error": true, "errors": true, "message": true, "reason": true, "detail": true, "details": true,
	"networkError": true, "llmReconnectError": true, "errorNote": true, "failReason": true, "lineNote": true,
	"stopReason": true, "routeReason": true, "notReadyReason": true, "blocked": true,
	"problem": true, "problems": true, "sampleProblems": true, "checkProblem": true, "checkErrors": true,
	"lastUnknown": true, "unknown": true,
}

// value is v as plain JSON values with known applied to every string: the last
// step before an answer is sent.
func (c mcpScrubber) value(v any) (any, error) {
	b, e := json.Marshal(v)
	if e != nil {
		return nil, e
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	var plain any
	if e = d.Decode(&plain); e != nil {
		return nil, e
	}
	return c.walk(plain, false), nil
}

func (c mcpScrubber) walk(v any, report bool) any {
	switch x := v.(type) {
	case string:
		return c.hide(x, report)
	case []any:
		for i := range x {
			x[i] = c.walk(x[i], report)
		}
	case map[string]any:
		for k := range x {
			x[k] = c.walk(x[k], failureFields[k])
		}
	}
	return v
}
