package core

// workbench_status and list_image_services of the 外部工具连接 (see mcp.go), and
// the choice of the image service a request without serviceID goes to.

import (
	"context"
	"encoding/json"
	"slices"
	"time"
)

// maxMCPReferences is the number of reference images of one request.
const maxMCPReferences = 4

// The values the pro mode offers; generate_images passes others through.
var (
	mcpSizes     = []string{"auto", "1024x1024", "1536x1024", "1024x1536", "1792x1024", "1024x1792"}
	mcpQualities = []string{"auto", "low", "medium", "high"}
)

// mcpImageServicesLocked is the image services with a key, in the order of
// ListConnections. The connection only exists in the user's own build
// (mcpAvailableLocked), where ListConnections hides nothing.
func (s *Service) mcpImageServicesLocked() ([]Connection, error) {
	all, e := List[Connection](s.store, "connection")
	if e != nil {
		return nil, e
	}
	out := []Connection{}
	for _, c := range all {
		c = normalizeConnection(c)
		if c.Kind == "image" && c.Credential != "" {
			c.HasKey = true
			out = append(out, c)
		}
	}
	return out, nil
}

// mcpDefaultServiceLocked is what the pro mode has selected: the saved draft's
// service if it can be used, else the primary gateway, else the first one.
func (s *Service) mcpDefaultServiceLocked() (Connection, bool) {
	services, e := s.mcpImageServicesLocked()
	if e != nil || len(services) == 0 {
		return Connection{}, false
	}
	var draft GenerateInput
	_ = s.store.Get("draft", "workbench", &draft) // no draft yet: no choice
	for _, id := range []string{draft.ConnectionID, s.gatewaySettingsLocked().PrimaryID} {
		if i := slices.IndexFunc(services, func(c Connection) bool { return c.ID == id }); i >= 0 {
			return services[i], true
		}
	}
	return services[0], true
}

type mcpStatus struct {
	AppVersion     string   `json:"appVersion"`
	Ready          bool     `json:"ready"`
	NotReadyReason string   `json:"notReadyReason"`
	AllowedFolders []string `json:"allowedFolders"`
	Limits         struct {
		MaxImagesPerRequest int `json:"maxImagesPerRequest"`
		DailyLimit          int `json:"dailyLimit"`
		UsedToday           int `json:"usedToday"`
		MaxReferences       int `json:"maxReferences"`
		MaxImageBytes       int `json:"maxImageBytes"`
	} `json:"limits"`
	ActiveImages int `json:"activeImages"`
}

type mcpImageService struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	DefaultModel string `json:"defaultModel"`
	IsDefault    bool   `json:"isDefault"`
}

type mcpImageServices struct {
	Services  []mcpImageService `json:"services"`
	Sizes     []string          `json:"sizes"`
	Qualities []string          `json:"qualities"`
}

func (s *Service) mcpStatus() (mcpStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := mcpStatus{AppVersion: AppVersion}
	p := s.mcpPreferencesLocked()
	used, e := s.mcpUsedTodayLocked(time.Now())
	if e != nil {
		return v, e
	}
	counts, e := s.store.taskStatusCounts(false)
	if e != nil {
		return v, e
	}
	for status, n := range counts {
		if active(status) {
			v.ActiveImages += n
		}
	}
	services, e := s.mcpImageServicesLocked()
	if e != nil {
		return v, e
	}
	if len(services) == 0 {
		v.NotReadyReason = s.msg("mcpServer.noImageService")
	} else {
		v.NotReadyReason = s.licenseBlockMessageLocked()
	}
	v.Ready = v.NotReadyReason == ""
	v.AllowedFolders = orEmpty(p.Folders)
	v.Limits.MaxImagesPerRequest, v.Limits.DailyLimit, v.Limits.UsedToday = p.MaxPerRequest, p.DailyLimit, used
	v.Limits.MaxReferences, v.Limits.MaxImageBytes = maxMCPReferences, MaxImageBytes
	return v, nil
}

func (s *Service) mcpServiceList() (mcpImageServices, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v := mcpImageServices{Services: []mcpImageService{}, Sizes: mcpSizes, Qualities: mcpQualities}
	services, e := s.mcpImageServicesLocked()
	if e != nil {
		return v, e
	}
	chosen, _ := s.mcpDefaultServiceLocked()
	for _, c := range services {
		v.Services = append(v.Services, mcpImageService{ID: c.ID, Name: c.Name, DefaultModel: c.Model, IsDefault: c.ID == chosen.ID})
	}
	return v, nil
}

func mcpServiceTools() []mcpTool {
	// reads is a tool without arguments that only reads.
	reads := func(name, description string, read func(*Service) (any, error)) mcpTool {
		return mcpTool{
			name: name, description: description, schema: toolSchema(map[string]any{}), readOnly: true,
			run: func(_ context.Context, s *Service, args json.RawMessage) (mcpReply, error) {
				if e := decodeMCPArgs(s, args, &struct{}{}); e != nil {
					return mcpReply{}, e
				}
				data, e := read(s)
				return mcpReply{data: data}, e
			},
		}
	}
	return []mcpTool{
		reads("workbench_status",
			"查看生图工作台现在能不能生图：软件版本、是否可用（不可用时给出原因）、允许读写的文件夹、单次和每日张数上限、今天已用张数、参考图限制、正在进行的张数。只读，不产生费用。开始前先调用。",
			func(s *Service) (any, error) { return s.mcpStatus() }),
		reads("list_image_services",
			"列出可用的图片模型（id、名称、默认模型、是否默认），以及常用的尺寸和质量。生图时省略 serviceID 就用默认的那个。只读，不产生费用。",
			func(s *Service) (any, error) { return s.mcpServiceList() }),
	}
}
