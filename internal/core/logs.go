package core

import (
	"encoding/json"
	"fmt"
	"imageworkbench/internal/i18n"
	"net/url"
	"regexp"
	"strings"
)

const maxLogEntries = 5000

type LogEntry struct {
	ID        int64  `json:"id"`
	Time      string `json:"time"`
	Level     string `json:"level"`
	Source    string `json:"source"`
	RelatedID string `json:"relatedID"`
	Message   string `json:"message"`
}
type LogPage struct {
	Items []LogEntry `json:"items"`
	Total int        `json:"total"`
}

var logAuthPattern = regexp.MustCompile(`(?i)(bearer\s+|(?:x-api-key|api[_ -]?key|authorization|token|secret)\s*[=:]\s*["']?)[^\s,;"']+`)
var logURLPattern = regexp.MustCompile(`https?://[^\s"<>]+`)

func (st *Store) safeLogText(text string) string {
	// Compare with saved secrets before persisting. No raw request/response bodies
	// or credential configuration is sent to the log writer.
	lang := st.language()
	return truncateLogText(st.providerAddresses(lang).known(redactText(text, st.savedSecrets(), lang)))
}

// providerAddresses hides the addresses of the licence's lines (image, language
// model and video) in the hosted edition, whose customer is shown no service of
// the provider's: in what is written to the log, and in what is read from it,
// which may have been written by an older version. In the other editions the
// addresses are the person's own and help them: it then changes nothing. A
// hosted licence has these lines in any of its states, and they are gone with
// its file (releaseHostedLocked).
func (st *Store) providerAddresses(lang string) mcpScrubber {
	c := mcpScrubber{lang: lang}
	if productLine == "" {
		return c
	}
	addresses := []string{}
	connections, _ := List[Connection](st, "connection")
	for _, x := range connections {
		if x.Managed != "" {
			addresses = append(addresses, x.BaseURL)
		}
	}
	c.hosts = addressPatterns(addresses)
	// A certificate error names the hosts of the certificate, and a connection
	// error the number it dialled: the provider's too.
	c.certs = len(c.hosts) > 0
	c.numbers = c.certs
	return c
}

// savedSecrets returns the plain text of every saved connection key and of the
// 外部工具连接's token.
func (st *Store) savedSecrets() []string {
	out := []string{}
	refs := []string{loadMCPPreferences(st).TokenRef}
	connections, _ := List[Connection](st, "connection")
	for _, c := range connections {
		refs = append(refs, c.Credential)
	}
	for _, ref := range refs {
		if ref == "" {
			continue
		}
		data, e := readOwned(st.Root, "secrets/"+ref+".bin")
		if e != nil {
			continue
		}
		if plain, e := Unprotect(data); e == nil && len(plain) > 0 {
			out = append(out, string(plain))
		}
	}
	return out
}

func redactLogText(text string, secrets []string, lang string) string {
	return truncateLogText(redactText(text, secrets, lang))
}

// truncateLogText cuts text to the length of a log line.
func truncateLogText(text string) string {
	runes := []rune(text)
	if len(runes) > 4000 {
		text = string(runes[:4000]) + "…"
	}
	return text
}

// redactText hides saved keys, credentials and URL query parameters in text.
func redactText(text string, secrets []string, lang string) string {
	for _, secret := range secrets {
		text = strings.ReplaceAll(text, secret, i18n.T(lang, "log.hidden"))
	}
	text = logAuthPattern.ReplaceAllString(text, "${1}"+i18n.T(lang, "log.hidden"))
	text = logURLPattern.ReplaceAllStringFunc(text, func(raw string) string {
		u, e := url.Parse(raw)
		if e != nil {
			return i18n.T(lang, "log.addressHidden")
		}
		u.User = nil
		if u.RawQuery != "" {
			u.RawQuery = ""
			u.Fragment = i18n.T(lang, "log.queryHidden")
		}
		return u.String()
	})
	return text
}

func (st *Store) appendLog(level, source, relatedID, message string) error {
	// While the 外部工具连接 is on, no log line of an image or a tool call names the
	// address of a service (without it the log keeps them for the user's own checks).
	if (source == "image" || source == "mcp") && loadMCPPreferences(st).Enabled {
		message = newMCPScrubber(st, st.language()).message(message)
	}
	message = st.safeLogText(message)
	tx, e := st.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if _, e = tx.Exec(`INSERT INTO app_logs(time,level,source,related_id,message) VALUES(?,?,?,?,?)`, Now(), level, source, relatedID, message); e != nil {
		return e
	}
	if _, e = tx.Exec(`DELETE FROM app_logs WHERE id <= (SELECT id FROM app_logs ORDER BY id DESC LIMIT 1 OFFSET ?)`, maxLogEntries); e != nil {
		return e
	}
	return tx.Commit()
}

// Only state transitions and diagnostic summaries are logged, never prompts,
// image payloads, URLs of results, Skills, or the Agent's raw thinking output.
func (st *Store) logObjectChange(kind, id string, before, after []byte) {
	level, source, message := "info", "", ""
	switch kind {
	case "task":
		var old, next Task
		json.Unmarshal(before, &old)
		if json.Unmarshal(after, &next) != nil {
			return
		}
		if old.Status == next.Status && old.Error == next.Error && old.Diagnostic.Stage == next.Diagnostic.Stage {
			return
		}
		source = "image"
		message = st.msg("log.task.status", "status", next.Status, "stage", next.Diagnostic.Stage, "model", next.Model)
		if next.Diagnostic.HTTPStatus != 0 {
			message += st.msg("log.sep") + fmt.Sprintf("HTTP %d", next.Diagnostic.HTTPStatus)
		}
		if next.Diagnostic.UpstreamRequestID != "" {
			message += st.msg("log.task.requestID", "id", next.Diagnostic.UpstreamRequestID)
		}
		if next.Error != "" {
			message += st.msg("log.sep") + next.Error
		}
		// Nor may the log of an external tool's image name an upstream address.
		if next.Origin == originMCP {
			message = newMCPScrubber(st, st.language()).message(message)
		}
		if next.Status == "failed" || next.Status == "download_failed" {
			level = "error"
		}
		if next.Status == "unknown" || next.Status == "blocked" || next.Status == "canceled" {
			level = "warn"
		}
	case "agent_run":
		var old, next AgentRun
		json.Unmarshal(before, &old)
		if json.Unmarshal(after, &next) != nil {
			return
		}
		if old.Status == next.Status && old.Stage == next.Stage && old.Error == next.Error && old.Product.Error == next.Product.Error && old.Product.ImageNote == next.Product.ImageNote {
			return
		}
		source = "agent"
		message = st.msg("log.agent.status", "status", next.Status, "stage", next.Stage)
		if next.Product.Error != "" && next.Product.Error != old.Product.Error {
			message += st.msg("log.sep") + next.Product.Error
			level = "warn"
		}
		if next.Product.ImageNote != "" && next.Product.ImageNote != old.Product.ImageNote {
			message += st.msg("log.sep") + next.Product.ImageNote
			level = "warn"
		}
		if next.Error != "" {
			message += st.msg("log.sep") + next.Error
		}
		if next.Status == "failed" {
			level = "error"
		}
		if next.Status == "interrupted" || next.Status == "needs_input" {
			level = "warn"
		}
	default:
		return
	}
	// Logging failure must not resend or roll back an already saved paid task.
	_ = st.appendLog(level, source, id, message)
}

func (s *Service) ListLogs(level, source, keyword string, offset, limit int) (LogPage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if offset < 0 {
		offset = 0
	}
	if limit < 1 || limit > 200 {
		limit = 50
	}
	if len([]rune(keyword)) > 200 {
		return LogPage{}, s.fail("log.keywordTooLong")
	}
	where := ` WHERE (?='' OR level=?) AND (?='' OR source=?) AND (?='' OR instr(lower(message || ' ' || related_id),lower(?))>0)`
	args := []any{level, level, source, source, keyword, keyword}
	page := LogPage{Items: []LogEntry{}}
	if e := s.store.db.QueryRow(`SELECT count(*) FROM app_logs`+where, args...).Scan(&page.Total); e != nil {
		return page, e
	}
	rows, e := s.store.db.Query(`SELECT id,time,level,source,related_id,message FROM app_logs`+where+` ORDER BY id DESC LIMIT ? OFFSET ?`, append(args, limit, offset)...)
	if e != nil {
		return page, e
	}
	defer rows.Close()
	for rows.Next() {
		var entry LogEntry
		if e = rows.Scan(&entry.ID, &entry.Time, &entry.Level, &entry.Source, &entry.RelatedID, &entry.Message); e != nil {
			return page, e
		}
		page.Items = append(page.Items, entry)
	}
	if e = rows.Err(); e != nil {
		return page, e
	}
	rows.Close()
	hide := s.store.providerAddresses(s.Language())
	for i := range page.Items {
		page.Items[i].Message = hide.known(page.Items[i].Message)
	}
	return page, nil
}
