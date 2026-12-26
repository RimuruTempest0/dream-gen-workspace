package core

// The tools that cost money (see mcp.go). Two rules come before everything else:
// one requestID never pays twice, also with calls at the same time and after a
// restart, and the limits are never passed. Both hold because the replay check,
// the limits and the submission run in one s.mu section, and the request is
// remembered in the tasks' own transaction.

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	// mcpRetryKind (id: the taskID that was generated again) links it to the task
	// that replaced it, so retrying the old ID again works on the new one.
	mcpRetryKind = "mcp_retry"

	maxMCPPromptBytes  = 32000
	maxMCPRequestID    = 128
	maxMCPParamBytes   = 64
	maxMCPWaitSeconds  = 50
	defaultMCPRecent   = 10
	maxMCPRecent       = 50
	mcpPromptPreviewed = 80
	// mcpEstimateTasks is how many of the newest finished images the estimate reads.
	mcpEstimateTasks = 200
)

// mcpEstimateSQL is bounded, so a long history costs nothing under Service.mu.
const mcpEstimateSQL = `SELECT body FROM objects INDEXED BY task_status WHERE kind='task' AND ` + taskStatusExpr + `='succeeded' ORDER BY created DESC,id LIMIT ?`

// mcpWaitPoll is how often a waiting get_batch looks again; it holds no lock between.
var mcpWaitPoll = 250 * time.Millisecond

type mcpRetryLink struct {
	TaskID    string `json:"taskID"`
	BatchID   string `json:"batchID"`
	CreatedAt string `json:"createdAt"`
}

// ---- results -----------------------------------------------------------------

type mcpServiceRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type mcpEstimate struct {
	Images          int      `json:"images"`
	SecondsPerImage *int64   `json:"secondsPerImage"`
	Cost            *float64 `json:"cost"`
	CostUnit        string   `json:"costUnit"`
}

type mcpGeneratedImage struct {
	TaskID      string `json:"taskID"`
	PromptIndex int    `json:"promptIndex"`
	Status      string `json:"status"`
}

type mcpGenerated struct {
	BatchID   string              `json:"batchID,omitempty"`
	Reused    bool                `json:"reused"`
	Images    []mcpGeneratedImage `json:"images"`
	Service   mcpServiceRef       `json:"service"`
	Model     string              `json:"model"`
	Size      string              `json:"size"`
	Quality   string              `json:"quality"`
	Estimate  mcpEstimate         `json:"estimate"`
	UsedToday int                 `json:"usedToday"`
}

type mcpCounts struct {
	Succeeded int `json:"succeeded"`
	Failed    int `json:"failed"`
	Active    int `json:"active"`
	Blocked   int `json:"blocked"`
}

type mcpImageView struct {
	TaskID         string    `json:"taskID"`
	PromptIndex    int       `json:"promptIndex"`
	Status         string    `json:"status"`
	AssetIDs       []string  `json:"assetIDs"`
	Width          int       `json:"width"`
	Height         int       `json:"height"`
	SentPrompt     string    `json:"sentPrompt"`
	Attempts       int       `json:"attempts"`
	Error          *mcpError `json:"error"`
	ElapsedSeconds int64     `json:"elapsedSeconds"`
}

type mcpBatchView struct {
	BatchID string         `json:"batchID"`
	Done    bool           `json:"done"`
	Counts  mcpCounts      `json:"counts"`
	Images  []mcpImageView `json:"images"`
}

type mcpCancelled struct {
	Canceled int `json:"canceled"`
	Aborted  int `json:"aborted"`
	TooLate  int `json:"tooLate"`
	// AlreadyEnded had failed or been canceled before: nothing was left to stop.
	AlreadyEnded int    `json:"alreadyEnded"`
	Note         string `json:"note"`
}

// mcpAttemptRef names the newest attempt of an image in the details of an error.
type mcpAttemptRef struct {
	BatchID string `json:"batchID"`
	TaskID  string `json:"taskID"`
}

type mcpRetried struct {
	BatchID string `json:"batchID"`
	TaskID  string `json:"taskID"`
	Charged bool   `json:"charged"`
	// waiting: nothing was done yet, this is the answer instead (mcp_confirm.go).
	waiting *mcpAwaiting
}

type mcpRecentBatch struct {
	BatchID   string    `json:"batchID"`
	CreatedAt string    `json:"createdAt"`
	Prompt    string    `json:"prompt"`
	Counts    mcpCounts `json:"counts"`
	AssetIDs  []string  `json:"assetIDs"`
}

type mcpRecent struct {
	Batches []mcpRecentBatch `json:"batches"`
}

// ---- the tools ---------------------------------------------------------------

func mcpTaskTools() []mcpTool {
	text := func(description string) map[string]any {
		return map[string]any{"type": "string", "description": description}
	}
	requestID := map[string]any{"type": "string", "minLength": 1, "maxLength": maxMCPRequestID, "description": "防重复扣费的请求号，由调用方生成。参数不变时重复提交同一个请求号，只返回原来的结果，不会再次生成；换了参数要换请求号"}
	return []mcpTool{
		{
			name:        "generate_images",
			description: "提交生图任务，会产生费用。立即返回批次号，不等图片完成；之后用 get_batch 查结果。提示词原样发送给图片模型，不改写。超过单次或每日张数上限会被拒绝。不确定时可以先设 dryRun 为 true 只做检查和估算。图片模型失败时软件可能自动再发一次，也计入每日张数" + mcpConfirmHint,
			openWorld:   true,
			run:         runMCPGenerate,
			schema: toolSchema(map[string]any{
				"requestID":      requestID,
				"prompts":        map[string]any{"type": "array", "minItems": 1, "maxItems": maxMCPPerRequest, "items": text("一条提示词，不超过 32000 字节"), "description": "提示词，每条分别出图"},
				"countPerPrompt": map[string]any{"type": "integer", "minimum": 1, "maximum": maxMCPPerRequest, "default": 1, "description": "每条提示词出几张"},
				"references":     map[string]any{"type": "array", "maxItems": maxMCPReferences, "items": text("assetID"), "description": "参考图的 assetID，按给出的顺序发送"},
				"serviceID":      text("图片模型的 ID（list_image_services 返回）；省略时用默认的那个"),
				"model":          text("模型 ID；省略时用这个图片模型的默认模型"),
				"size":           map[string]any{"type": "string", "default": "auto", "description": "尺寸，例如 1536x1024；原样发给图片模型"},
				"quality":        map[string]any{"type": "string", "default": "auto", "description": "质量：auto、low、medium、high 或图片模型支持的其他值"},
				"projectName":    text("归到这个项目；没有同名项目时新建"),
				"dryRun":         map[string]any{"type": "boolean", "default": false, "description": "true 时只检查和估算，不提交、不花钱"},
			}, "requestID", "prompts"),
		},
		{
			name:        "get_batch",
			description: "查看一批图片的状态、结果和失败原因。done 为 true 表示没有任务还会自己继续。每张图只有一条，自动重试的多次尝试已合并，attempts 是尝试次数。status 为 unknown 时可能已经扣费",
			readOnly:    true,
			run:         runMCPGetBatch,
			schema: toolSchema(map[string]any{
				"batchID":     text("generate_images、retry_image 或 list_recent_batches 返回的批次号"),
				"waitSeconds": map[string]any{"type": "integer", "minimum": 0, "maximum": maxMCPWaitSeconds, "default": 0, "description": "大于 0 时等到全部结束或到时间再返回"},
			}, "batchID"),
		},
		{
			name:        "cancel_batch",
			destructive: true,
			description: "取消一批里还没完成的图片。没发出的直接取消；正在生成的中止等待，但图片模型仍可能生成并收费；已经返回结果的取消不了（tooLate），之前就失败或已取消的计入 alreadyEnded",
			run:         runMCPCancelBatch,
			schema:      toolSchema(map[string]any{"batchID": text("要取消的批次号")}, "batchID"),
		},
		{
			name:        "retry_image",
			description: "重试一张图，可能产生费用。保存失败（download_failed）只重新下载；暂停（blocked）继续原任务；失败、结果未知或已取消的会重新生成，计入每日张数，结果未知的可能因此收费两次。返回的 batchID 用 get_batch 查询，charged 表示这次是否会重新生成" + mcpConfirmHint,
			openWorld:   true,
			run:         runMCPRetryImage,
			schema:      toolSchema(map[string]any{"taskID": text("get_batch 返回的 taskID。重新生成时用这张图最后一次尝试的提示词：内容审核被拒后改写过的话，发送的是改写后的那条（见 sentPrompt）"), "requestID": requestID}, "taskID", "requestID"),
		},
		{
			name:        "list_recent_batches",
			description: "列出最近通过外部工具提交的批次（从新到旧），用于对话中断后找回之前的图",
			readOnly:    true,
			run:         runMCPRecentBatches,
			schema: toolSchema(map[string]any{
				"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": maxMCPRecent, "default": defaultMCPRecent, "description": "最多返回几批"},
			}),
		},
	}
}

// ---- shared helpers ----------------------------------------------------------

func mcpHash(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// mcpFingerprint covers the tool and its arguments with the defaults filled in.
func mcpFingerprint(tool string, args any) string {
	b, e := json.Marshal(args)
	if e != nil {
		panic(e)
	}
	return mcpHash(tool + "\n" + string(b))
}

// mcpSubmissionID keeps the callers' request IDs apart from the program's own in
// the submissions table (and within its length).
func mcpSubmissionID(requestID string) string { return "mcp:" + mcpHash(requestID) }

// mcpInternalLocked reports an unexpected error without its addresses and secrets.
func (s *Service) mcpInternalLocked(e error) *mcpError {
	return s.mcpFail(mcpInternal, s.mcpScrubberLocked().message(s.errText(e)))
}

func (s *Service) mcpNotReadyLocked(e error) *mcpError {
	return s.mcpFail(mcpNotReady, s.mcpScrubberLocked().message(s.errText(e)))
}

// mcpLoadLocked reads one record; found is false only when there is none. Any
// other failure is an error, so an unreadable record never counts as absent.
func (s *Service) mcpLoadLocked(kind, id string, into any) (found bool, err error) {
	e := s.store.Get(kind, id, into)
	if errors.Is(e, sql.ErrNoRows) {
		return false, nil
	}
	if e != nil {
		return false, s.mcpInternalLocked(e)
	}
	return true, nil
}

// mcpReplayLocked is what requestID was used for, if it was. The same ID with
// other arguments (or from the other tool) is a conflict.
func (s *Service) mcpReplayLocked(requestID, fingerprint string) (mcpRequest, bool, error) {
	var r mcpRequest
	found, e := s.mcpLoadLocked(mcpRequestKind, requestID, &r)
	if e != nil || !found {
		return r, false, e
	}
	if r.Fingerprint != fingerprint {
		return r, false, s.mcpFail(mcpRequestConflict, s.msg("mcpTask.conflict"))
	}
	return r, true, nil
}

// mcpBatchLocked is a batch a tool submitted; any other batch is not_found.
func (s *Service) mcpBatchLocked(id string) (mcpBatch, error) {
	var b mcpBatch
	found, e := s.mcpLoadLocked(mcpBatchKind, id, &b)
	if e == nil && !found {
		e = s.mcpFail(mcpNotFound, s.msg("mcpTask.batchNotFound"))
	}
	return b, e
}

func (s *Service) mcpBatchTasksLocked(batch string) (map[string]Task, error) {
	tasks, e := listTasksWhere(s.store, `json_extract(body,'$.batchID')=?`, batch)
	if e != nil {
		return nil, s.mcpInternalLocked(e)
	}
	out := make(map[string]Task, len(tasks))
	for _, t := range tasks {
		out[t.ID] = t
	}
	return out, nil
}

// mcpChain is the task from and the attempts the program made after it on its own
// (AutoRetriedAs, PolicyRetriedAs), oldest first; the last one is the current one.
func mcpChain(tasks map[string]Task, from string) []Task {
	t, ok := tasks[from]
	if !ok {
		return nil
	}
	chain, seen := []Task{t}, map[string]bool{from: true}
	for {
		next := Task{}
		for _, id := range []string{t.AutoRetriedAs, t.PolicyRetriedAs} {
			if x, ok := tasks[id]; ok && !seen[id] {
				next = x
				break
			}
		}
		// The app may have exited after it saved the new attempt and before it
		// saved the link on the old one: the new attempt still names the old.
		if next.ID == "" {
			for id, x := range tasks {
				if !seen[id] && (x.AutoRetryOf == t.ID || x.PolicyRetryOf == t.ID) && (next.ID == "" || attemptBefore(next, x)) {
					next = x
				}
			}
		}
		if next.ID == "" {
			return chain
		}
		t, seen[next.ID] = next, true
		chain = append(chain, t)
	}
}

// mcpReferencesLocked checks that every reference can still be sent.
func (s *Service) mcpReferencesLocked(ids []string) error {
	for _, id := range ids {
		var a Asset
		found, e := s.mcpLoadLocked("asset", id, &a)
		if e != nil {
			return e
		}
		if found {
			path, e := owned(s.store.Root, a.Path)
			if e == nil {
				var info os.FileInfo
				info, e = os.Stat(path)
				found = e == nil && info.Mode().IsRegular() && info.Size() <= MaxImageBytes
			} else {
				found = false
			}
		}
		if !found {
			return s.mcpFail(mcpNotFound, s.msg("mcpTask.reference", "id", id))
		}
	}
	return nil
}

// mcpTaskServiceLocked is the image service id names, if an image can be sent to it.
func (s *Service) mcpTaskServiceLocked(id string) (Connection, bool) {
	var c Connection
	if s.store.Get("connection", id, &c) != nil {
		return c, false
	}
	c = normalizeConnection(c)
	if c.Kind != "image" || (s.lic.mode == "trial" && !mainLine(c)) || (s.hostedLocked() && c.Managed == "") {
		return c, false
	}
	_, e := s.key(c.Credential)
	return c, e == nil
}

func (s *Service) mcpDailyLocked(n int) (used int, err error) {
	used, e := s.mcpUsedTodayLocked(time.Now())
	if e != nil {
		return 0, s.mcpInternalLocked(e)
	}
	if limit := s.mcpPreferencesLocked().DailyLimit; used+n > limit {
		return used, s.mcpFail(mcpDailyLimit, s.msg("mcpTask.dailyLimit", "used", used, "n", n, "max", limit))
	}
	return used, nil
}

// mcpEstimateLocked: the time from this folder's newest images and a price only
// where one was measured. It is no reason to refuse a request: what cannot be
// read stays null, and the error is always nil.
func (s *Service) mcpEstimateLocked(connectionID, model, size string, n int) (mcpEstimate, error) {
	out := mcpEstimate{Images: n}
	if size == "" {
		size = "auto"
	}
	if tasks, e := queryTasks(s.store, mcpEstimateSQL, mcpEstimateTasks); e == nil {
		if ms, samples := medianImageMS(tasks, model, size); samples > 0 {
			seconds := (ms + 500) / 1000
			out.SecondsPerImage = &seconds
		}
	}
	var c Connection
	costs := map[string]imageCost{}
	if s.store.Get("connection", connectionID, &c) == nil && c.Managed == "image-1" && s.store.Get("preferences", imageCostPrefKey, &costs) == nil {
		if v := costs[costKey(model, size)]; v.Images >= minCostSamples && v.Spent > 0 {
			cost := v.Spent / v.Images * float64(n)
			out.Cost, out.CostUnit = &cost, v.Unit
		}
	}
	return out, nil
}

// ---- generate_images ----------------------------------------------------------

type mcpGenerateArgs struct {
	RequestID      string   `json:"requestID"`
	Prompts        []string `json:"prompts"`
	CountPerPrompt *int     `json:"countPerPrompt"`
	References     []string `json:"references"`
	ServiceID      string   `json:"serviceID"`
	Model          string   `json:"model"`
	Size           string   `json:"size"`
	Quality        string   `json:"quality"`
	ProjectName    string   `json:"projectName"`
	DryRun         bool     `json:"dryRun"`
}

// mcpAsked is what a generate_images request asked for, with the defaults filled
// in: its fingerprint. An omitted service or model stays omitted, so a changed
// default is not a conflict.
type mcpAsked struct {
	Prompts        []string `json:"prompts"`
	CountPerPrompt int      `json:"countPerPrompt"`
	References     []string `json:"references"`
	ServiceID      string   `json:"serviceID"`
	Model          string   `json:"model"`
	Size           string   `json:"size"`
	Quality        string   `json:"quality"`
	ProjectName    string   `json:"projectName"`
}

func checkMCPRequestID(s *Service, id string) error {
	if n := utf8.RuneCountInString(id); n < 1 || n > maxMCPRequestID {
		return s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.requestID"))
	}
	return nil
}

func runMCPGenerate(_ context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var a mcpGenerateArgs
	if e := decodeMCPArgs(s, args, &a); e != nil {
		return mcpReply{}, e
	}
	invalid := func(message string) (mcpReply, error) {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, message)
	}
	if e := checkMCPRequestID(s, a.RequestID); e != nil {
		return mcpReply{}, e
	}
	if len(a.Prompts) < 1 {
		return invalid(s.msg("mcpTask.prompts"))
	}
	for i, prompt := range a.Prompts {
		if strings.TrimSpace(prompt) == "" || len(prompt) > maxMCPPromptBytes {
			return invalid(s.msg("mcpTask.prompt", "n", i+1))
		}
	}
	count := 1
	if a.CountPerPrompt != nil {
		count = *a.CountPerPrompt
	}
	if count < 1 {
		return invalid(s.msg("mcpTask.count"))
	}
	if len(a.References) > maxMCPReferences {
		return invalid(s.msg("mcpTask.references"))
	}
	if a.Size == "" {
		a.Size = "auto"
	}
	if a.Quality == "" {
		a.Quality = "auto"
	}
	if len(a.Size) > maxMCPParamBytes {
		return invalid(s.msg("mcpTask.tooLong", "name", "size"))
	}
	if len(a.Quality) > maxMCPParamBytes {
		return invalid(s.msg("mcpTask.tooLong", "name", "quality"))
	}
	if a.References == nil {
		a.References = []string{}
	}
	fingerprint := mcpFingerprint("generate_images", mcpAsked{a.Prompts, count, a.References, a.ServiceID, a.Model, a.Size, a.Quality, a.ProjectName})

	// One section from here to the submission: nothing can slip between the
	// replay check, the limits and the tasks.
	s.mu.Lock()
	defer s.mu.Unlock()
	var out mcpGenerated
	var e error
	replay := false
	var request mcpRequest
	if !a.DryRun {
		if request, replay, e = s.mcpReplayLocked(a.RequestID, fingerprint); e != nil {
			return mcpReply{}, e
		}
	}
	var waiting *mcpAwaiting
	switch {
	case replay:
		out, e = s.mcpReusedLocked(request.BatchID)
	case a.DryRun:
		out, e = s.mcpSubmitLocked(a, count, fingerprint, false)
	default:
		waiting, out, e = s.mcpSubmitOrHoldLocked(a, count, fingerprint)
	}
	if e != nil {
		return mcpReply{}, e
	}
	if waiting != nil {
		return mcpReply{data: *waiting}, nil
	}
	return mcpReply{data: out, batchID: out.BatchID}, nil
}

// mcpReusedLocked answers a repeated request with the batch it made the first time.
func (s *Service) mcpReusedLocked(batchID string) (mcpGenerated, error) {
	out := mcpGenerated{BatchID: batchID, Reused: true, Images: []mcpGeneratedImage{}}
	batch, e := s.mcpBatchLocked(batchID)
	if e != nil {
		return out, e
	}
	tasks, e := s.mcpBatchTasksLocked(batchID)
	if e != nil {
		return out, e
	}
	var first Task
	for _, image := range batch.Images {
		chain := mcpChain(tasks, image.TaskID)
		if len(chain) == 0 {
			continue
		}
		if first.ID == "" {
			first = chain[0]
		}
		last := chain[len(chain)-1]
		out.Images = append(out.Images, mcpGeneratedImage{last.ID, image.PromptIndex, last.Status})
	}
	out.Service = mcpServiceRef{first.Connection.ID, first.Connection.Name}
	out.Model, out.Size, out.Quality = first.Model, first.Size, first.Quality
	out.Estimate = mcpEstimate{Images: len(batch.Images)}
	// How long it takes is of use only while something is still being made.
	if slices.ContainsFunc(out.Images, func(i mcpGeneratedImage) bool { return active(i.Status) }) {
		if out.Estimate, e = s.mcpEstimateLocked(first.Connection.ID, first.Model, first.Size, len(batch.Images)); e != nil {
			return out, e
		}
	}
	out.UsedToday, e = s.mcpUsedTodayLocked(time.Now())
	if e != nil {
		return out, s.mcpInternalLocked(e)
	}
	return out, nil
}

// mcpSubmitLocked checks a new request and, unless it is a dry run or checkOnly
// (the user is asked first), submits it.
func (s *Service) mcpSubmitLocked(a mcpGenerateArgs, count int, fingerprint string, checkOnly bool) (mcpGenerated, error) {
	out := mcpGenerated{Images: []mcpGeneratedImage{}, Size: a.Size, Quality: a.Quality}
	if !s.mcpAvailableLocked() || s.ctx.Err() != nil {
		return out, s.mcpFail(mcpNotReady, s.msg("mcpTask.unavailable"))
	}
	var c Connection
	var ok bool
	if a.ServiceID == "" {
		if c, ok = s.mcpDefaultServiceLocked(); !ok {
			return out, s.mcpFail(mcpNotReady, s.msg("mcpTask.noService"))
		}
		// A key saved under another Windows account can no longer be read.
		if _, e := s.key(c.Credential); e != nil {
			return out, s.mcpNotReadyLocked(e)
		}
	} else if c, ok = s.mcpTaskServiceLocked(a.ServiceID); !ok {
		return out, s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.serviceID"))
	}
	model := strings.TrimSpace(a.Model)
	if model == "" {
		model = strings.TrimSpace(c.Model)
	}
	if model == "" {
		return out, s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.noModel"))
	}
	if e := s.mcpReferencesLocked(a.References); e != nil {
		return out, e
	}
	// Bounded before multiplying, so a huge count cannot wrap around the limit.
	total := len(a.Prompts) * min(count, 1<<20)
	if limit := s.mcpPreferencesLocked().MaxPerRequest; total > limit {
		return out, s.mcpFail(mcpRequestLimit, s.msg("mcpTask.requestLimit", "n", total, "max", limit))
	}
	used, e := s.mcpDailyLocked(total)
	if e != nil {
		return out, e
	}
	if e = s.ensureCanGenerateLocked(total, c.ID); e != nil {
		return out, s.mcpNotReadyLocked(e)
	}
	out.Service, out.Model, out.UsedToday = mcpServiceRef{c.ID, c.Name}, model, used
	if out.Estimate, e = s.mcpEstimateLocked(c.ID, model, a.Size, total); e != nil {
		return out, e
	}
	in := GenerateInput{RequestID: mcpSubmissionID(a.RequestID), ConnectionID: c.ID, Model: model, Prompts: a.Prompts, Count: count, References: a.References, Size: a.Size, Quality: a.Quality, origin: originMCP}
	if a.DryRun || checkOnly {
		in.checkOnly = true
		if _, e = s.submit(in); e != nil {
			return out, s.mcpInternalLocked(e)
		}
		return out, nil
	}
	// The project is looked up or made only now that nothing else can refuse.
	created := ""
	if name := strings.TrimSpace(a.ProjectName); name != "" {
		projects, e := List[Project](s.store, "project")
		if e != nil {
			return out, s.mcpInternalLocked(e)
		}
		for _, p := range projects {
			if p.Name == name {
				in.ProjectID = p.ID
				break
			}
		}
		if in.ProjectID == "" {
			p := Project{ID: NewID(), Name: name, CreatedAt: Now()}
			if e = s.store.Put("project", p.ID, p); e != nil {
				return out, s.mcpInternalLocked(e)
			}
			in.ProjectID, created = p.ID, p.ID
		}
	}
	batch := ""
	in.records = func(id string, tasks []Task) []storeRecord {
		batch = id
		images := make([]mcpBatchImage, len(tasks))
		for i, t := range tasks {
			images[i] = mcpBatchImage{TaskID: t.ID, PromptIndex: i / count}
			out.Images = append(out.Images, mcpGeneratedImage{t.ID, i / count, t.Status})
		}
		return []storeRecord{
			{mcpRequestKind, a.RequestID, mcpRequest{Fingerprint: fingerprint, BatchID: id, CreatedAt: Now()}},
			{mcpBatchKind, id, mcpBatch{ID: id, Images: images, CreatedAt: Now()}},
		}
	}
	saved, e := s.submit(in)
	if e == nil && saved != batch {
		// The submission ID is taken but its request record is gone: nothing was
		// saved, and another batch must not be passed off as this one.
		e = s.fail("mcpTask.lostRecord")
	}
	if e != nil {
		if created != "" {
			_ = s.store.Delete("project", created)
		}
		return out, s.mcpInternalLocked(e)
	}
	out.BatchID = batch
	if out.UsedToday, e = s.mcpUsedTodayLocked(time.Now()); e != nil {
		// The images are queued: the answer must not look like a failure.
		out.UsedToday = used + total
	}
	return out, nil
}

// ---- get_batch ----------------------------------------------------------------

// mcpWasSent: the request of t had gone out, or may have.
func mcpWasSent(t Task) bool {
	return t.Diagnostic.StartedAt != "" || t.Diagnostic.UpstreamJobID != ""
}

// mcpMayBeCharged: one of attempts ended without telling whether it was billed.
func mcpMayBeCharged(attempts []Task) bool {
	return slices.ContainsFunc(attempts, func(t Task) bool {
		return t.Status == "unknown" || (t.Status == "canceled" && mcpWasSent(t))
	})
}

// mcpRefusedRequest: the image model refused the request itself, so sending the
// same one again fails again. Balance, key, rate and time-out answers are not that.
func mcpRefusedRequest(t Task) bool {
	status := t.Diagnostic.HTTPStatus
	return status >= 400 && status < 500 && status != 408 && status != 409 && status != 425 && status != 429 && refusalOf(t) == ""
}

// mcpNoRetry makes e an error that calling retry_image is not the answer to.
func mcpNoRetry(e *mcpError, next string) *mcpError {
	e.Retryable, e.NextStep = false, next
	return e
}

// mcpUnresumableLocked: a paused image whose service was deleted or moved since
// can never be sent (see resumeBlockedLocked).
func (s *Service) mcpUnresumableLocked(t Task) bool {
	var c Connection
	e := s.store.Get("connection", t.Connection.ID, &c)
	return errors.Is(e, sql.ErrNoRows) || (e == nil && c.BaseURL != t.Connection.BaseURL)
}

// mcpImageLocked is one image as asked for: its newest attempt. scrub cleans
// error text.
func (s *Service) mcpImageLocked(chain []Task, promptIndex int, scrub func() mcpScrubber) mcpImageView {
	t := chain[len(chain)-1]
	v := mcpImageView{TaskID: t.ID, PromptIndex: promptIndex, Status: t.Status, AssetIDs: orEmpty(t.AssetIDs), SentPrompt: t.Prompt, Attempts: len(chain)}
	// A held attempt is still being rewritten: what was last sent is the one before.
	if t.Rewording && len(chain) > 1 {
		v.SentPrompt = chain[len(chain)-2].Prompt
	}
	if len(v.AssetIDs) > 0 {
		var a Asset
		if s.store.Get("asset", v.AssetIDs[0], &a) == nil {
			v.Width, v.Height = a.Width, a.Height
		}
	}
	elapsed := t.Diagnostic.ElapsedMS
	if t.Status == "submitting" || t.Status == "running" {
		if at, e := time.Parse(time.RFC3339Nano, t.Diagnostic.StartedAt); e == nil {
			elapsed = time.Since(at).Milliseconds()
		}
	}
	v.ElapsedSeconds = elapsed / 1000
	switch t.Status {
	case "failed":
		code, reason := mcpUpstreamError, s.msg("mcpTask.failed")
		if refusalOf(t) == "policy" {
			code = mcpContentRefused
		}
		if t.Error != "" {
			reason = scrub().message(t.Error)
		}
		v.Error = s.mcpFail(code, reason)
		if code == mcpUpstreamError && mcpRefusedRequest(t) {
			mcpNoRetry(v.Error, s.msg("mcpTask.next.refused"))
		}
	case "unknown":
		v.Error = mcpNoRetry(s.mcpFail(mcpUpstreamError, s.msg("mcpTask.unknown", "error", scrub().message(t.Error))), s.msg("mcpTask.next.unknown"))
	case "canceled":
		if mcpWasSent(t) {
			v.Error = mcpNoRetry(s.mcpFail(mcpUpstreamError, s.msg("mcpTask.canceledSent")), s.msg("mcpTask.next.unknown"))
		}
	case "blocked":
		if s.mcpUnresumableLocked(t) {
			v.Error = mcpNoRetry(s.mcpFail(mcpUpstreamError, s.msg("mcpTask.blockedGone", "error", scrub().message(t.Error))), s.msg("mcpTask.next.cancel"))
		} else {
			v.Error = s.mcpFail(mcpUpstreamError, s.msg("mcpTask.blocked", "error", scrub().message(t.Error)))
		}
	case "download_failed":
		if len(t.Results) == 0 {
			v.Error = mcpNoRetry(s.mcpFail(mcpUpstreamError, s.msg("mcpTask.downloadLost", "error", scrub().message(t.Error))), s.msg("mcpTask.next.again"))
		} else {
			v.Error = s.mcpFail(mcpUpstreamError, s.msg("mcpTask.downloadFailed", "error", scrub().message(t.Error)))
		}
	}
	// What an earlier attempt may have cost must not get lost behind the newest.
	// (A newest one that is unknown or was cancelled after sending says it itself.)
	if mcpMayBeCharged(chain[:len(chain)-1]) && !mcpMayBeCharged(chain[len(chain)-1:]) {
		switch {
		case v.Error != nil:
			v.Error.Message = s.msg("mcpTask.chargedBefore", "error", v.Error.Message)
			if t.Status == "failed" || t.Status == "blocked" {
				mcpNoRetry(v.Error, s.msg("mcpTask.next.checkFirst", "next", v.Error.NextStep))
			}
		case t.Status == "canceled":
			v.Error = mcpNoRetry(s.mcpFail(mcpUpstreamError, s.msg("mcpTask.chargedEarlier")), s.msg("mcpTask.next.unknown"))
		}
	}
	return v
}

// mcpReplacedLocked points the error of an image that was generated again, by
// retry_image or in the interface, at the newer attempt.
func (s *Service) mcpReplacedLocked(t Task, shown *mcpError) {
	var link mcpRetryLink
	if found, e := s.mcpLoadLocked(mcpRetryKind, t.ID, &link); e != nil || !found {
		return
	}
	if newest, e := s.mcpNewestLocked(t); e == nil && newest.ID != t.ID {
		mcpNoRetry(shown, s.msg("mcpTask.next.replaced")).Details = mcpAttemptRef{newest.BatchID, newest.ID}
	}
}

// mcpViewLocked is a batch as it is now, and the prompt it was asked with.
func (s *Service) mcpViewLocked(batch mcpBatch) (mcpBatchView, string, error) {
	view := mcpBatchView{BatchID: batch.ID, Images: []mcpImageView{}}
	tasks, e := s.mcpBatchTasksLocked(batch.ID)
	if e != nil {
		return view, "", e
	}
	var scrubber *mcpScrubber
	scrub := func() mcpScrubber {
		if scrubber == nil {
			// An old error may quote a service that was deleted or moved since.
			addresses := []string{}
			for _, t := range tasks {
				addresses = append(addresses, t.Connection.BaseURL)
			}
			c := s.mcpScrubberLocked(addresses...)
			scrubber = &c
		}
		return *scrubber
	}
	prompt := ""
	for _, image := range batch.Images {
		chain := mcpChain(tasks, image.TaskID)
		if len(chain) == 0 {
			continue
		}
		if prompt == "" {
			prompt = chain[0].Prompt
		}
		v := s.mcpImageLocked(chain, image.PromptIndex, scrub)
		if v.Error != nil {
			s.mcpReplacedLocked(chain[len(chain)-1], v.Error)
		}
		switch {
		case v.Status == "succeeded":
			view.Counts.Succeeded++
		case v.Status == "blocked":
			view.Counts.Blocked++
		case active(v.Status):
			view.Counts.Active++
		default:
			view.Counts.Failed++
		}
		view.Images = append(view.Images, v)
	}
	// A paused image does not continue by itself, so it counts as ended.
	view.Done = view.Counts.Active == 0
	return view, prompt, nil
}

// mcpView reads the batch under the lock, from the data folder of this moment.
func (s *Service) mcpView(batchID string) (mcpBatchView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	batch, e := s.mcpBatchLocked(batchID)
	if e != nil {
		return mcpBatchView{}, e
	}
	view, _, e := s.mcpViewLocked(batch)
	return view, e
}

func runMCPGetBatch(ctx context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var a struct {
		BatchID     string `json:"batchID"`
		WaitSeconds int    `json:"waitSeconds"`
	}
	if e := decodeMCPArgs(s, args, &a); e != nil {
		return mcpReply{}, e
	}
	if a.BatchID == "" {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.batchID"))
	}
	if a.WaitSeconds < 0 || a.WaitSeconds > maxMCPWaitSeconds {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.waitSeconds", "max", maxMCPWaitSeconds))
	}
	deadline := time.Now().Add(time.Duration(a.WaitSeconds) * time.Second)
	view, e := s.mcpView(a.BatchID)
	for e == nil && !view.Done && ctx.Err() == nil {
		left := time.Until(deadline)
		if left <= 0 {
			break
		}
		select {
		case <-ctx.Done():
		case <-s.ctx.Done():
			// The program is closing: answer with what was last seen.
			return mcpReply{data: view, batchID: a.BatchID}, nil
		case <-time.After(min(left, mcpWaitPoll)):
			view, e = s.mcpView(a.BatchID)
		}
	}
	if e != nil {
		return mcpReply{}, e
	}
	return mcpReply{data: view, batchID: a.BatchID}, nil
}

// ---- cancel_batch -------------------------------------------------------------

func runMCPCancelBatch(_ context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var a struct {
		BatchID string `json:"batchID"`
	}
	if e := decodeMCPArgs(s, args, &a); e != nil {
		return mcpReply{}, e
	}
	if a.BatchID == "" {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.batchID"))
	}
	// One lock over the whole chain: no attempt can be added or sent in between.
	s.mu.Lock()
	defer s.mu.Unlock()
	batch, e := s.mcpBatchLocked(a.BatchID)
	if e != nil {
		return mcpReply{}, e
	}
	tasks, e := s.mcpBatchTasksLocked(a.BatchID)
	if e != nil {
		return mcpReply{}, e
	}
	// stopped is, per task stopped now, whether its request had already gone out.
	stopped := map[string]bool{}
	for id, t := range tasks {
		switch t.Status {
		case "queued", "blocked", "submitting", "running":
		default:
			continue
		}
		// An async job accepted before a restart waits as "queued" but was sent.
		sent := t.Status == "submitting" || t.Status == "running" || t.Diagnostic.UpstreamJobID != ""
		if s.cancelTaskLocked(id) == nil {
			stopped[id] = sent
		}
	}
	var out mcpCancelled
	// earlier counts the images stopped now of which an earlier attempt may have been charged.
	earlier := 0
	for _, image := range batch.Images {
		chain := mcpChain(tasks, image.TaskID)
		if len(chain) == 0 {
			continue
		}
		newest := chain[len(chain)-1]
		switch sent, ok := stopped[newest.ID]; {
		case !ok && (newest.Status == "failed" || newest.Status == "canceled"):
			out.AlreadyEnded++
		case !ok:
			out.TooLate++
		case sent:
			out.Aborted++
		default:
			out.Canceled++
		}
		if _, ok := stopped[newest.ID]; ok && mcpMayBeCharged(chain[:len(chain)-1]) {
			earlier++
		}
	}
	switch {
	case out.Aborted > 0:
		out.Note = s.msg("mcpTask.note.sent", "n", out.Aborted)
		if earlier > 0 {
			out.Note += " " + s.msg("mcpTask.note.earlier", "n", earlier)
		}
	case earlier > 0:
		out.Note = s.msg("mcpTask.note.unsentEarlier", "n", earlier)
	case out.Canceled > 0:
		out.Note = s.msg("mcpTask.note.unsent")
	default:
		out.Note = s.msg("mcpTask.note.nothing")
	}
	return mcpReply{data: out, batchID: a.BatchID}, nil
}

// ---- retry_image --------------------------------------------------------------

// mcpNewestLocked is the current attempt for the image of t: through the automatic
// attempts and the ones retry_image made in later batches.
func (s *Service) mcpNewestLocked(t Task) (Task, error) {
	seen := map[string]bool{}
	for !seen[t.ID] {
		tasks, e := s.mcpBatchTasksLocked(t.BatchID)
		if e != nil {
			return t, e
		}
		for _, x := range mcpChain(tasks, t.ID) {
			t, seen[x.ID] = x, true
		}
		var link mcpRetryLink
		found, e := s.mcpLoadLocked(mcpRetryKind, t.ID, &link)
		if e != nil || !found || seen[link.TaskID] {
			return t, e
		}
		var next Task
		if found, e = s.mcpLoadLocked("task", link.TaskID, &next); e != nil || !found {
			return t, e
		}
		t = next
	}
	return t, nil
}

func runMCPRetryImage(_ context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var a struct {
		TaskID    string `json:"taskID"`
		RequestID string `json:"requestID"`
	}
	if e := decodeMCPArgs(s, args, &a); e != nil {
		return mcpReply{}, e
	}
	if a.TaskID == "" {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.taskID"))
	}
	if e := checkMCPRequestID(s, a.RequestID); e != nil {
		return mcpReply{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out, e := s.mcpRetryLocked(a.TaskID, a.RequestID, mcpFingerprint("retry_image", a.TaskID), false)
	if e != nil {
		return mcpReply{}, e
	}
	if out.waiting != nil {
		return mcpReply{data: *out.waiting}, nil
	}
	s.mcpDropLocked(a.RequestID) // done without asking: nothing left to answer
	return mcpReply{data: out, batchID: out.BatchID}, nil
}

// mcpRetryLocked: approved says the user has said yes to this very request.
func (s *Service) mcpRetryLocked(taskID, requestID, fingerprint string, approved bool) (mcpRetried, error) {
	var out mcpRetried
	request, replay, e := s.mcpReplayLocked(requestID, fingerprint)
	if e != nil {
		return out, e
	}
	if replay {
		return mcpRetried{BatchID: request.BatchID, TaskID: request.TaskID, Charged: request.Charged}, nil
	}
	if !approved {
		if out.waiting, e = s.mcpAnsweredLocked(requestID, fingerprint); e != nil || out.waiting != nil {
			return out, e
		}
	}
	if !s.mcpAvailableLocked() || s.ctx.Err() != nil {
		return out, s.mcpFail(mcpNotReady, s.msg("mcpTask.unavailable"))
	}
	var t Task
	found, e := s.mcpLoadLocked("task", taskID, &t)
	if e != nil {
		return out, e
	}
	var batch mcpBatch
	if found && t.Origin == originMCP {
		if found, e = s.mcpLoadLocked(mcpBatchKind, t.BatchID, &batch); e != nil {
			return out, e
		}
	} else {
		found = false
	}
	if !found {
		return out, s.mcpFail(mcpNotFound, s.msg("mcpTask.taskNotFound"))
	}
	if t, e = s.mcpNewestLocked(t); e != nil {
		return out, e
	}
	switch t.Status {
	case "download_failed":
		if len(t.Results) == 0 {
			return out, mcpNoRetry(s.mcpFail(mcpNotRetryable, s.msg("task.noResultLinks")), s.msg("mcpTask.next.again"))
		}
		return s.mcpContinueLocked(t, requestID, fingerprint, func() error { return s.retryDownloadLocked(t.ID) })
	case "blocked":
		if s.mcpUnresumableLocked(t) {
			reason := s.mcpScrubberLocked(t.Connection.BaseURL).message(t.Error)
			return out, mcpNoRetry(s.mcpFail(mcpNotRetryable, s.msg("mcpTask.blockedGone", "error", reason)), s.msg("mcpTask.next.cancel"))
		}
		if !approved && s.mcpPreferencesLocked().Confirm {
			return s.mcpHoldRetryLocked(taskID, t, t.Connection, requestID, fingerprint)
		}
		return s.mcpContinueLocked(t, requestID, fingerprint, func() error {
			if e := s.resumeBlockedLocked(t, triggerResume); e != nil {
				return s.mcpNotReadyLocked(e)
			}
			s.signal()
			return nil
		})
	case "failed", "unknown", "canceled":
		return s.mcpRegenerateLocked(taskID, t, requestID, fingerprint, approved)
	}
	refused := s.mcpFail(mcpNotRetryable, s.msg("mcpTask.notRetryable", "status", t.Status))
	// The image was generated again since the taskID that was asked about.
	if t.ID != taskID {
		refused.NextStep, refused.Details = s.msg("mcpTask.next.replaced"), mcpAttemptRef{t.BatchID, t.ID}
	}
	return out, refused
}

// mcpContinueLocked carries an image on without generating it again. The request
// is remembered first: were the app to exit in between, a repeat must not find
// the image failed later and pay for it.
func (s *Service) mcpContinueLocked(t Task, requestID, fingerprint string, carryOn func() error) (mcpRetried, error) {
	out := mcpRetried{BatchID: t.BatchID, TaskID: t.ID}
	if e := s.store.Put(mcpRequestKind, requestID, mcpRequest{Fingerprint: fingerprint, BatchID: t.BatchID, TaskID: t.ID, CreatedAt: Now()}); e != nil {
		return mcpRetried{}, s.mcpInternalLocked(e)
	}
	if e := carryOn(); e != nil {
		_ = s.store.Delete(mcpRequestKind, requestID)
		var known *mcpError
		if errors.As(e, &known) {
			return mcpRetried{}, known
		}
		return mcpRetried{}, s.mcpInternalLocked(e)
	}
	return out, nil
}

// mcpRegenerateLocked generates the image of t again, as a batch of its own: a new
// charge, counted against the daily limit. asked is the taskID of the call.
func (s *Service) mcpRegenerateLocked(asked string, t Task, requestID, fingerprint string, approved bool) (mcpRetried, error) {
	var out mcpRetried
	var c Connection
	found, e := s.mcpLoadLocked("connection", t.Connection.ID, &c)
	if e != nil {
		return out, e
	}
	if !found {
		return out, s.mcpFail(mcpNotReady, s.msg("task.serviceDeleted"))
	}
	if _, e = s.key(c.Credential); e != nil {
		return out, s.mcpNotReadyLocked(e)
	}
	if e = s.mcpReferencesLocked(t.References); e != nil {
		return out, e
	}
	if _, e = s.mcpDailyLocked(1); e != nil {
		return out, e
	}
	if e = s.ensureCanGenerateLocked(1, c.ID); e != nil {
		return out, s.mcpNotReadyLocked(e)
	}
	if !approved && s.mcpPreferencesLocked().Confirm {
		return s.mcpHoldRetryLocked(asked, t, c, requestID, fingerprint)
	}
	// Which prompt of its batch the image was asked for by.
	promptIndex, _, e := s.mcpAskedLocked(t)
	if e != nil {
		return out, e
	}
	// A project deleted since is no reason to refuse the image.
	project := t.ProjectID
	if project != "" {
		var p Project
		if found, e = s.mcpLoadLocked("project", project, &p); e != nil {
			return out, e
		} else if !found {
			project = ""
		}
	}
	in := GenerateInput{RequestID: mcpSubmissionID(requestID), ConnectionID: c.ID, Model: t.Model, Prompts: []string{t.Prompt}, Count: 1, References: t.References, Size: t.Size, Quality: t.Quality, ProjectID: project, origin: originMCP}
	in.records = func(id string, tasks []Task) []storeRecord {
		out = mcpRetried{BatchID: id, TaskID: tasks[0].ID, Charged: true}
		return []storeRecord{
			{mcpRequestKind, requestID, mcpRequest{Fingerprint: fingerprint, BatchID: id, TaskID: tasks[0].ID, Charged: true, CreatedAt: Now()}},
			{mcpBatchKind, id, mcpBatch{ID: id, Images: []mcpBatchImage{{TaskID: tasks[0].ID, PromptIndex: promptIndex}}, CreatedAt: Now()}},
			{mcpRetryKind, t.ID, mcpRetryLink{TaskID: tasks[0].ID, BatchID: id, CreatedAt: Now()}},
		}
	}
	saved, e := s.submit(in)
	if e == nil && saved != out.BatchID {
		e = s.fail("mcpTask.lostRecord")
	}
	if e != nil {
		return mcpRetried{}, s.mcpInternalLocked(e)
	}
	return out, nil
}

// mcpAskedLocked is which prompt of its batch the image of t was asked for by, and
// all attempts at that image.
func (s *Service) mcpAskedLocked(t Task) (int, []Task, error) {
	batch, e := s.mcpBatchLocked(t.BatchID)
	if e != nil {
		return 0, nil, e
	}
	tasks, e := s.mcpBatchTasksLocked(t.BatchID)
	if e != nil {
		return 0, nil, e
	}
	for _, image := range batch.Images {
		chain := mcpChain(tasks, image.TaskID)
		if slices.ContainsFunc(chain, func(x Task) bool { return x.ID == t.ID }) {
			return image.PromptIndex, chain, nil
		}
	}
	return 0, []Task{t}, nil
}

// mcpUserRetryLocked is what the interface's 重新生成 of an external tool's image
// t saves with the new task: the batch record that lets the tools read it, and a
// link from the image's newest attempt, so that retry_image works on the new one
// and does not pay again. An attempt that has its image, or may still get it
// (being made or paused), stays the current one. A record that cannot be read is
// no reason to refuse the user's retry.
func (s *Service) mcpUserRetryLocked(t Task) func(string, []Task) []storeRecord {
	index, _, _ := s.mcpAskedLocked(t)
	newest, e := s.mcpNewestLocked(t)
	link := e == nil && slices.Contains([]string{"failed", "unknown", "canceled", "download_failed"}, newest.Status)
	return func(batch string, tasks []Task) []storeRecord {
		records := []storeRecord{{mcpBatchKind, batch, mcpBatch{ID: batch, Images: []mcpBatchImage{{TaskID: tasks[0].ID, PromptIndex: index}}, CreatedAt: Now()}}}
		if link {
			records = append(records, storeRecord{mcpRetryKind, newest.ID, mcpRetryLink{TaskID: tasks[0].ID, BatchID: batch, CreatedAt: Now()}})
		}
		return records
	}
}

// ---- list_recent_batches ------------------------------------------------------

func (s *Service) mcpRecentLocked(limit int) ([]mcpBatch, error) {
	rows, e := s.store.db.Query(`SELECT body FROM objects WHERE kind=? ORDER BY created DESC,id LIMIT ?`, mcpBatchKind, limit)
	if e != nil {
		return nil, e
	}
	// Read in full before anything else is queried: the database has one connection.
	defer rows.Close()
	out := []mcpBatch{}
	for rows.Next() {
		var body string
		var b mcpBatch
		if e = rows.Scan(&body); e != nil {
			return nil, e
		}
		if e = json.Unmarshal([]byte(body), &b); e != nil {
			return nil, e
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func runMCPRecentBatches(_ context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
	var a struct {
		Limit *int `json:"limit"`
	}
	if e := decodeMCPArgs(s, args, &a); e != nil {
		return mcpReply{}, e
	}
	limit := defaultMCPRecent
	if a.Limit != nil {
		limit = *a.Limit
	}
	if limit < 1 || limit > maxMCPRecent {
		return mcpReply{}, s.mcpFail(mcpInvalidArgument, s.msg("mcpTask.limit", "max", maxMCPRecent))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	batches, e := s.mcpRecentLocked(limit)
	if e != nil {
		return mcpReply{}, s.mcpInternalLocked(e)
	}
	out := mcpRecent{Batches: []mcpRecentBatch{}}
	scrubber := s.mcpScrubberLocked()
	for _, b := range batches {
		view, prompt, e := s.mcpViewLocked(b)
		if e != nil {
			return mcpReply{}, e
		}
		// Scrubbed before cutting, or a cut could leave part of an address behind.
		if runes := []rune(scrubber.known(prompt)); len(runes) > mcpPromptPreviewed {
			prompt = string(runes[:mcpPromptPreviewed])
		} else {
			prompt = string(runes)
		}
		created := b.CreatedAt
		if at, e := time.Parse(time.RFC3339Nano, created); e == nil {
			created = at.Local().Format(time.RFC3339)
		}
		ids := []string{}
		for _, image := range view.Images {
			ids = append(ids, image.AssetIDs...)
		}
		out.Batches = append(out.Batches, mcpRecentBatch{b.ID, created, prompt, view.Counts, ids})
	}
	return mcpReply{data: out}, nil
}
