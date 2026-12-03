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
	reTSVarKey      = regexp.MustCompile(`["'](--[A-Za-z0-9_-]+)["']\s*:|\[\s*["'](--[A-Za-z0-9_-]+)["'](?:\s+as\s+[A-Za-z0-9_]+)?\s*\]\s*[:=]`)
	reCSSComment    = regexp.MustCompile(`(?s)/\*.*?\*/`)
	reCSSVarDecl    = regexp.MustCompile(`(--[A-Za-z0-9_-]+)\s*:`)
	reCSSVarUse     = regexp.MustCompile(`var\(\s*(--[A-Za-z0-9_-]+)`)
	reCSSRule       = regexp.MustCompile(`(?s)([^{}]+)\{([^{}]*)\}`)
	reOutlineNone   = regexp.MustCompile(`(?i)\boutline\s*:\s*(none|0)\b`)
	reBareModalWrap = regexp.MustCompile(`\.querySelector\s*\(\s*["']\.ant-modal-wrap["']\s*\)`)
)

type sourceFile struct {
	path    string
	content string
}

func readCSSFiles(t *testing.T) []sourceFile {
	t.Helper()
	var paths []string
	rootCSS := filepath.Join("frontend", "src", "styles.css")
	if _, e := os.Stat(rootCSS); e == nil {
		paths = append(paths, rootCSS)
	}
	err := filepath.WalkDir(filepath.Join("frontend", "src", "styles"), func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && strings.HasSuffix(d.Name(), ".css") {
			paths = append(paths, path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk styles: %v", err)
	}
	out := make([]sourceFile, 0, len(paths))
	for _, path := range paths {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read %s: %v", path, err)
		}
		out = append(out, sourceFile{path: path, content: string(b)})
	}
	return out
}

func walkFrontendTS(t *testing.T) []sourceFile {
	t.Helper()
	var out []sourceFile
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
		out = append(out, sourceFile{path: path, content: string(b)})
		return nil
	})
	if err != nil {
		t.Fatalf("walk frontend/src: %v", err)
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

	cssList := readCSSFiles(t)
	for _, f := range cssList {
		for _, m := range reCSSVarDecl.FindAllStringSubmatch(f.content, -1) {
			defined[m[1]] = true
		}
	}

	for _, f := range walkFrontendTS(t) {
		for _, m := range reSetPropVar.FindAllStringSubmatch(f.content, -1) {
			defined[m[1]] = true
		}
		for _, m := range reTSVarKey.FindAllStringSubmatch(f.content, -1) {
			if m[1] != "" {
				defined[m[1]] = true
			} else if m[2] != "" {
				defined[m[2]] = true
			}
		}
	}

	for _, f := range cssList {
		clean := reCSSComment.ReplaceAllString(f.content, "")
		for _, m := range reCSSVarUse.FindAllStringSubmatch(clean, -1) {
			if !defined[m[1]] {
				t.Errorf("%s references undefined CSS variable %s (check tokens.ts / CSS declarations)", f.path, m[1])
			}
		}
	}
}

func TestCSSOutlineNoneHasFocusVisible(t *testing.T) {
	for _, f := range readCSSFiles(t) {
		clean := reCSSComment.ReplaceAllString(f.content, "")
		rules := reCSSRule.FindAllStringSubmatch(clean, -1)

		hasVisibleFocus := map[string]bool{}
		for _, m := range rules {
			if reOutlineNone.MatchString(m[2]) {
				continue
			}
			for _, sel := range strings.Split(m[1], ",") {
				sel = strings.TrimSpace(sel)
				if strings.HasSuffix(sel, ":focus-visible") {
					hasVisibleFocus[strings.TrimSuffix(sel, ":focus-visible")] = true
				}
			}
		}

		for _, m := range rules {
			if !reOutlineNone.MatchString(m[2]) {
				continue
			}
			for _, sel := range strings.Split(m[1], ",") {
				sel = strings.TrimSpace(sel)
				if sel == "" || strings.HasPrefix(sel, "@") {
					continue
				}
				if strings.Contains(sel, ":focus-visible") {
					t.Errorf("%s hides outline directly on :focus-visible selector %q", f.path, sel)
					continue
				}
				base := strings.SplitN(sel, ":", 2)[0]
				if !hasVisibleFocus[base] {
					t.Errorf("%s hides outline on %q without a matching %s:focus-visible rule", f.path, sel, base)
				}
			}
		}
	}
}

func TestNoBareAntModalWrapQuerySelector(t *testing.T) {
	for _, f := range walkFrontendTS(t) {
		if reBareModalWrap.MatchString(f.content) {
			t.Errorf("%s uses bare querySelector(\".ant-modal-wrap\"); hidden Ant Design Modal wrappers stay in DOM — check computed display visibility", f.path)
		}
	}
}
