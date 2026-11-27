package i18n

import (
	_ "embed"
	"encoding/json"
)

//go:embed glossary.json
var glossaryJSON []byte

// Term is one fixed term with its translation in every interface language.
type Term map[string]string

// AvoidTerm is an avoided Chinese term and its preferred glossary replacement.
type AvoidTerm struct {
	Term string `json:"term"`
	Use  string `json:"use"`
}

// Glossary returns the fixed-term glossary (glossary.json). Longer terms that
// contain shorter ones (心境引导, 心境) are both listed.
func Glossary() []Term {
	var g struct {
		Terms []Term `json:"terms"`
	}
	if e := json.Unmarshal(glossaryJSON, &g); e != nil {
		panic("i18n: glossary.json: " + e.Error())
	}
	return g.Terms
}

// AvoidTerms returns the avoided Chinese terms listed in glossary.json.
func AvoidTerms() []AvoidTerm {
	var g struct {
		Avoid []AvoidTerm `json:"avoid"`
	}
	if e := json.Unmarshal(glossaryJSON, &g); e != nil {
		panic("i18n: glossary.json: " + e.Error())
	}
	return g.Avoid
}

// Translate returns the glossary translation of a Chinese term, or "" when
// the term is not in the glossary.
func Translate(zh, lang string) string {
	for _, t := range Glossary() {
		if t[ZhCN] == zh {
			return t[lang]
		}
	}
	return ""
}
