package core

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func newMCPService(t *testing.T) *Service {
	t.Helper()
	s, e := NewService(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s.Dispose)
	return s
}

func TestMCPSettingsBelongToTheUsersOwnBuild(t *testing.T) {
	s := newMCPService(t)
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	v, e := s.MCPSettings()
	if e != nil || !v.Available || !v.Enabled || !v.HasToken || v.Port != defaultMCPPort || v.MaxImagesPerRequest != 4 || v.DailyLimit != 20 {
		t.Fatalf("settings = %+v, %v", v, e)
	}
	first, e := s.MCPToken()
	if e != nil || len(first) < 64 {
		t.Fatalf("token %q, %v", first, e)
	}
	if e = s.RegenerateMCPToken(); e != nil {
		t.Fatal(e)
	}
	second, _ := s.MCPToken()
	if second == first || second == "" {
		t.Fatal("the token did not change")
	}
	if files, _ := os.ReadDir(filepath.Join(s.store.Root, "secrets")); len(files) != 1 {
		t.Fatalf("%d secrets left, want 1", len(files))
	}
	for _, mode := range []string{"trial", "active", "expired", "invalid", "mismatch"} {
		s.lic.mode = mode
		if v, _ = s.MCPSettings(); v.Available || v.Enabled || v.HasToken {
			t.Fatalf("%s sees the connection: %+v", mode, v)
		}
		if _, e = s.MCPToken(); e == nil {
			t.Fatalf("%s reads the token", mode)
		}
		if s.SetMCPEnabled(true) == nil {
			t.Fatalf("%s turns the connection on", mode)
		}
	}
}

func TestMCPUsedTodayCountsWhatWasOrMayBeSent(t *testing.T) {
	s := newMCPService(t)
	now := time.Date(2026, 12, 23, 0, 30, 0, 0, time.Local)
	today, yesterday := now.Add(-10*time.Minute).UTC().Format(storedTime), now.Add(-40*time.Minute).UTC().Format(storedTime)
	put := func(id, origin, status, started, updated string) {
		if e := s.store.Put("task", id, Task{ID: id, Origin: origin, Status: status, CreatedAt: yesterday, UpdatedAt: updated, Diagnostic: GenerationDiagnostic{StartedAt: started}}); e != nil {
			t.Fatal(e)
		}
	}
	put("sent", originMCP, "succeeded", today, today)
	put("refused", originMCP, "failed", today, today)
	put("waiting", originMCP, "blocked", "", yesterday)
	put("queued", originMCP, "queued", "", today)
	put("crashed", originMCP, "unknown", "", today)
	put("dropped", originMCP, "canceled", "", today)
	put("before", originMCP, "succeeded", yesterday, today)
	put("own", "", "succeeded", today, today)
	if n, e := s.mcpUsedTodayLocked(now); e != nil || n != 5 {
		t.Fatalf("used today = %d, %v; want 5", n, e)
	}
}

func TestMCPScrubberHidesAddressesAndSecrets(t *testing.T) {
	s := newMCPService(t)
	if _, e := s.SaveConnection(ConnectionInput{Name: "A", BaseURL: "https://relay.example.com/v1", Model: "m", Key: "sk-very-secret"}); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	token, _ := s.MCPToken()
	c := s.mcpScrubberLocked()
	got := c.message(`Post "https://relay.example.com/v1/images": dial tcp: lookup relay.example.com: no such host; GET https://cdn.example.net/a.png?sig=1: dial tcp 203.0.113.7:443: lookup cdn.example.net on [fe80::1]:53; sk-very-secret ` + token)
	for _, bad := range []string{"example", "203.0.113", "fe80", "sk-very", token, "sig="} {
		if strings.Contains(got, bad) {
			t.Errorf("%q is still in %q", bad, got)
		}
	}
	v, e := c.value(map[string]any{"path": `D:\图\a.png`, "list": []string{"see relay.example.com"}, "n": 3})
	if e != nil {
		t.Fatal(e)
	}
	b, _ := json.Marshal(v)
	if strings.Contains(string(b), "relay") || !strings.Contains(string(b), `D:\\图\\a.png`) || !strings.Contains(string(b), `"n":3`) {
		t.Fatalf("value = %s", b)
	}
}

func TestStoreSubmitSavesRecordsOnce(t *testing.T) {
	s := newMCPService(t)
	record := storeRecord{mcpRequestKind, "r1", mcpRequest{Fingerprint: "f", BatchID: "b1"}}
	if b, e := s.store.Submit("x", "b1", []Task{{ID: "t1"}}, record); e != nil || b != "b1" {
		t.Fatal(b, e)
	}
	// The same request ID again under another submission: nothing at all is saved.
	if _, e := s.store.Submit("y", "b2", []Task{{ID: "t2"}}, record); e == nil {
		t.Fatal("a second record with the same ID was accepted")
	}
	var task Task
	if s.store.Get("task", "t2", &task) == nil {
		t.Fatal("the task of a refused submission was saved")
	}
}

func TestDecodeMCPArgsNamesTheArgument(t *testing.T) {
	s := newMCPService(t)
	var v struct {
		Limit int `json:"limit"`
	}
	for args, want := range map[string]string{`{"limt":1}`: "limt", `{"limit":"x"}`: "limit", `{"limit":1} 2`: "JSON", `[]`: "JSON"} {
		var known *mcpError
		if e := decodeMCPArgs(s, json.RawMessage(args), &v); e == nil {
			t.Errorf("%s accepted", args)
		} else if known = s.mcpErrorOf(e); known.Code != mcpInvalidArgument || !strings.Contains(known.Message, want) || known.NextStep == "" {
			t.Errorf("%s: %+v", args, known)
		}
	}
	if e := decodeMCPArgs(s, nil, &v); e != nil {
		t.Fatal(e)
	}
}

func TestRealPathFollowsJunctions(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("junctions are a Windows feature")
	}
	base, e := realPath(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	target, link := filepath.Join(base, "outside"), filepath.Join(base, "allowed", "link")
	os.MkdirAll(target, 0700)
	os.MkdirAll(filepath.Dir(link), 0700)
	if out, e := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput(); e != nil {
		t.Fatalf("mklink: %v %s", e, out)
	}
	if got, e := realPath(link); e != nil || !strings.EqualFold(got, target) {
		t.Fatalf("realPath(link) = %q, %v; want %q", got, e, target)
	}
	for _, bad := range []string{`relative\a`, `\\server\share`, `\\?\C:\Windows`, `\\.\C:`, `C:\Windows\win.ini:stream`, `C:a`, ``} {
		if _, e := realPath(bad); e == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

// A short key is also an ordinary word: paths and prompts keep it, error text does not.
func TestMCPScrubberLeavesShortKeysInPaths(t *testing.T) {
	s := newMCPService(t)
	for name, key := range map[string]string{"A": "sk-long-enough", "B": "test"} {
		if _, e := s.SaveConnection(ConnectionInput{Name: name, BaseURL: "https://relay.example.com/v1", Model: "m", Key: key}); e != nil {
			t.Fatal(e)
		}
	}
	c := s.mcpScrubberLocked()
	if path := `D:\games\test\hero.png`; c.known(path) != path {
		t.Fatal(c.known(path))
	}
	if got := c.known("sk-long-enough"); strings.Contains(got, "sk-long") {
		t.Fatal(got)
	}
	if got := c.message("invalid key test"); strings.Contains(got, "test") {
		t.Fatal(got)
	}
}
