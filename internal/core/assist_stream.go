package core

// Putting one reply of the language model back together (0.9.18). The other
// callers of the model keep only its text (readTextStream); the 协作助手 needs
// every block exactly as it came — text, thinking with its signature, tool calls
// with their ids and arguments — because they go back with the next step.

import (
	"encoding/json"
	"errors"
	"strings"
)

// A reply is bounded by max_tokens; this stops a service that ignores it.
const assistReplyBytes = 1 << 20

var errAssistReplyTooBig = errors.New("assist: the reply is too large")

// errAssistNotMessages is a 200 answer that is not the Messages API: the
// address is wrong, or the service speaks another format.
var errAssistNotMessages = errors.New("assist: the answer is not of the Messages API")

// assistProviderError is an "error" event, or an error object in place of a reply.
type assistProviderError struct{ message string }

func (e assistProviderError) Error() string { return "assist: the service reported an error" }

type assistBlock struct {
	body map[string]any
	// The fragments of text, thinking, signature and tool arguments.
	text, thinking, signature, input strings.Builder
	closed                           bool
}

type assistBuild struct {
	blocks []*assistBlock
	byAt   map[int]*assistBlock
	stop   string
	size   int
	// spoken is set once some text has been handed to emit, so that the next
	// text block starts on a new line there as it does in AssistReply.Text.
	spoken bool
	emit   func(string)
	// Whether the stream held any event of the Messages API, and anything else.
	messages, foreign bool
}

func newAssistBuild(emit func(string)) *assistBuild {
	return &assistBuild{byAt: map[int]*assistBlock{}, emit: emit}
}

func (b *assistBuild) open(at int, body map[string]any) *assistBlock {
	block := &assistBlock{body: body}
	b.byAt[at] = block
	b.blocks = append(b.blocks, block)
	return block
}

func (b *assistBuild) add(to *strings.Builder, s string) error {
	if b.size += len(s); b.size > assistReplyBytes {
		return errAssistReplyTooBig
	}
	to.WriteString(s)
	return nil
}

// text takes a fragment of a text block and hands it on.
func (b *assistBuild) text(block *assistBlock, s string) error {
	if s == "" {
		return nil
	}
	if b.emit != nil {
		if block.text.Len() == 0 && b.spoken {
			b.emit("\n")
		}
		b.emit(s)
		b.spoken = true
	}
	return b.add(&block.text, s)
}

// frame takes one SSE frame of the Messages API.
func (b *assistBuild) frame(frame []byte) error {
	var data []string
	for _, line := range strings.Split(string(frame), "\n") {
		if rest, ok := strings.CutPrefix(line, "data:"); ok {
			data = append(data, strings.TrimSpace(rest))
		}
	}
	var v struct {
		Type         string         `json:"type"`
		Index        int            `json:"index"`
		ContentBlock map[string]any `json:"content_block"`
		Delta        struct {
			Type        string `json:"type"`
			Text        string `json:"text"`
			Thinking    string `json:"thinking"`
			Signature   string `json:"signature"`
			PartialJSON string `json:"partial_json"`
			StopReason  string `json:"stop_reason"`
		} `json:"delta"`
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if len(data) == 0 {
		return nil // a ping or a comment line
	}
	if json.Unmarshal([]byte(strings.Join(data, "\n")), &v) != nil {
		b.foreign = true // the "[DONE]" of another format, for one
		return nil
	}
	switch v.Type {
	case "message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop", "ping", "error":
		b.messages = true
	default:
		b.foreign = true
	}
	switch v.Type {
	case "error":
		return assistProviderError{v.Error.Message}
	case "content_block_start":
		if v.ContentBlock == nil {
			return nil
		}
		// Text a service puts in the start event is taken as the first fragment.
		text, _ := v.ContentBlock["text"].(string)
		delete(v.ContentBlock, "text")
		block := b.open(v.Index, v.ContentBlock)
		switch v.ContentBlock["type"] {
		case "text":
			return b.text(block, text)
		case "thinking":
			// The same for thinking and its signature, which go back as signed.
			thinking, _ := v.ContentBlock["thinking"].(string)
			if e := b.add(&block.thinking, thinking); e != nil {
				return e
			}
			signature, _ := v.ContentBlock["signature"].(string)
			return b.add(&block.signature, signature)
		}
	case "content_block_delta":
		block := b.byAt[v.Index]
		if block == nil {
			kind := map[string]string{"text_delta": "text", "thinking_delta": "thinking"}[v.Delta.Type]
			if kind == "" {
				return nil
			}
			block = b.open(v.Index, map[string]any{"type": kind})
		}
		switch v.Delta.Type {
		case "text_delta":
			return b.text(block, v.Delta.Text)
		case "thinking_delta":
			return b.add(&block.thinking, v.Delta.Thinking)
		case "signature_delta":
			return b.add(&block.signature, v.Delta.Signature)
		case "input_json_delta":
			return b.add(&block.input, v.Delta.PartialJSON)
		}
	case "content_block_stop":
		if block := b.byAt[v.Index]; block != nil {
			block.closed = true
		}
	case "message_delta":
		if v.Delta.StopReason != "" {
			b.stop = v.Delta.StopReason
		}
	}
	return nil
}

// message takes a whole JSON reply, from a service that ignores "stream".
func (b *assistBuild) message(raw []byte) error {
	var v struct {
		Content    []map[string]any `json:"content"`
		StopReason string           `json:"stop_reason"`
		Error      *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &v) != nil {
		return errAssistNotMessages
	}
	if v.Error != nil {
		return assistProviderError{v.Error.Message}
	}
	if v.Content == nil && v.StopReason == "" {
		return errAssistNotMessages
	}
	for i, body := range v.Content {
		text, _ := body["text"].(string)
		delete(body, "text")
		block := b.open(i, body)
		block.closed = true
		if body["type"] == "text" {
			if e := b.text(block, text); e != nil {
				return e
			}
		}
	}
	b.stop = v.StopReason
	return nil
}

// reply is the finished reply: the blocks as they go back to the model, the text
// the assistant says and the tools it calls. A tool call that max_tokens cut in
// the middle is left out, since nothing can be done with it.
func (b *assistBuild) reply() AssistReply {
	out := AssistReply{Blocks: []map[string]any{}, Calls: []AssistCall{}, StopReason: b.stop}
	var said []string
	ids := map[string]bool{}
	for _, block := range b.blocks {
		body := block.body
		switch body["type"] {
		case "text":
			text := block.text.String()
			// The API refuses a text block without text in the history.
			if strings.TrimSpace(text) == "" {
				continue
			}
			body["text"] = text
			said = append(said, text)
		case "thinking":
			if t := block.thinking.String(); t != "" || body["thinking"] == nil {
				body["thinking"] = t
			}
			if t := block.signature.String(); t != "" {
				body["signature"] = t
			}
		case "tool_use":
			input, _ := body["input"].(map[string]any)
			whole := block.closed
			if block.input.Len() > 0 {
				var parsed map[string]any
				if json.Unmarshal([]byte(block.input.String()), &parsed) == nil {
					input = parsed
				} else {
					input, whole = nil, false
				}
			}
			if !whole && b.stop == "max_tokens" {
				continue
			}
			// Arguments that are no JSON object: the call goes on with none, and
			// the page's answer tells the model what was missing.
			if input == nil {
				input = map[string]any{}
			}
			id, _ := body["id"].(string)
			if id == "" || ids[id] {
				id = "call_" + NewID()
			}
			ids[id] = true
			name, _ := body["name"].(string)
			body["id"], body["name"], body["input"] = id, name, input
			out.Calls = append(out.Calls, AssistCall{ID: id, Name: name, Input: input})
		case "redacted_thinking":
		default:
			// No other kind of block is asked for, and a history may not hold one.
			continue
		}
		out.Blocks = append(out.Blocks, body)
	}
	out.Text = strings.TrimSpace(strings.Join(said, "\n"))
	if out.StopReason == "" {
		out.StopReason = "end_turn"
		if len(out.Calls) > 0 {
			out.StopReason = "tool_use"
		}
	}
	return out
}
