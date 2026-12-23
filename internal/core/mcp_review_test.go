package core

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Defects found in review of the 外部工具连接 (0.9.17).

func TestMCPScrubberFindsHostsInAnyForm(t *testing.T) {
	s := newMCPService(t)
	if _, e := s.SaveConnection(ConnectionInput{Name: "A", BaseURL: "https://Relay.Example.com/v1", Model: "m", Key: "sk-very-secret"}); e != nil {
		t.Fatal(e)
	}
	c := s.mcpScrubberLocked()
	for _, text := range []string{
		"tls: failed to verify certificate: x509: certificate is valid for *.upstream.net, not img.upstream.net",
		"socks connect tcp 127.0.0.1:7890->cdn.upstream.net:443: refused",
		"no route to 203.0.113.9",
		"see relay.example.com",
	} {
		got := strings.ToLower(c.message(text))
		for _, bad := range []string{"upstream.net", "203.0.113", "example"} {
			if strings.Contains(got, bad) {
				t.Errorf("%q is still in %q", bad, got)
			}
		}
	}
}

func TestMCPImageLogNamesNoService(t *testing.T) {
	s := newMCPService(t)
	if _, e := s.SaveConnection(ConnectionInput{Name: "A", BaseURL: "https://relay.example.com/v1", Model: "m", Key: "sk-very-secret"}); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	_ = s.store.appendLog("warn", "image", "b", `Get "https://relay.example.com/v1/models": dial tcp 203.0.113.9:443: refused`)
	page, e := s.ListLogs("", "image", "", 0, 10)
	if e != nil || len(page.Items) != 1 {
		t.Fatal(page, e)
	}
	if m := page.Items[0].Message; strings.Contains(m, "example") || strings.Contains(m, "203.0") {
		t.Fatalf("log: %s", m)
	}
}

func TestMCPTokenSurvivesAFailedSave(t *testing.T) {
	s := newMCPService(t)
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	token, _ := s.MCPToken()
	if _, e := s.store.db.Exec(`CREATE TRIGGER fail BEFORE UPDATE ON objects WHEN new.id='mcp' BEGIN SELECT RAISE(ABORT,'disk full'); END`); e != nil {
		t.Fatal(e)
	}
	if s.RegenerateMCPToken() == nil {
		t.Fatal("the failed save was not reported")
	}
	if now, e := s.MCPToken(); e != nil || now != token {
		t.Fatalf("the old token is gone: %v", e)
	}
	if files, _ := os.ReadDir(filepath.Join(s.store.Root, "secrets")); len(files) != 1 {
		t.Fatalf("%d secrets left, want 1", len(files))
	}
}

func TestMCPSyncWithoutAStore(t *testing.T) {
	s := newMCPService(t)
	m := NewMCPServer(func() *Service { return s })
	st := s.store
	s.store = nil
	m.Sync()
	s.store = st
}

func TestMCPPortTakenOnEveryAddress(t *testing.T) {
	other, e := net.Listen("tcp4", "0.0.0.0:0")
	if e != nil {
		t.Skip(e)
	}
	defer other.Close()
	s := newMCPService(t)
	if e = s.SetMCPPort(other.Addr().(*net.TCPAddr).Port); e == nil {
		e = s.SetMCPEnabled(true)
	}
	if e != nil {
		t.Fatal(e)
	}
	m := NewMCPServer(func() *Service { return s })
	m.Sync()
	defer m.Stop()
	if v, e := m.Settings(); e != nil || v.State != mcpStatePortInUse {
		t.Fatalf("%+v %v", v, e)
	}
}

func TestMCPStopDoesNotWaitForASilentConnection(t *testing.T) {
	free, _ := net.Listen("tcp4", "127.0.0.1:0")
	port := free.Addr().(*net.TCPAddr).Port
	free.Close()
	s := newMCPService(t)
	if e := s.SetMCPPort(port); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	m := NewMCPServer(func() *Service { return s })
	m.Sync()
	c, e := net.Dial("tcp4", m.run.listener.Addr().String())
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	time.Sleep(50 * time.Millisecond)
	started := time.Now()
	m.Stop()
	if took := time.Since(started); took > 2*time.Second {
		t.Fatalf("Stop took %v", took)
	}
}

// A page that shows the token learns that it was replaced, and learns nothing else.
func TestMCPTokenRevChangesWithTheToken(t *testing.T) {
	s := newMCPService(t)
	rev := func() string {
		v, e := s.MCPSettings()
		if e != nil {
			t.Fatal(e)
		}
		return v.TokenRev
	}
	if rev() != "" {
		t.Fatal("no token yet, but a revision")
	}
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	first := rev()
	if e := s.SetMCPLimits(3, 9); e != nil {
		t.Fatal(e)
	}
	if first == "" || rev() != first {
		t.Fatalf("revision %q then %q for the same token", first, rev())
	}
	token, e := s.MCPToken()
	if e != nil || strings.Contains(token, first) || strings.Contains(s.mcpPreferencesLocked().TokenRef, first) {
		t.Fatal("the revision is part of the token or of its reference", e)
	}
	if e := s.RegenerateMCPToken(); e != nil {
		t.Fatal(e)
	}
	if rev() == first {
		t.Fatal("a new token, the old revision")
	}
}
