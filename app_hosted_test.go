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

// The bound methods that answer the page without shown (app_hosted.go), and why
// each names no line.
var servedAsItIs = map[string]string{
	"PlanFilm":                "what is on the canvas, joined on this computer",
	"StartFilm":               "a film made on this computer",
	"CanvasFilmStates":        "films made on this computer",
	"CanvasFilmsCurrent":      "ids of films made on this computer",
	"ImportMusic":             "a file of the person's",
	"ComponentStatus":         "the 成片组件, downloaded from the program's own release",
	"DownloadComponent":       "the 成片组件, downloaded from the program's own release",
	"CancelComponentDownload": "the 成片组件, downloaded from the program's own release",

	// Answers that are not records: nothing a service said is in them.
	"InterfaceLanguage": "a setting", "Appearance": "a setting", "SystemAppearance": "a setting of Windows",
	"GetGuideMode": "a setting", "SmartMode": "a setting", "ImageConcurrency": "a setting",
	"Submit": "the new task's id", "Retry": "the new task's id", "NudgeMoodImage": "the new task's id",
	"RefineAgentImage": "the new task's id", "SubmitSuite": "the new batch's id",
	"StartAgentAnalysis": "the run's id", "StartSmartGeneration": "the run's id", "ContinueSmartGeneration": "the run's id",
	"RetryFailedAgentImages": "a count", "UpdateAssets": "a count",
	"ExportBatchToPath": "a count", "ExportRecentToPath": "a count", "ExportAssetsToPath": "a count",
	"ExportGatewayCallsToPath": "a count (the rows of the file go through hideLines)",
	"ExportLLMCallsToPath":     "a count (the rows of the file go through hideLines)",
	"ExportAsset":              "whether a file was written", "Backup": "whether a file was written", "Restore": "whether a backup was put back",
	"ChooseDataDirectory": "a path the person picked", "ChooseExportPath": "a path the person picked",
	"ChooseCustomerFile": "a path the person picked", "ChooseDiagnosticsPath": "a path the person picked",
	"ChooseMusicFile": "a path the person picked", "ChooseSkillSource": "a path the person picked",
	"ChooseFeedbackPath": "a path the person picked", "ChooseClipPath": "a path the person picked",
	"ChooseMCPFolder":      "a path the person picked",
	"ReadAsset":            "picture data, too large to copy for every picture shown, and no text",
	"ScriptFingerprint":    "a hash of text the person wrote",
	"ListConnectionModels": "model names; the hosted edition lists no models of a line (the page has no such button there)",
	"SkillCategories":      "names of skill folders",
	"AssistTranscribe":     "what the person said; refused in the hosted edition",
	"AssistToolNames":      "names in the program",
	"AssistKeepPicture":    "the id of a picture kept in memory; refused in the hosted edition",
	"MCPToken":             "the token of the 外部工具连接, which no customer edition has",
}

// Every bound method that answers the page with anything but an error serves it through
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
			answers := false
			for _, result := range f.Type.Results.List {
				answers = answers || text(result.Type) != "error"
			}
			if !answers || servedAsItIs[f.Name.Name] != "" {
				continue
			}
			seen++
			if !strings.Contains(text(f.Body), "shown(a, ") {
				t.Errorf("%s: %s answers the page without shown: serve the answer through shown, or name it in servedAsItIs with the reason it can hold no line's address", name, f.Name.Name)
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
