package core

// Stand-in for ticket A's file of the same name: the merge keeps A's version.

// mcpDefaultServiceLocked is the image service a request without serviceID uses:
// the professional mode's saved choice if usable, else the primary gateway, else
// the first of the list that can take an image.
func (s *Service) mcpDefaultServiceLocked() (Connection, bool) {
	ids := []string{}
	var draft GenerateInput
	if s.store.Get("draft", "workbench", &draft) == nil {
		ids = append(ids, draft.ConnectionID)
	}
	ids = append(ids, s.gatewaySettingsLocked().PrimaryID)
	all, _ := List[Connection](s.store, "connection")
	for _, c := range all {
		ids = append(ids, c.ID)
	}
	for _, id := range ids {
		var c Connection
		if id == "" || s.store.Get("connection", id, &c) != nil {
			continue
		}
		c = normalizeConnection(c)
		if c.Kind != "image" || (s.lic.mode == "trial" && !mainLine(c)) || (s.hostedLocked() && c.Managed == "") {
			continue
		}
		if _, e := s.key(c.Credential); e == nil {
			return c, true
		}
	}
	return Connection{}, false
}
