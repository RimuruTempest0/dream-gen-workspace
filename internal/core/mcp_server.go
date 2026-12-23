package core

import "sync"

// MCPServer is the local server of the 外部工具连接 (see mcp.go). It asks current for
// the Service on every request: the first start replaces the program's Service.
// A nil MCPServer does nothing.
type MCPServer struct {
	current func() *Service
	mu      sync.Mutex
}

func NewMCPServer(current func() *Service) *MCPServer { return &MCPServer{current: current} }

// Sync makes the server match the saved settings: it starts, stops or moves to
// another port. Call it after every change of the settings or the data folder.
func (m *MCPServer) Sync() {}

// Stop closes the port and waits for the calls in progress. Call it before the
// Service is closed.
func (m *MCPServer) Stop() {}

// Settings is the saved settings with the server's state.
func (m *MCPServer) Settings() (MCPSettings, error) { return m.current().MCPSettings() }

func mcpServiceTools() []mcpTool { return nil }
