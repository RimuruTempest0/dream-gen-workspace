package core

// Settings of the 外部工具连接 (see mcp.go): kept in the preferences of the data
// folder, with the token encrypted by DPAPI in secrets/ like a service's key.

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	mcpPrefKey           = "mcp"
	defaultMCPPort       = 47821
	defaultMCPPerRequest = 4
	defaultMCPDaily      = 20
	maxMCPPerRequest     = 20
	maxMCPDaily          = 500
	maxMCPFolders        = 20
	minMCPPort           = 1024
	maxMCPPort           = 65535
)

// mcpPreferences is what is saved. Folders are resolved paths (see realPath).
type mcpPreferences struct {
	Enabled       bool     `json:"enabled"`
	Port          int      `json:"port"`
	TokenRef      string   `json:"tokenRef,omitempty"`
	Folders       []string `json:"folders,omitempty"`
	MaxPerRequest int      `json:"maxPerRequest"`
	DailyLimit    int      `json:"dailyLimit"`
	// Confirm: every generation waits for the user (mcp_confirm.go).
	Confirm bool `json:"confirm,omitempty"`
}

// MCPSettings is what the settings page shows. The token is not in it: the page
// asks for it (MCPToken) only when the user shows or copies it.
type MCPSettings struct {
	// Available: this is the user's own build (no licence file, no product line).
	// Everywhere else the page shows nothing and no port is opened.
	Available bool `json:"available"`
	Enabled   bool `json:"enabled"`
	// State is off, running, portInUse or error; Error is the text for the last two.
	State    string `json:"state"`
	Error    string `json:"error,omitempty"`
	Port     int    `json:"port"`
	HasToken bool   `json:"hasToken"`
	// TokenRev changes with the token and tells nothing about it: a page that
	// shows an old token learns that it is one.
	TokenRev            string   `json:"tokenRev"`
	Folders             []string `json:"folders"`
	MaxImagesPerRequest int      `json:"maxImagesPerRequest"`
	DailyLimit          int      `json:"dailyLimit"`
	UsedToday           int      `json:"usedToday"`
	Confirm             bool     `json:"confirm"`
}

// mcpAvailableLocked: only the user's own build. A customer package has a licence
// (or a licence key without one), the mass-market program a product line.
func (s *Service) mcpAvailableLocked() bool {
	return productLine == "" && licensePublicKey == "" && s.lic.mode == ""
}

func (s *Service) mcpPreferencesLocked() mcpPreferences { return loadMCPPreferences(s.store) }

func loadMCPPreferences(st *Store) mcpPreferences {
	var p mcpPreferences
	if e := st.Get("preferences", mcpPrefKey, &p); e != nil {
		// Settings that cannot be read must not switch the asking off.
		p = mcpPreferences{Confirm: !errors.Is(e, sql.ErrNoRows)}
	}
	if p.Port < minMCPPort || p.Port > maxMCPPort {
		p.Port = defaultMCPPort
	}
	if p.MaxPerRequest < 1 || p.MaxPerRequest > maxMCPPerRequest {
		p.MaxPerRequest = defaultMCPPerRequest
	}
	if p.DailyLimit < 1 || p.DailyLimit > maxMCPDaily {
		p.DailyLimit = defaultMCPDaily
	}
	return p
}

// keepMCPLimits gives a restored copy the limits, the port and 每次生成前确认 of the
// folder it replaces: a restore must not lift what the user set against spending.
func keepMCPLimits(from, to *Store) error {
	var saved mcpPreferences
	if errors.Is(from.Get("preferences", mcpPrefKey, &saved), sql.ErrNoRows) {
		return nil
	}
	p := loadMCPPreferences(from)
	return to.Put("preferences", mcpPrefKey, mcpPreferences{Port: p.Port, MaxPerRequest: p.MaxPerRequest, DailyLimit: p.DailyLimit, Confirm: p.Confirm})
}

// changeMCP saves the preferences change makes. Every change is refused outside
// the user's own build.
func (s *Service) changeMCP(change func(*mcpPreferences) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.mcpAvailableLocked() {
		return s.fail("mcp.unavailable")
	}
	p := s.mcpPreferencesLocked()
	before := p.TokenRef
	secret := func(ref string) string { return filepath.Join(s.store.Root, "secrets", ref+".bin") }
	e := change(&p)
	if e == nil {
		e = s.store.Put("preferences", mcpPrefKey, p)
	}
	// Of an old and a new token only the one in the saved preferences stays.
	drop := before
	if e != nil {
		drop = p.TokenRef
	}
	if drop != "" && p.TokenRef != before {
		_ = os.Remove(secret(drop))
	}
	return e
}

// MCPSettings is the saved settings; the server fills in State and Error.
func (s *Service) MCPSettings() (MCPSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := MCPSettings{State: "off", Folders: []string{}}
	if !s.mcpAvailableLocked() {
		return v, nil
	}
	p := s.mcpPreferencesLocked()
	used, e := s.mcpUsedTodayLocked(time.Now())
	if e != nil {
		return v, e
	}
	v.Available, v.Enabled, v.Port, v.HasToken = true, p.Enabled, p.Port, p.TokenRef != ""
	if v.HasToken {
		sum := sha256.Sum256([]byte("mcp token " + p.TokenRef))
		v.TokenRev = hex.EncodeToString(sum[:4])
	}
	v.Folders = orEmpty(p.Folders)
	v.MaxImagesPerRequest, v.DailyLimit, v.UsedToday = p.MaxPerRequest, p.DailyLimit, used
	v.Confirm = p.Confirm
	return v, nil
}

// SetMCPEnabled turns the connection on or off; the first time on makes a token.
func (s *Service) SetMCPEnabled(on bool) error {
	return s.changeMCP(func(p *mcpPreferences) error {
		if on {
			// A token that can no longer be read (another Windows account) is replaced.
			if _, e := s.key(p.TokenRef); e != nil {
				if e = s.newMCPTokenLocked(p); e != nil {
					return e
				}
			}
		}
		p.Enabled = on
		if !on {
			s.mcpDropAllLocked() // nothing was charged for what waited
		}
		return nil
	})
}

func (s *Service) SetMCPPort(port int) error {
	if port < minMCPPort || port > maxMCPPort {
		return s.fail("mcp.portRange", "min", minMCPPort, "max", maxMCPPort)
	}
	return s.changeMCP(func(p *mcpPreferences) error { p.Port = port; return nil })
}

func (s *Service) SetMCPLimits(perRequest, daily int) error {
	if perRequest < 1 || perRequest > maxMCPPerRequest {
		return s.fail("mcp.perRequestRange", "max", maxMCPPerRequest)
	}
	if daily < 1 || daily > maxMCPDaily {
		return s.fail("mcp.dailyRange", "max", maxMCPDaily)
	}
	return s.changeMCP(func(p *mcpPreferences) error { p.MaxPerRequest, p.DailyLimit = perRequest, daily; return nil })
}

// AddMCPFolder allows an existing local folder, saved as its real path.
func (s *Service) AddMCPFolder(path string) error {
	real, e := realPath(path)
	if e != nil {
		return s.fail("mcp.folderUnusable")
	}
	if info, e := os.Stat(real); e != nil || !info.IsDir() {
		return s.fail("mcp.folderUnusable")
	}
	return s.changeMCP(func(p *mcpPreferences) error {
		if slices.ContainsFunc(p.Folders, func(f string) bool { return strings.EqualFold(f, real) }) {
			return nil
		}
		if len(p.Folders) >= maxMCPFolders {
			return s.fail("mcp.folderMax", "max", maxMCPFolders)
		}
		p.Folders = append(p.Folders, real)
		return nil
	})
}

func (s *Service) RemoveMCPFolder(path string) error {
	return s.changeMCP(func(p *mcpPreferences) error {
		p.Folders = slices.DeleteFunc(p.Folders, func(f string) bool { return strings.EqualFold(f, path) })
		return nil
	})
}

// MCPToken is the token in plain text, for the settings page (show, copy) and the
// server's check of each request.
func (s *Service) MCPToken() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.mcpAvailableLocked() {
		return "", s.fail("mcp.unavailable")
	}
	return s.key(s.mcpPreferencesLocked().TokenRef)
}

// RegenerateMCPToken replaces the token; the old one stops working at once,
// because the server reads the token for every request.
func (s *Service) RegenerateMCPToken() error {
	return s.changeMCP(s.newMCPTokenLocked)
}

// newMCPTokenLocked writes a new token file; changeMCP removes the old one once the
// preferences name the new one.
func (s *Service) newMCPTokenLocked(p *mcpPreferences) error {
	sealed, e := Protect([]byte(NewID() + NewID()))
	if e != nil {
		return e
	}
	ref := NewID()
	if e = atomicWrite(filepath.Join(s.store.Root, "secrets", ref+".bin"), sealed); e != nil {
		return e
	}
	p.TokenRef = ref
	return nil
}

// mcpUsedTodaySQL reads the images that are waiting or were touched since a time,
// then keeps the external tools'. A union of index lookups: one WHERE with OR, or
// a look for the origin first, would read every task.
var mcpUsedTodaySQL = `SELECT body FROM objects WHERE kind='task' AND id IN (
	SELECT id FROM objects INDEXED BY task_status WHERE kind='task' AND ` + taskStatusExpr + ` IN (` + activeStatusSQL + `,'blocked')
	UNION SELECT id FROM objects INDEXED BY task_updated WHERE kind='task' AND json_extract(body,'$.updatedAt')>=?)
	AND json_extract(body,'$.origin')=?`

// mcpUsedTodayLocked counts the images external tools were charged for, or may
// still be, on now's local date. It counts the tasks themselves, so automatic
// resends and retries are in it and a restart changes nothing. An image counts
// on the day it was sent; one still waiting (queued or paused) counts now, since
// it can go out any moment; one that ended without being sent does not count,
// nor one that failed for good without ever reaching the image model.
func (s *Service) mcpUsedTodayLocked(now time.Time) (int, error) {
	now = now.Local()
	y, m, d := now.Date()
	start := time.Date(y, m, d, 0, 0, 0, 0, now.Location())
	tasks, e := queryTasks(s.store, mcpUsedTodaySQL, start.UTC().Format(storedTime), originMCP)
	if e != nil {
		return 0, e
	}
	n := 0
	for _, t := range tasks {
		// No connection was made (provider.go): nothing was sent or billed.
		if d := t.Diagnostic; t.Status == "failed" && d.Stage == "connecting" && d.HTTPStatus == 0 && d.UpstreamJobID == "" {
			continue
		}
		sent := t.Diagnostic.StartedAt
		if sent == "" {
			if active(t.Status) || t.Status == "blocked" {
				n++
				continue
			}
			if t.Status != "unknown" {
				continue
			}
			sent = t.UpdatedAt // cut off by an exit before the first progress report
		}
		if at, e := time.Parse(time.RFC3339Nano, sent); e == nil && !at.Before(start) {
			n++
		}
	}
	return n, nil
}
