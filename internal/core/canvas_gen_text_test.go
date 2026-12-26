package core

import (
	"fmt"
	"testing"
)

func TestGenSentTextNumbersTheLinkedTexts(t *testing.T) {
	label := func(n int) string { return fmt.Sprintf("Reference %d:", n) }
	canvas := func(kind string) Canvas {
		return Canvas{
			Cards: []CanvasCard{
				{ID: "g", Kind: kind, Prompt: "a dog @1 by the sea"},
				{ID: "t1", Kind: cardScript, Text: "first"},
				{ID: "t2", Kind: cardScript, Text: "  \n"},
				{ID: "t3", Kind: cardScript, Text: "third"},
				{ID: "p", Kind: cardImage, AssetID: "asset"},
			},
			Links: []CanvasLink{
				{ID: "l1", From: "t1", To: "g", Role: canvasRoleInput},
				{ID: "l0", From: "p", To: "g", Role: canvasRoleInput},
				{ID: "l2", From: "t2", To: "g", Role: canvasRoleInput},
				{ID: "l3", From: "t3", To: "g", Role: canvasRoleInput},
			},
		}
	}
	for _, kind := range []string{cardImageGen, cardVideoGen} {
		c := canvas(kind)
		want := "a dog @1 by the sea\n\nReference 1:\nfirst\n\nReference 3:\nthird"
		if got := c.genSentText(c.Cards[0], label); got != want {
			t.Fatalf("%s: got %q, want %q", kind, got, want)
		}
	}
	c := canvas(cardAudioGen)
	if got, want := c.genSentText(c.Cards[0], label), "a dog @1 by the sea\n\nfirst\n\nthird"; got != want {
		t.Fatalf("audio: got %q, want %q", got, want)
	}
	c.Cards[0].Prompt = " "
	if got, want := c.genSentText(c.Cards[0], label), "first\n\nthird"; got != want {
		t.Fatalf("audio without its own words: got %q, want %q", got, want)
	}
	c.Links = nil
	if got := c.genSentText(c.Cards[0], label); got != "" {
		t.Fatalf("nothing to send: got %q", got)
	}
}

func TestGenSentTextLabelFollowsTheInterfaceLanguage(t *testing.T) {
	s := testService(t)
	c := Canvas{
		Cards: []CanvasCard{{ID: "g", Kind: cardImageGen}, {ID: "t", Kind: cardScript, Text: "海边"}},
		Links: []CanvasLink{{ID: "l", From: "t", To: "g", Role: canvasRoleInput}},
	}
	if got, want := s.genSentText(c, c.Cards[0]), "参考 1：\n海边"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}
