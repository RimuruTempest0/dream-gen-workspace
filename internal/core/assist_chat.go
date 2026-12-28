package core

import (
	"encoding/json"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The 协作助手's 历史对话 (0.9.21): what the panel showed of a conversation, kept
// per canvas so that it can be listed, read again and gone on with. It stays in
// this computer's data and is sent nowhere by being kept; going on with one
// sends its words to the language model again, as the start of any turn does.
//
// The page owns the list of items (frontend/src/assist/contract.ts AssistItem)
// and hands it over as JSON text; here it is only checked to be a list, kept
// within a size and stored. The model's own blocks and tool results are not
// kept: a conversation reopened goes on from the words alone.

const (
	assistChatKind = "assist_chat"
	// assistChatMaxBytes bounds the items of one conversation as JSON text; the
	// oldest items go first when it is more.
	assistChatMaxBytes = 512 << 10
	assistChatMaxItems = 2000
	assistChatMaxTitle = 60
	// assistChatsKept is how many conversations a canvas keeps; saving a new one
	// drops the one changed longest ago.
	assistChatsKept = 30
)

// AssistChatSummary is a saved conversation without what was said.
type AssistChatSummary struct {
	ID       string `json:"id"`
	CanvasID string `json:"canvasID"`
	// Title is the person's first message, cut short.
	Title string `json:"title"`
	// Count is how many messages the person and the assistant wrote.
	Count     int    `json:"count"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

// AssistChat is a saved conversation. ID "" on saving makes a new one.
type AssistChat struct {
	ID        string `json:"id"`
	CanvasID  string `json:"canvasID"`
	Title     string `json:"title"`
	Count     int    `json:"count"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
	// Items is the panel's list as JSON text (an array of the page's items).
	Items string `json:"items"`
}

func (c AssistChat) summary() AssistChatSummary {
	return AssistChatSummary{ID: c.ID, CanvasID: c.CanvasID, Title: c.Title, Count: c.Count, CreatedAt: c.CreatedAt, UpdatedAt: c.UpdatedAt}
}

// assistChatsOf is the prefix of the stored ids of a canvas's conversations.
func assistChatsOf(canvasID string) string { return canvasID + ":" }

// cleanChatTitle is the title on one line, without control characters, at most
// assistChatMaxTitle runes.
func cleanChatTitle(title string) string {
	title = strings.Join(strings.FieldsFunc(title, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
	if utf8.RuneCountInString(title) > assistChatMaxTitle {
		title = string([]rune(title)[:assistChatMaxTitle-1]) + "…"
	}
	return title
}

// fitChatItems checks that items is a JSON list of objects and returns it within
// the limits: the oldest items are dropped until it is. ok is false for anything
// else than such a list with something in it.
func fitChatItems(items string) (fitted string, ok bool) {
	var list []json.RawMessage
	if json.Unmarshal([]byte(items), &list) != nil || len(list) == 0 {
		return "", false
	}
	for _, item := range list {
		var object map[string]json.RawMessage
		if json.Unmarshal(item, &object) != nil || object == nil {
			return "", false
		}
	}
	if len(list) > assistChatMaxItems {
		list = list[len(list)-assistChatMaxItems:]
	}
	// The brackets and the commas between the items.
	size := 1 + len(list)
	for _, item := range list {
		size += len(item)
	}
	for size > assistChatMaxBytes && len(list) > 1 {
		size -= len(list[0]) + 1
		list = list[1:]
	}
	if size > assistChatMaxBytes {
		return "", false
	}
	b, e := json.Marshal(list)
	if e != nil {
		return "", false
	}
	return string(b), true
}

// AssistChats lists the conversations kept for a canvas, the one changed last
// first. The hosted edition, which has no assistant, has none.
func (s *Service) AssistChats(canvasID string) ([]AssistChatSummary, error) {
	out := []AssistChatSummary{}
	if !validCanvasID(canvasID) {
		return out, s.fail("assist.err.chat")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hostedLocked() {
		return out, nil
	}
	all, e := ListUnder[AssistChat](s.store, assistChatKind, assistChatsOf(canvasID))
	if e != nil {
		return out, e
	}
	for _, chat := range all {
		out = append(out, chat.summary())
	}
	sortChats(out)
	return out, nil
}

// sortChats puts the conversation changed last first; ties keep a fixed order.
func sortChats(list []AssistChatSummary) {
	sort.Slice(list, func(i, j int) bool {
		a, b := list[i], list[j]
		if earlier(b.UpdatedAt, a.UpdatedAt) {
			return true
		}
		if earlier(a.UpdatedAt, b.UpdatedAt) {
			return false
		}
		return a.ID < b.ID
	})
}

// AssistChat returns one kept conversation with what was said.
func (s *Service) AssistChat(canvasID, id string) (AssistChat, error) {
	var chat AssistChat
	if !validCanvasID(canvasID) || !validMediaID(id) {
		return chat, s.fail("assist.err.chatMissing")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hostedLocked() || s.store.Get(assistChatKind, assistChatsOf(canvasID)+id, &chat) != nil {
		return AssistChat{}, s.fail("assist.err.chatMissing")
	}
	return chat, nil
}

// SaveAssistChat keeps a conversation of a canvas: a new one when chat.ID is
// empty (the answer carries its id), else that one again with what it holds now.
// The times are set here. A canvas keeps its assistChatsKept newest.
func (s *Service) SaveAssistChat(chat AssistChat) (AssistChatSummary, error) {
	none := AssistChatSummary{}
	title := cleanChatTitle(chat.Title)
	items, ok := fitChatItems(chat.Items)
	if !ok || title == "" || !validCanvasID(chat.CanvasID) || (chat.ID != "" && !validMediaID(chat.ID)) {
		return none, s.fail("assist.err.chat")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hostedLocked() {
		return none, s.fail("assist.err.hosted")
	}
	if _, e := s.loadCanvas(chat.CanvasID); e != nil {
		return none, e
	}
	under := assistChatsOf(chat.CanvasID)
	now := s.canvasNow()
	saved := AssistChat{ID: chat.ID, CanvasID: chat.CanvasID, Title: title, Count: max(0, min(chat.Count, assistChatMaxItems)), CreatedAt: now, UpdatedAt: now, Items: items}
	if saved.ID == "" {
		saved.ID = NewID()
	} else {
		// One deleted meanwhile is kept again under its id: the page still shows it.
		var stored AssistChat
		if s.store.Get(assistChatKind, under+saved.ID, &stored) == nil && stored.CreatedAt != "" {
			saved.CreatedAt = stored.CreatedAt
		}
	}
	if e := s.store.Put(assistChatKind, under+saved.ID, saved); e != nil {
		return none, e
	}
	all, e := ListUnder[AssistChat](s.store, assistChatKind, under)
	if e == nil && len(all) > assistChatsKept {
		list := make([]AssistChatSummary, 0, len(all))
		for _, c := range all {
			list = append(list, c.summary())
		}
		sortChats(list)
		for _, old := range list[assistChatsKept:] {
			if old.ID != saved.ID {
				s.store.Delete(assistChatKind, under+old.ID)
			}
		}
	}
	return saved.summary(), nil
}

// DeleteAssistChat forgets one kept conversation; one that is not there is no
// error.
func (s *Service) DeleteAssistChat(canvasID, id string) error {
	if !validCanvasID(canvasID) || !validMediaID(id) {
		return s.fail("assist.err.chatMissing")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.store.Delete(assistChatKind, assistChatsOf(canvasID)+id)
}

// forgetChatsLocked removes the conversations of a canvas that is deleted.
func (s *Service) forgetChatsLocked(canvasID string) error {
	return s.store.DeleteUnder(assistChatKind, assistChatsOf(canvasID))
}
