package core

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"imageworkbench/internal/license"
)

// What the page is served of texts kept from earlier versions and of 创作's
// runs (the agent program is a stand-in): the calls the program makes on failing
// lines are tried one by one in app_hosted_lines_test.go.
func TestHostedPageIsServedNoAddressOfARunOrAStoredTask(t *testing.T) {
	const domain, other = "provider.example", "upstream.example"
	reason := `API Error: Post "https://llm.` + domain + `/v1/messages": tls: failed to verify certificate: x509: certificate is valid for gw.` + other + `, api.` + other + `, not llm.` + domain + `。请检查网络`
	for _, mode := range []string{"trial", "active"} {
		t.Run(mode, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			llm := saveLLM(t, s, "https://llm."+domain+"/v1")
			image := saveConnection(t, s, "https://image."+domain+":8443/v1")
			changeConnection(t, s, llm.ID, func(c *Connection) { c.Managed = "llm-1" })
			changeConnection(t, s, image.ID, func(c *Connection) { c.Managed = "image-1" })
			old := Task{ID: "old", BatchID: "old", Status: "failed", CreatedAt: Now(), Connection: image,
				Error:      `Post "https://image.` + domain + `:8443/v1/images/generations": EOF`,
				Diagnostic: GenerationDiagnostic{RequestURL: "https://image." + domain + ":8443/v1/images/generations", NetworkError: "lookup image." + domain + ": no such host"}}
			if e := s.store.Put("task", old.ID, old); e != nil {
				t.Fatal(e)
			}
			// The same lines in an edition that is not hosted: served as kept.
			task, e := s.GetTask("old")
			if e != nil {
				t.Fatal(e)
			}
			if got := OnPage(s, task); !reflect.DeepEqual(got, task) || s.OnPageText(old.Error) != old.Error {
				t.Fatalf("%+v", got)
			}

			massMarket(t)
			s.mu.Lock()
			s.lic = licenseState{mode: mode, profile: &license.Profile{SoftwareID: "IW-PAGE", TrialImages: 9}}
			s.mu.Unlock()
			s.agentRunner = func(context.Context, agentInvocation) error { return errors.New(reason) }
			s.Start(func() {})
			id, e := s.StartAgentAnalysis(agentInput(llm, image))
			if e != nil {
				t.Fatal(e)
			}
			waitFor(t, "a failed run", func() bool {
				r, e := s.GetAgentRun(id)
				return e == nil && r.Status == "failed"
			})
			served := func(name string, v any) {
				t.Helper()
				b, e := json.Marshal(v)
				if e != nil {
					t.Fatal(e)
				}
				if strings.Contains(string(b), domain) || strings.Contains(string(b), other) {
					t.Errorf("%s names a line: %s", name, b)
				}
				if !strings.Contains(string(b), "[地址已隐藏]") {
					t.Errorf("%s says nothing was there: %s", name, b)
				}
			}
			run, e := s.GetAgentRun(id)
			if e != nil || !strings.Contains(run.Error, domain) {
				t.Fatal("the run does not quote the line:", run.Error, e)
			}
			served("GetAgentRun", OnPage(s, run))
			runs, e := s.ListAgentRuns(0, 20)
			if e != nil {
				t.Fatal(e)
			}
			served("ListAgentRuns", OnPage(s, runs))
			progress, e := s.CurrentSmartProgress()
			if e != nil {
				t.Fatal(e)
			}
			if b, _ := json.Marshal(OnPage(s, progress)); strings.Contains(string(b), domain) {
				t.Errorf("CurrentSmartProgress names a line: %s", b)
			}
			if task, e = s.GetTask("old"); e != nil {
				t.Fatal(e)
			}
			got := OnPage(s, task)
			served("GetTask", got)
			// The rest of the record is as it was, and what the program keeps
			// still has its address to send to.
			if got.ID != task.ID || got.Status != task.Status || got.CreatedAt != task.CreatedAt || got.Connection.Model != task.Connection.Model {
				t.Errorf("%+v", got)
			}
			if !strings.Contains(task.Connection.BaseURL, domain) || !strings.Contains(task.Error, domain) {
				t.Error("the record the program keeps was changed:", task.Connection.BaseURL, task.Error)
			}
			text := s.OnPageText(reason)
			if strings.Contains(text, domain) || strings.Contains(text, other) || !strings.HasSuffix(text, "。请检查网络") {
				t.Error(text)
			}
		})
	}
}
