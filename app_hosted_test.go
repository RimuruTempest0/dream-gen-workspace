package main

import (
	"bytes"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The bound methods that answer with a record and hand it over as it is, and why
// each names no line.
var servedAsItIs = map[string]string{
	"PlanFilm":                "what is on the canvas, joined on this computer",
	"StartFilm":               "a film made on this computer",
	"CanvasFilmStates":        "films made on this computer",
	"ImportMusic":             "a file of the person's",
	"ComponentStatus":         "the 成片组件, downloaded from the program's own release",
	"DownloadComponent":       "the 成片组件, downloaded from the program's own release",
	"CancelComponentDownload": "the 成片组件, downloaded from the program's own release",
}

// Every bound method that answers the page with a record serves it through
// shown (app_hosted.go), so that a new one cannot show a hosted customer the
// address of a provider's line. What the calls then answer is tested with the
// lines failing (app_hosted_lines_test.go).
func TestEveryBoundAnswerIsServedThroughShown(t *testing.T) {
	files, e := filepath.Glob("app*.go")
	if e != nil {
		t.Fatal(e)
	}
	seen := 0
	for _, name := range files {
		// The desktop QA hooks are not in the program customers get.
		if strings.HasSuffix(name, "_test.go") || strings.Contains(name, "qa") {
			continue
		}
		set := token.NewFileSet()
		file, e := parser.ParseFile(set, name, nil, 0)
		if e != nil {
			t.Fatal(e)
		}
		text := func(node any) string {
			var b bytes.Buffer
			if e := printer.Fprint(&b, set, node); e != nil {
				t.Fatal(e)
			}
			return b.String()
		}
		for _, decl := range file.Decls {
			f, ok := decl.(*ast.FuncDecl)
			if !ok || f.Recv == nil || !f.Name.IsExported() || f.Type.Results == nil || text(f.Recv.List[0].Type) != "*App" {
				continue
			}
			record := false
			for _, result := range f.Type.Results.List {
				record = record || strings.Contains(text(result.Type), "core.")
			}
			if !record || servedAsItIs[f.Name.Name] != "" {
				continue
			}
			seen++
			if !strings.Contains(text(f.Body), "shown(a, ") {
				t.Errorf("%s: %s answers with a record that does not go through shown", name, f.Name.Name)
			}
		}
	}
	if seen < 80 {
		t.Fatal("too few methods read:", seen)
	}
	main, e := os.ReadFile("main.go")
	if e != nil {
		t.Fatal(e)
	}
	if !strings.Contains(string(main), "ErrorFormatter: app.pageError") {
		t.Error("main.go does not serve refused calls through pageError")
	}
}
