package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

var (
	reColorKey      = regexp.MustCompile(`(?m)^\s*([A-Za-z0-9_]+)\s*:`)
	reSetPropVar    = regexp.MustCompile(`setProperty\(\s*"(--[A-Za-z0-9_-]+)"`)
	reCSSVarDecl    = regexp.MustCompile(`(--[A-Za-z0-9_-]+)\s*:`)
	reTSVarLiteral  = regexp.MustCompile(`["'](--[A-Za-z0-9_-]+)["']`)
	reCSSVarUse     = regexp.MustCompile(`var\(\s*(--[A-Za-z0-9_-]+)`)
	reCSSRule       = regexp.MustCompile(`(?s)([^{}]+)\{([^{}]*)\}`)
	reOutlineNone   = regexp.MustCompile(`(?i)\boutline\s*:\s*(none|0)\b`)
	reBareModalWrap = regexp.MustCompile(`\.querySelector\s*\(\s*["']\.ant-modal-wrap["']\s*\)`)
)

func cssFiles(t *testing.T) []string {
	t.Helper()
	var out []string
	rootCSS := filepath.Join("frontend", "src", "styles.css")
	if _, e := os.Stat(rootCSS); e == nil {
		out = append(out, rootCSS)
	}
	err := filepath.WalkDir(filepath.Join("frontend", "src", "styles"), func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && strings.HasSuffix(d.Name(), ".css") {
			out = append(out, path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk styles: %v", err)
	}
	return out
}

func TestCSSCustomPropertiesAreDefined(t *testing.T) {
	defined := map[string]bool{}

	tokensBytes, err := os.ReadFile(filepath.Join("frontend", "src", "tokens.ts"))
	if err != nil {
		t.Fatalf("read tokens.ts: %v", err)
	}
	tokensText := string(tokensBytes)
	if idx := strings.Index(tokensText, "export const colors = {"); idx >= 0 {
		rest := tokensText[idx:]
		if end := strings.Index(rest, "};"); end > 0 {
			for _, m := range reColorKey.FindAllStringSubmatch(rest[:end], -1) {
				defined["--"+m[1]] = true
			}
		}
	}
	for _, m := range reSetPropVar.FindAllStringSubmatch(tokensText, -1) {
		defined[m[1]] = true
	}

	files := cssFiles(t)
	for _, path := range files {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read %s: %v", path, err)
		}
		for _, m := range reCSSVarDecl.FindAllStringSubmatch(string(b), -1) {
			defined[m[1]] = true
		}
	}

	err = filepath.WalkDir(filepath.Join("frontend", "src"), func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if !strings.HasSuffix(d.Name(), ".ts") && !strings.HasSuffix(d.Name(), ".tsx") {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for _, m := range reTSVarLiteral.FindAllStringSubmatch(string(b), -1) {
			defined[m[1]] = true
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk frontend/src: %v", err)
	}

	for _, path := range files {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read %s: %v", path, err)
		}
		for _, m := range reCSSVarUse.FindAllStringSubmatch(string(b), -1) {
			if !defined[m[1]] {
				t.Errorf("%s references undefined CSS variable %s (check tokens.ts / CSS declarations)", path, m[1])
			}
		}
	}
}

func TestCSSOutlineNoneHasFocusVisible(t *testing.T) {
	for _, path := range cssFiles(t) {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read %s: %v", path, err)
		}
		text := string(b)
		for _, m := range reCSSRule.FindAllStringSubmatch(text, -1) {
			selectors, body := m[1], m[2]
			if !reOutlineNone.MatchString(body) {
				continue
			}
			for _, sel := range strings.Split(selectors, ",") {
				sel = strings.TrimSpace(sel)
				if sel == "" || strings.HasPrefix(sel, "@") {
					continue
				}
				base := strings.SplitN(sel, ":", 2)[0]
				if !strings.Contains(text, base+":focus-visible") {
					t.Errorf("%s hides outline on %q without a matching %s:focus-visible rule", path, sel, base)
				}
			}
		}
	}
}

func TestNoBareAntModalWrapQuerySelector(t *testing.T) {
	err := filepath.WalkDir(filepath.Join("frontend", "src"), func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if !strings.HasSuffix(d.Name(), ".ts") && !strings.HasSuffix(d.Name(), ".tsx") {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if reBareModalWrap.Match(b) {
			t.Errorf("%s uses bare querySelector(\".ant-modal-wrap\"); hidden Ant Design Modal wrappers stay in DOM — check visibility via isCanvasModalOpen", path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk frontend/src: %v", err)
	}
}
