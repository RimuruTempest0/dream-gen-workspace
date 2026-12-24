package core

import "strings"

// genSentText is the text one request of a generating card sends (0.9.18), the
// same words the page shows before the person confirms (gen.ts sentPrompt).
// Pictures and videos: the prompt as written, then every linked 文字稿 that has
// text under the line label(n) gives, n being its number among the linked texts
// (an empty 文字稿 keeps its number and is left out). Audio: the words to read
// aloud, the prompt and then the linked texts, with no labels.
func (c Canvas) genSentText(card CanvasCard, label func(n int) string) string {
	_, texts := c.genInputs(card.ID)
	blocks := make([]string, 0, len(texts)+1)
	if strings.TrimSpace(card.Prompt) != "" {
		blocks = append(blocks, card.Prompt)
	}
	for i, from := range texts {
		if strings.TrimSpace(from.Text) == "" {
			continue
		}
		if card.Kind == cardAudioGen {
			blocks = append(blocks, from.Text)
		} else {
			blocks = append(blocks, label(i+1)+"\n"+from.Text)
		}
	}
	return strings.Join(blocks, "\n\n")
}

// genSentText with the label in the interface language (参考 1：, Reference 1:).
func (s *Service) genSentText(c Canvas, card CanvasCard) string {
	return c.genSentText(card, func(n int) string { return s.msg("canvas.gen.sentRef", "n", n) })
}
