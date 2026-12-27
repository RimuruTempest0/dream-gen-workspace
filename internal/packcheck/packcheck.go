// Package packcheck fails a release build when the shipping ZIP could carry the
// developer's own configuration: data or profile files, or any LLM / image relay
// connection detail (address, name, API key in plain or DPAPI-encrypted form).
// Customer packages may also carry customer.dat, and must not contain any of
// that customer's keys in plain text. Values are never printed; only the kind of
// finding and the ZIP entry are.
package packcheck

import (
	"archive/zip"
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"

	"imageworkbench/internal/core"
	"imageworkbench/internal/update"
	_ "modernc.org/sqlite"
)

// shipping lists every path the clean package may contain, including the
// 《使用说明》 in each display language; anything else fails.
var shipping = append([]string{"ImageWorkbench.exe", "product-browser.exe", "version.json", "runtime/", "agent/claude-code/claude.exe", "agent/claude-code/version.json", "agent/claude-code/LICENSE.md", "ffmpeg/ffmpeg.exe", "ffmpeg/LICENSE.txt", "ffmpeg/COPYING.GPLv3.txt", "ffmpeg/THIRD-PARTY.txt", "ffmpeg/来源说明.txt"}, update.Manuals...)

// vendor files are copied unchanged and verified by signature or hash in build.ps1.
// A connection name is often a common word ("DeepSeek"), which these files can
// legitimately contain, so they are searched for addresses and keys only.
var vendor = []string{"runtime/", "agent/claude-code/claude.exe", "ffmpeg/ffmpeg.exe"}

type marker struct {
	kind     string
	value    []byte
	ownFiles bool   // only searched in files this project produces
	record   string // the local profile record it came from, "" for a secret
}

const customerFile = "customer.dat"

// Secret is a value that must not appear in the package in plain text, such as
// a customer's API key. Kind names it in findings; the value is never printed.
type Secret struct {
	Kind  string
	Value string
}

type Options struct {
	// DataDirs are the developer's own data directories (one per local profile);
	// the connections of none of them may ship.
	DataDirs []Data
	// CustomerFile allows customer.dat at the package root (customer packages).
	CustomerFile bool
	// Secrets must not appear anywhere in the package in plain text.
	Secrets []Secret
}

// Data is one data directory whose connections must not ship.
type Data struct {
	Dir string
	// Record names the local profile record that led here, for the findings; ""
	// when the caller has only the folder.
	Record string
}

// Check returns findings; an empty list means the package is clean.
func Check(archive string, o Options) ([]string, error) {
	var markers []marker
	for _, data := range o.DataDirs {
		m, e := connectionMarkers(data)
		if e != nil {
			return nil, e
		}
		markers = append(markers, m...)
	}
	for _, s := range o.Secrets {
		if v := strings.TrimSpace(s.Value); len(v) >= 6 {
			markers = append(markers, marker{kind: s.Kind, value: []byte(v)}, marker{kind: s.Kind, value: utf16le(v)})
		}
	}
	return check(archive, markers, o)
}

func check(archive string, markers []marker, o Options) ([]string, error) {
	r, e := zip.OpenReader(archive)
	if e != nil {
		return nil, e
	}
	defer r.Close()
	var findings []string
	for _, f := range r.File {
		name := strings.ReplaceAll(f.Name, `\`, "/")
		if !allowed(name) && !(o.CustomerFile && name == customerFile) {
			findings = append(findings, "unexpected file in shipping ZIP: "+name)
			continue
		}
		if f.FileInfo().IsDir() || len(markers) == 0 {
			continue
		}
		search := markers
		if isVendor(name) {
			search = nil
			for _, m := range markers {
				if !m.ownFiles {
					search = append(search, m)
				}
			}
		}
		found, e := scan(f, search)
		if e != nil {
			return nil, fmt.Errorf("%s: %w", name, e)
		}
		for _, h := range found {
			finding := fmt.Sprintf("%s found in %s", h.kind, name)
			if h.record != "" {
				finding += " (from " + h.record + ")"
			}
			findings = append(findings, finding)
		}
	}
	return findings, nil
}

func allowed(name string) bool {
	for _, p := range shipping {
		if name == p || strings.HasSuffix(p, "/") && strings.HasPrefix(name, p) {
			return true
		}
	}
	return name == "runtime" || name == "agent/" || name == "agent/claude-code/" || name == "ffmpeg/"
}

func isVendor(name string) bool {
	for _, p := range vendor {
		if name == p || strings.HasSuffix(p, "/") && strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// Readable reads the connections of a data directory as Check would, so that a
// caller can refuse an unreadable one before it spends time on a build.
func Readable(dir string) error {
	_, e := connectionMarkers(Data{Dir: dir})
	return e
}

// connectionKind is what a finding calls a connection of this kind.
func connectionKind(kind string) string {
	switch kind {
	case "llm":
		return "LLM connection"
	case "", "image":
		return "image relay connection"
	}
	return kind + " connection" // "video connection"
}

// connectionMarkers reads the connections read-only; the app may be running.
func connectionMarkers(data Data) ([]marker, error) {
	root := data.Dir
	db, e := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(root, "app.db"))+"?mode=ro")
	if e != nil {
		return nil, e
	}
	defer db.Close()
	rows, e := db.Query(`SELECT body FROM objects WHERE kind='connection'`)
	if e != nil {
		return nil, fmt.Errorf("read connections: %w", e)
	}
	defer rows.Close()
	var markers []marker
	add := func(kind, v string, ownFiles bool) {
		if v = strings.TrimSpace(v); len(v) >= 6 {
			markers = append(markers, marker{kind, []byte(v), ownFiles, data.Record}, marker{kind, utf16le(v), ownFiles, data.Record})
		}
	}
	for rows.Next() {
		var body string
		var c core.Connection
		if e = rows.Scan(&body); e != nil {
			return nil, e
		}
		if e = json.Unmarshal([]byte(body), &c); e != nil {
			return nil, e
		}
		label := connectionKind(c.Kind)
		add(label+" name", c.Name, true)
		base := strings.TrimRight(strings.TrimSpace(c.BaseURL), "/")
		add(label+" address", strings.TrimPrefix(strings.TrimPrefix(base, "https://"), "http://"), false)
		if u, e := url.Parse(base); e == nil {
			add(label+" host", u.Hostname(), false)
		}
		if c.Credential == "" {
			continue
		}
		sealed, e := os.ReadFile(filepath.Join(root, "secrets", c.Credential+".bin"))
		if errors.Is(e, os.ErrNotExist) {
			continue
		} else if e != nil {
			return nil, e
		}
		markers = append(markers, marker{label + " encrypted key", sealed, false, data.Record})
		if plain, e := core.Unprotect(sealed); e == nil {
			add(label+" API key", string(plain), false)
		}
	}
	return markers, rows.Err()
}

func utf16le(s string) []byte {
	var b bytes.Buffer
	for _, u := range utf16.Encode([]rune(s)) {
		b.WriteByte(byte(u))
		b.WriteByte(byte(u >> 8))
	}
	return b.Bytes()
}

// hit is one finding in an entry: a kind of value, and whose it is.
type hit struct{ kind, record string }

// scan streams one entry, keeping an overlap so a value split across reads is found.
func scan(f *zip.File, markers []marker) ([]hit, error) {
	if len(markers) == 0 {
		return nil, nil
	}
	rc, e := f.Open()
	if e != nil {
		return nil, e
	}
	defer rc.Close()
	longest := 0
	for _, m := range markers {
		longest = max(longest, len(m.value))
	}
	seen := map[hit]bool{}
	var found []hit
	buf := make([]byte, 0, 4<<20+longest)
	chunk := make([]byte, 4<<20)
	for {
		n, e := rc.Read(chunk)
		buf = append(buf, chunk[:n]...)
		for _, m := range markers {
			if h := (hit{m.kind, m.record}); !seen[h] && bytes.Contains(buf, m.value) {
				seen[h] = true
				found = append(found, h)
			}
		}
		if len(buf) > longest {
			buf = append(buf[:0], buf[len(buf)-longest:]...)
		}
		if e == io.EOF {
			break
		} else if e != nil {
			return nil, e
		}
	}
	return found, nil
}
