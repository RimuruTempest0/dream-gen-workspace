package license

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"
)

func lines() []Connection {
	return []Connection{
		{Slot: "image-1", Kind: "image", Name: "图片线路 1", BaseURL: "https://a.test/v1", Model: "gpt-image-2", Key: "sk-image-secret"},
		{Slot: "image-2", Kind: "image", Name: "图片线路 2", BaseURL: "https://b.test/v1", Model: "gpt-image-2", Key: "sk-image-2"},
		{Slot: "llm-1", Kind: "llm", Name: "LLM 线路 1", BaseURL: "https://l.test/v1", Model: "m", Key: "sk-llm-secret", Verified: true},
	}
}

func TestCodesAndIDs(t *testing.T) {
	code, _ := NewCode()
	if len(code) != 29 || strings.Count(code, "-") != 4 {
		t.Fatal(code)
	}
	norm, e := NormalizeCode(" " + strings.ToLower(strings.ReplaceAll(code, "-", " ")) + " ")
	if e != nil || norm != strings.ReplaceAll(code, "-", "") {
		t.Fatal(norm, e)
	}
	if n, _ := NormalizeCode("OOOOO-IIIII-LLLLL-00000-11111"); n != "0000011111111110000011111" {
		t.Fatal("look-alikes", n)
	}
	for _, bad := range []string{"ABC", "UUUUU-UUUUU-UUUUU-UUUUU-UUUUU", "ABCDE-FGHJK-MNPQR-STVWX-YZ01"} {
		if _, e := NormalizeCode(bad); e == nil {
			t.Fatal("accepted", bad)
		}
	}
	id, _ := NewSoftwareID()
	other, _ := NewSoftwareID()
	if !strings.HasPrefix(id, "IW-") || len(id) != 17 || id == other {
		t.Fatal(id, other)
	}
}

func TestCodeCheckAcceptsOnlyThisSoftwaresCode(t *testing.T) {
	code, _ := NewCode()
	other, _ := NewCode()
	cc, e := NewCodeCheck(code, "IW-AAAA-BBBB-CCCC")
	if e != nil || strings.Contains(cc.Hash, code) {
		t.Fatal(cc, e)
	}
	if e = CheckCode(cc, strings.ToLower(code), "IW-AAAA-BBBB-CCCC"); e != nil {
		t.Fatal(e)
	}
	if CheckCode(cc, other, "IW-AAAA-BBBB-CCCC") != ErrCode {
		t.Fatal("wrong code accepted")
	}
	if CheckCode(cc, code, "IW-AAAA-BBBB-DDDD") != ErrCode {
		t.Fatal("code accepted for another software ID")
	}
}

func TestSignedFileRejectsTamperingAndPlainKeys(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	trusted := []string{base64.StdEncoding.EncodeToString(pub)}
	id := "IW-AAAA-BBBB-CCCC"
	conns := lines()
	if _, e := Sign(Profile{SoftwareID: id, Connections: conns}, priv); e == nil {
		t.Fatal("plain keys signed")
	}
	for i := range conns {
		conns[i].KeyObf, _ = ObfuscateKey(conns[i].Key, id)
		conns[i].Key = ""
	}
	data, e := Sign(Profile{SoftwareID: id, Customer: "客户 A", Connections: conns, ImageBackups: []string{"image-2"}}, priv)
	if e != nil || strings.Contains(string(data), "sk-") {
		t.Fatal("keys in clear text", e)
	}
	p, e := Verify(data, trusted)
	if e != nil || p.SoftwareID != id || p.TrialImages != 20 || p.Format != 2 {
		t.Fatal(p, e)
	}
	if k, _ := RevealKey(p.Connections[0].KeyObf, id); k != "sk-image-secret" {
		t.Fatal(k)
	}
	if _, e = RevealKey(p.Connections[0].KeyObf, "IW-ZZZZ-ZZZZ-ZZZZ"); e == nil {
		t.Fatal("key revealed with another ID")
	}
	tampered := strings.Replace(string(data), `"payload": "`, `"payload": "e`, 1)
	if _, e = Verify([]byte(tampered), trusted); e != ErrSignature {
		t.Fatal("tampered file accepted")
	}
	otherPub, _, _ := ed25519.GenerateKey(nil)
	if _, e = Verify(data, []string{base64.StdEncoding.EncodeToString(otherPub)}); e != ErrSignature {
		t.Fatal("untrusted signer accepted")
	}
}

func TestCheckLines(t *testing.T) {
	if e := CheckLines(lines(), []string{"image-2"}); e != nil {
		t.Fatal(e)
	}
	if CheckLines(lines(), []string{"llm-1"}) == nil {
		t.Fatal("LLM line accepted as image backup")
	}
	c := lines()
	c[0].Key = ""
	if CheckLines(c, nil) == nil {
		t.Fatal("missing key accepted")
	}
}

func TestExpiryNeedsFormat3AndOldFilesStillOpen(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	trusted := []string{base64.StdEncoding.EncodeToString(pub)}
	id := "IW-AAAA-BBBB-CCCC"
	conns := lines()
	for i := range conns {
		conns[i].KeyObf, _ = ObfuscateKey(conns[i].Key, id)
		conns[i].Key = ""
	}
	// No expiry: still written as format 2, so older apps open it.
	plain, _ := Sign(Profile{SoftwareID: id, Connections: conns}, priv)
	if !strings.Contains(string(plain), `"format": 2`) {
		t.Fatal("file without new fields not in format 2")
	}
	if p, e := Verify(plain, trusted); e != nil || p.ExpiresAt != "" {
		t.Fatal(p, e)
	}
	data, e := Sign(Profile{SoftwareID: id, Connections: conns, ExpiresAt: "2027-01-31T16:00:00+08:00"}, priv)
	if e != nil || !strings.Contains(string(data), `"format": 3`) {
		t.Fatal("expiry not in format 3", e)
	}
	p, e := Verify(data, trusted)
	if e != nil || p.Format != 3 || p.ExpiresAt != "2027-01-31T08:00:00Z" {
		t.Fatal(p, e)
	}
	if _, e = Sign(Profile{SoftwareID: id, Connections: conns, ExpiresAt: "next month"}, priv); e == nil {
		t.Fatal("bad expiry signed")
	}
	// The outer format must match the signed one: a format 3 payload relabelled as 2 is refused.
	relabelled := strings.Replace(string(data), `"format": 3`, `"format": 2`, 1)
	if _, e = Verify([]byte(relabelled), trusted); e != ErrSignature {
		t.Fatal("relabelled file accepted")
	}
	future := strings.Replace(string(data), `"format": 3`, `"format": 5`, 1)
	if _, e = Verify([]byte(future), trusted); e != ErrSignature {
		t.Fatal("unknown format accepted")
	}
	tooOld := strings.Replace(string(data), `"format": 3`, `"format": 1`, 1)
	if _, e = Verify([]byte(tooOld), trusted); e != ErrSignature {
		t.Fatal("format below MinFormat accepted")
	}
}

func TestAsyncProtocolNeedsFormat3(t *testing.T) {
	_, priv, _ := ed25519.GenerateKey(nil)
	id := "IW-AAAA-BBBB-CCCC"
	conns := lines()
	for i := range conns {
		conns[i].KeyObf, _ = ObfuscateKey(conns[i].Key, id)
		conns[i].Key = ""
	}
	conns[0].Protocol = "openai-images"
	if data, _ := Sign(Profile{SoftwareID: id, Connections: conns}, priv); !strings.Contains(string(data), `"format": 2`) {
		t.Fatal("default protocol raised the format")
	}
	conns[0].Protocol = "async-jobs"
	if data, _ := Sign(Profile{SoftwareID: id, Connections: conns}, priv); !strings.Contains(string(data), `"format": 3`) {
		t.Fatal("async line not in format 3")
	}
}

func obfuscatedLines(id string, extra ...Connection) []Connection {
	conns := append(lines(), extra...)
	for i := range conns {
		conns[i].KeyObf, _ = ObfuscateKey(conns[i].Key, id)
		conns[i].Key = ""
	}
	return conns
}

func TestVideoLinesAndTrialNeedFormat4OnDemand(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	trusted := []string{base64.StdEncoding.EncodeToString(pub)}
	id := "IW-AAAA-BBBB-CCCC"

	// Non-video profile with TrialVideoClips == 0 stays Format 2 (or 3 with expiry).
	noVideo := obfuscatedLines(id)
	f2, e := Sign(Profile{SoftwareID: id, Connections: noVideo, TrialVideoClips: 0}, priv)
	if e != nil || !strings.Contains(string(f2), `"format": 2`) {
		t.Fatalf("non-video profile should stay format 2, got err=%v", e)
	}
	f3, e := Sign(Profile{SoftwareID: id, Connections: noVideo, ExpiresAt: "2027-01-31T16:00:00Z"}, priv)
	if e != nil || !strings.Contains(string(f3), `"format": 3`) {
		t.Fatalf("non-video profile with expiry should stay format 3, got err=%v", e)
	}

	// TrialVideoClips > 0 triggers Format 4 even without video connections.
	f4Trial, e := Sign(Profile{SoftwareID: id, Connections: noVideo, TrialVideoClips: 2}, priv)
	if e != nil || !strings.Contains(string(f4Trial), `"format": 4`) {
		t.Fatalf("TrialVideoClips > 0 should use format 4, got err=%v", e)
	}
	pTrial, e := Verify(f4Trial, trusted)
	if e != nil || pTrial.Format != 4 || pTrial.TrialVideoClips != 2 {
		t.Fatalf("verify format 4 trial failed: p=%+v err=%v", pTrial, e)
	}

	// Video connection with TrialVideoClips == 0 triggers Format 4 and preserves 0 (does NOT default to 2).
	withVideo := obfuscatedLines(id,
		Connection{Slot: "video-1", Kind: "video", Name: "视频线路 1", BaseURL: "https://example.com/v1", Model: "h3-enhanced-fast", Resolution: "768p", UsageURL: "https://example.com/v1/usage", Key: "sk-video-1"},
		Connection{Slot: "video-2", Kind: "video", Name: "视频线路 2", BaseURL: "https://example.com/v1", Model: "h3-turbo", Resolution: "480p", Key: "sk-video-2"},
	)
	f4Zero, e := Sign(Profile{SoftwareID: id, Connections: withVideo, TrialVideoClips: 0}, priv)
	if e != nil || !strings.Contains(string(f4Zero), `"format": 4`) {
		t.Fatalf("video line should use format 4, got err=%v", e)
	}
	pZero, e := Verify(f4Zero, trusted)
	if e != nil || pZero.Format != 4 || pZero.TrialVideoClips != 0 {
		t.Fatalf("TrialVideoClips=0 must stay 0 after Verify, got %d (err=%v)", pZero.TrialVideoClips, e)
	}
	if len(pZero.Connections) != 5 || pZero.Connections[3].Resolution != "768p" || pZero.Connections[4].Resolution != "480p" {
		t.Fatalf("video connection fields did not round-trip: %+v", pZero.Connections)
	}

	// Negative TrialVideoClips is clamped to 0 on Verify.
	fNeg, e := Sign(Profile{SoftwareID: id, Connections: withVideo, TrialVideoClips: -3}, priv)
	if e != nil {
		t.Fatal(e)
	}
	pNeg, e := Verify(fNeg, trusted)
	if e != nil || pNeg.TrialVideoClips != 0 {
		t.Fatalf("negative TrialVideoClips should clamp to 0, got %d (err=%v)", pNeg.TrialVideoClips, e)
	}

	// Format 4 relabelled as 3 must be rejected.
	relabelled := strings.Replace(string(f4Zero), `"format": 4`, `"format": 3`, 1)
	if _, e = Verify([]byte(relabelled), trusted); e != ErrSignature {
		t.Fatalf("relabelled format 4 accepted: %v", e)
	}
}

func TestCheckLinesVideoSlots(t *testing.T) {
	v1 := Connection{Slot: "video-1", Kind: "video", Name: "视频 1", BaseURL: "https://example.com/v1", Model: "h3-enhanced-fast", Resolution: "768p", Key: "sk-v1"}
	v2 := Connection{Slot: "video-2", Kind: "video", Name: "视频 2", BaseURL: "https://example.com/v1", Model: "h3-turbo", Resolution: "1080p", KeyObf: "obf-v2"}

	// Valid: neither video slot, video-1 only, video-1 + video-2, empty resolution.
	if e := CheckLines(lines(), nil); e != nil {
		t.Fatalf("no video lines should be valid: %v", e)
	}
	if e := CheckLines(append(lines(), v1), nil); e != nil {
		t.Fatalf("video-1 only should be valid: %v", e)
	}
	if e := CheckLines(append(lines(), v1, v2), nil); e != nil {
		t.Fatalf("video-1 + video-2 should be valid: %v", e)
	}
	v1NoRes := v1
	v1NoRes.Resolution = ""
	if e := CheckLines(append(lines(), v1NoRes), nil); e != nil {
		t.Fatalf("empty resolution should be valid: %v", e)
	}

	// Invalid: video-2 without video-1.
	if e := CheckLines(append(lines(), v2), nil); e == nil {
		t.Fatal("video-2 without video-1 should be rejected")
	}

	// Invalid: video kind in non-video slot, or non-video kind in video slot.
	badSlot := v1
	badSlot.Slot = "video-3"
	if e := CheckLines(append(lines(), badSlot), nil); e == nil {
		t.Fatal("video-3 slot should be rejected")
	}
	wrongKindSlot := Connection{Slot: "video-1", Kind: "image", BaseURL: "https://example.com/v1", Model: "m", Key: "sk"}
	if e := CheckLines(append(lines(), wrongKindSlot), nil); e == nil {
		t.Fatal("image kind in video-1 slot should be rejected")
	}
	wrongKind := Connection{Slot: "image-3", Kind: "video", BaseURL: "https://example.com/v1", Model: "m", Key: "sk"}
	if e := CheckLines(append(lines(), wrongKind), nil); e == nil {
		t.Fatal("video kind in image-3 slot should be rejected")
	}

	// Invalid: incomplete video connection (missing BaseURL, Model, or Key) and duplicate slot.
	noURL := v1
	noURL.BaseURL = ""
	if e := CheckLines(append(lines(), noURL), nil); e == nil {
		t.Fatal("video line missing BaseURL should be rejected")
	}
	noModel := v1
	noModel.Model = ""
	if e := CheckLines(append(lines(), noModel), nil); e == nil {
		t.Fatal("video line missing Model should be rejected")
	}
	noKey := v1
	noKey.Key = ""
	if e := CheckLines(append(lines(), noKey), nil); e == nil {
		t.Fatal("video line missing Key should be rejected")
	}
	if e := CheckLines(append(lines(), v1, v1), nil); e == nil {
		t.Fatal("duplicate video-1 should be rejected")
	}

	// Invalid: malformed Resolution.
	for _, badRes := range []string{"768", "480P", "hd", "99p", "12345p"} {
		bad := v1
		bad.Resolution = badRes
		if e := CheckLines(append(lines(), bad), nil); e == nil {
			t.Fatalf("bad resolution %q should be rejected", badRes)
		}
	}

	// Invalid: video slot listed in imageBackups.
	if e := CheckLines(append(lines(), v1), []string{"video-1"}); e == nil {
		t.Fatal("video-1 in imageBackups should be rejected")
	}
}
