//go:build assistprobe

// Skill probe (0.9.22): what the 协作助手 writes with its real system prompt and
// its real tools. It plays ONE conversation against the saved language model and
// logs every reply, every tool call and, at the end, every card. It asserts
// nothing about what the model chooses, costs what the model calls cost and
// never runs in the normal test suite. The canvas is kept here in place of the
// page: a simplification that is close enough for the model to work with (cards
// do not move apart, nothing is in use, there are no controls, and a generation
// that is "confirmed" makes nothing). Nothing is written to the data directory,
// and no key and no address is logged.
//
//	IW_PROBE_SAY      the person's messages, separated by ||; the next one is sent
//	                  when a turn ends without tool calls
//	IW_PROBE_STEPS    the most model steps (default 24)
//	IW_PROBE_ANSWER   what ask_user is answered with (default: its first option)
//	IW_PROBE_DECLINE  1 declines every cost confirmation
//	IW_PROBE_ROOT, IW_PROBE_LLM  as in assistprobe_test.go
//
//	.tools/go/bin/go.exe test -tags assistprobe -run TestAssistSkillProbe -v -timeout 20m ./internal/core
package core

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"imageworkbench/internal/i18n"
)

type probeCard struct {
	// kind is the program's own (cardScript, cardVideoGen, ...).
	ref, kind, name     string
	text, prompt        string
	ratio, voice        string
	count, seconds      int
	x, y                int
	state               string
	results, doneAtStep int
}

type probeCanvas struct {
	ratio string
	cards []*probeCard
	// links are [from, to] refs, in the order they were made.
	links [][2]string
	made  map[string]int
	step  int
}

// The kinds add_card takes: the program's kind, the letter of the ref and the
// name the person knows the card by.
var probeKinds = map[string]struct{ kind, letter, name string }{
	"script":    {cardScript, "s", "文字稿"},
	"image_gen": {cardImageGen, "g", "出图卡片"},
	"video_gen": {cardVideoGen, "v", "视频卡片"},
	"audio_gen": {cardAudioGen, "a", "音频卡片"},
	"group":     {"group", "b", "分组"},
}

func probeModelKind(kind string) string {
	for name, k := range probeKinds {
		if k.kind == kind {
			return name
		}
	}
	return kind
}

func (c *probeCanvas) card(ref any) *probeCard {
	for _, card := range c.cards {
		if card.ref == ref {
			return card
		}
	}
	return nil
}

func (c *probeCanvas) inputs(ref string) []string {
	var out []string
	for _, link := range c.links {
		if link[1] == ref {
			out = append(out, link[0])
		}
	}
	return out
}

func (c *probeCanvas) pictures(card *probeCard) int {
	n := 0
	for _, from := range c.inputs(card.ref) {
		if inputKind(c.card(from).kind, card.kind) == inputPicture {
			n++
		}
	}
	return n
}

func (c *probeCanvas) options(card *probeCard) map[string]any {
	ratio := card.ratio
	if ratio == "" {
		ratio = c.ratio
	}
	switch card.kind {
	case cardImageGen:
		return map[string]any{"ratio": ratio, "count": max(card.count, 1)}
	case cardVideoGen:
		seconds := card.seconds
		if seconds == 0 {
			seconds = cardClipSeconds
		}
		return map[string]any{"ratio": ratio, "seconds": seconds}
	}
	return map[string]any{"voice": card.voice}
}

// observation is the canvas_state in the shape the page sends, simplified.
func (c *probeCanvas) observation() string {
	cards := []map[string]any{}
	for _, card := range c.cards {
		if card.state == "working" && c.step >= card.doneAtStep {
			card.state, card.results = "done", card.results+1
		}
		out := map[string]any{"ref": card.ref, "kind": probeModelKind(card.kind), "name": card.name, "x": card.x, "y": card.y, "w": 320, "h": 240, "inView": true}
		switch card.kind {
		case cardScript:
			out["text"] = card.text
		case cardImageGen, cardVideoGen, cardAudioGen:
			out["prompt"], out["options"], out["results"], out["state"] = card.prompt, c.options(card), card.results, card.state
			if inputs := c.inputs(card.ref); len(inputs) > 0 {
				out["inputs"] = inputs
			}
		}
		cards = append(cards, out)
	}
	links := [][3]string{}
	for _, link := range c.links {
		links = append(links, [3]string{link[0], link[1], canvasRoleInput})
	}
	b, _ := json.Marshal(map[string]any{
		"canvas": map[string]any{"name": "画布 1", "ratio": c.ratio, "cards": len(c.cards)},
		"cards":  cards, "links": links, "controls": []any{}, "person": []any{}, "notes": []any{},
	})
	return string(b)
}

func probeNumber(v any) int { n, _ := v.(float64); return int(n) }

func (c *probeCanvas) setOptions(card *probeCard, input map[string]any) {
	if v, ok := input["ratio"].(string); ok {
		card.ratio = v
	}
	if v, ok := input["voice"].(string); ok {
		card.voice = v
	}
	if v := probeNumber(input["count"]); v > 0 {
		card.count = v
	}
	if v := probeNumber(input["seconds"]); v > 0 {
		card.seconds = v
	}
}

func probeRefused(reason string) string {
	b, _ := json.Marshal(map[string]any{"ok": false, "error": reason})
	return string(b)
}

func (c *probeCanvas) link(from, to *probeCard) string {
	if from == nil || to == nil {
		return probeRefused("no such card")
	}
	if inputKind(from.kind, to.kind) == "" {
		return probeRefused("these two cards cannot be linked")
	}
	if pair := [2]string{from.ref, to.ref}; !slices.Contains(c.links, pair) {
		c.links = append(c.links, pair)
	}
	return `{"ok":true}`
}

// call carries out one tool call the way the page would, simply.
func (c *probeCanvas) call(call AssistCall) string {
	const ok = `{"ok":true}`
	in := call.Input
	text, _ := in["text"].(string)
	switch call.Name {
	case "add_card":
		name, _ := in["kind"].(string)
		k, known := probeKinds[name]
		if !known {
			return probeRefused("no such kind of card")
		}
		c.made[k.letter]++
		card := &probeCard{kind: k.kind, ref: k.letter + strconv.Itoa(c.made[k.letter]), name: k.name + " " + strconv.Itoa(c.made[k.letter]), x: 360 * len(c.cards), state: "idle"}
		switch k.kind {
		case cardScript:
			card.text = text
		case "group":
			if text != "" {
				card.name = text
			}
		default:
			card.prompt = text
		}
		c.setOptions(card, in)
		c.cards = append(c.cards, card)
		from, _ := in["link_from"].([]any)
		for _, ref := range from {
			if result := c.link(c.card(ref), card); result != ok {
				return result
			}
		}
		b, _ := json.Marshal(map[string]any{"card": card.ref})
		return string(b)
	case "write_text":
		card := c.card(in["card"])
		if card == nil || card.kind == "group" {
			return probeRefused("no card to write on")
		}
		field := &card.prompt
		if card.kind == cardScript {
			field = &card.text
		}
		if in["mode"] == "append" {
			*field += text
		} else {
			*field = text
		}
		return ok
	case "read_text":
		card := c.card(in["card"])
		if card == nil {
			return probeRefused("no such card")
		}
		held := card.prompt
		if card.kind == cardScript {
			held = card.text
		}
		if held == "" {
			return "this card has no text"
		}
		return fmt.Sprintf("the text of %s (%d characters):\n%s", card.ref, utf8.RuneCountInString(held), held)
	case "set_options":
		card := c.card(in["card"])
		if card == nil {
			return probeRefused("no such card")
		}
		c.setOptions(card, in)
		return ok
	case "connect":
		return c.link(c.card(in["from"]), c.card(in["to"]))
	case "disconnect":
		from, _ := in["from"].(string)
		to, _ := in["to"].(string)
		at := slices.Index(c.links, [2]string{from, to})
		if at < 0 {
			return probeRefused("there is no such link")
		}
		c.links = slices.Delete(c.links, at, at+1)
		return ok
	case "move_cards":
		moves, _ := in["moves"].([]any)
		for _, m := range moves {
			move, _ := m.(map[string]any)
			if card := c.card(move["card"]); card != nil {
				card.x, card.y = probeNumber(move["x"]), probeNumber(move["y"])
			}
		}
		return ok
	case "arrange":
		for i, card := range c.cards {
			card.x, card.y = 360*i, 0
		}
		return ok
	case "point_at":
		return ok
	case "request_generation":
		card := c.card(in["card"])
		if card == nil || !slices.Contains([]string{cardImageGen, cardVideoGen, cardAudioGen}, card.kind) {
			return probeRefused("only a card that generates can be asked for")
		}
		if os.Getenv("IW_PROBE_DECLINE") == "1" {
			return "declined"
		}
		if card.state == "working" {
			return "blocked: the card is already working"
		}
		card.state, card.doneAtStep = "working", c.step+2
		sent, _ := json.Marshal(map[string]any{"card": card.ref, "kind": probeModelKind(card.kind), "prompt": card.prompt, "options": c.options(card), "inputs": c.inputs(card.ref)})
		return "confirmed: " + string(sent)
	case "look_at_image":
		return "This probe has no pictures, so there is nothing to look at."
	case "look_at_video":
		return "This probe has no videos, so there is nothing to look at."
	case "ask_user":
		answer := os.Getenv("IW_PROBE_ANSWER")
		if options, _ := in["options"].([]any); answer == "" && len(options) > 0 {
			answer, _ = options[0].(string)
		}
		if answer == "" {
			return "skipped"
		}
		b, _ := json.Marshal(map[string]any{"answer": answer})
		return string(b)
	case "wait":
		b, _ := json.Marshal(map[string]any{"waited": probeNumber(in["seconds"])})
		return string(b)
	}
	return probeRefused("not available in this probe")
}

func TestAssistSkillProbe(t *testing.T) {
	say := []string{}
	for _, message := range strings.Split(os.Getenv("IW_PROBE_SAY"), "||") {
		if message = strings.TrimSpace(message); message != "" {
			say = append(say, message)
		}
	}
	if len(say) == 0 {
		t.Fatal("IW_PROBE_SAY has no message")
	}
	steps := 24
	if n, e := strconv.Atoi(os.Getenv("IW_PROBE_STEPS")); e == nil && n > 0 {
		steps = n
	}
	llm, key := assistProbeLine(t)
	system := assistSystem(assistPromptContext{lang: i18n.ZhCN, sees: takesImages(llm), videoModel: "h3-multimode-fast", videoResolution: "768p", pictureModel: "gpt-image-2"})
	client := llmHTTPClient()
	thinkingOff := true

	// ask is one step: the request as AssistStep builds it, the reply put
	// together by the same code.
	ask := func(turns []AssistTurn, observation string) (AssistReply, error) {
		ctx, cancel := context.WithTimeout(context.Background(), assistStepTimeout)
		defer cancel()
		body := map[string]any{
			"model": llm.Model, "max_tokens": min(LLMOutputLimit(llm.MaxOutputTokens), assistMaxTokens),
			"system": system, "tools": assistTools, "messages": assistMessages(turns, observation, nil), "stream": true,
		}
		for {
			if thinkingOff {
				body["thinking"] = map[string]any{"type": "disabled"}
			}
			resp, e := messagesRequest(ctx, client, llm, key, body)
			if e != nil {
				return AssistReply{}, errors.New("no answer: " + netRecord(llm, e))
			}
			defer resp.Body.Close()
			if resp.StatusCode != 200 {
				raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
				if thinkingOff && strings.Contains(strings.ToLower(string(raw)), "thinking") {
					thinkingOff = false
					delete(body, "thinking")
					continue
				}
				return AssistReply{}, fmt.Errorf("HTTP %d", resp.StatusCode)
			}
			build := newAssistBuild(nil)
			if strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
				e = readSSE(ctx, resp.Body, build.frame)
			} else {
				var raw []byte
				if raw, e = io.ReadAll(io.LimitReader(resp.Body, 4<<20)); e == nil {
					e = build.message(raw)
				}
			}
			var said assistProviderError
			switch {
			case errors.As(e, &said):
				return AssistReply{}, errors.New("the service reported an error")
			case e != nil:
				return AssistReply{}, errors.New("the reply could not be read: " + netRecord(llm, e))
			}
			return build.reply(), nil
		}
	}

	canvas := &probeCanvas{ratio: "16:9", made: map[string]int{}}
	turns := []AssistTurn{{Role: "user", Text: say[0]}}
	t.Logf("person: %s", say[0])
	say = say[1:]
	for canvas.step = 1; canvas.step <= steps; canvas.step++ {
		started := time.Now()
		reply, e := ask(turns, canvas.observation())
		if e != nil {
			t.Errorf("step %d: %v", canvas.step, e)
			break
		}
		t.Logf("step %d (%v, stop %q)", canvas.step, time.Since(started).Round(time.Millisecond), reply.StopReason)
		if reply.Text != "" {
			t.Logf("  says: %s", reply.Text)
		}
		turns = append(turns, AssistTurn{Role: "assistant", Blocks: reply.Blocks})
		if len(reply.Calls) == 0 {
			if len(say) == 0 {
				break
			}
			t.Logf("person: %s", say[0])
			turns = append(turns, AssistTurn{Role: "user", Text: say[0]})
			say = say[1:]
			continue
		}
		results := AssistTurn{Role: "tool"}
		for _, call := range reply.Calls {
			input, _ := json.Marshal(call.Input)
			result := canvas.call(call)
			t.Logf("  calls %s %s", call.Name, input)
			t.Logf("    -> %s", clampProbe(result))
			results.Results = append(results.Results, AssistToolResult{ID: call.ID, Content: result})
		}
		turns = append(turns, results)
	}

	t.Logf("---- the canvas at the end: %d cards", len(canvas.cards))
	for _, card := range canvas.cards {
		t.Logf("%s %s (%s)", card.ref, card.name, probeModelKind(card.kind))
		switch card.kind {
		case cardScript:
			t.Logf("  text:\n%s", card.text)
		case cardImageGen, cardVideoGen, cardAudioGen:
			options, _ := json.Marshal(canvas.options(card))
			t.Logf("  options %s, inputs %v, state %s", options, canvas.inputs(card.ref), card.state)
			t.Logf("  prompt:\n%s", card.prompt)
		}
		if card.kind == cardVideoGen {
			pictures := canvas.pictures(card)
			problem := checkCardVideoPrompt(card.prompt, pictures, card.seconds)
			if problem == "" {
				problem = "the prompt has the form"
			}
			t.Logf("  form check with %d linked pictures: %s", pictures, problem)
		}
	}
}

// clampProbe keeps a logged result short: what was sent is logged with the call.
func clampProbe(s string) string {
	if runes := []rune(s); len(runes) > 200 {
		return string(runes[:200]) + "..."
	}
	return s
}
