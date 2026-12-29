package core

import (
	"net/http"
	"strings"
	"testing"
	"testing/fstest"
	"unicode/utf8"

	"imageworkbench/internal/i18n"
)

func TestAssistSkillIsTheBodyOfItsFile(t *testing.T) {
	files := fstest.MapFS{
		"assist_skills/fine.md":   {Data: []byte("---\r\nname: fine\r\nwhen: always\r\n---\r\n\r\n## A\r\nb\r\n\r\n")},
		"assist_skills/bare.md":   {Data: []byte("## A\nb\n")},
		"assist_skills/open.md":   {Data: []byte("---\nname: open\nwhen: always\n## A\n")},
		"assist_skills/noname.md": {Data: []byte("---\nwhen: always\n---\nb\n")},
		"assist_skills/nowhen.md": {Data: []byte("---\nname: nowhen\nwhen:\n---\nb\n")},
	}
	if got := assistSkill(files, "fine"); got != "## A\nb" {
		t.Fatalf("%q", got)
	}
	for _, name := range []string{"bare", "open", "noname", "nowhen", "gone"} {
		func() {
			defer func() {
				if recover() == nil {
					t.Error(name, "was accepted")
				}
			}()
			assistSkill(files, name)
		}()
	}
	// The four that ship: bodies only.
	for name, body := range map[string]string{"playbook": assistSkillPlaybook, "directing": assistSkillDirecting, "video-h3": assistSkillVideoH3, "video-plain": assistSkillVideoPlain} {
		if !strings.HasPrefix(body, "## ") || strings.Contains(body, "\r") || strings.Contains(body, "\nwhen:") {
			t.Errorf("%s: %q", name, body[:60])
		}
	}
}

const (
	playbookHeading   = "## Playbook: choose the route first"
	directingHeading  = "## Directing: what one clip can hold"
	videoH3Heading    = "## The video prompt form of this canvas's video model"
	videoPlainHeading = "## The video prompt for this canvas's video model"
	sizePlanHeading   = "## Directing: the size plan"
)

func TestAssistSystemFollowsWhatTheCanvasUses(t *testing.T) {
	none := assistPromptContext{lang: i18n.ZhCN, sees: true}
	h3 := assistPromptContext{lang: i18n.ZhCN, sees: true, videoModel: "H3-multimode-fast", videoResolution: "768p", pictureModel: "gpt-image-2"}
	other := assistPromptContext{lang: i18n.ZhCN, sees: true, videoModel: "seedance-video", videoResolution: "480p"}

	has := func(where, prompt string, want bool, parts ...string) {
		t.Helper()
		for _, part := range parts {
			if strings.Contains(prompt, part) != want {
				t.Errorf("%s: %q should be there: %v", where, part, want)
			}
		}
	}
	prompt := assistSystem(h3)
	has("H3", prompt, true, playbookHeading, directingHeading, sizePlanHeading, videoH3Heading, "### Form A", "### Form B",
		"## This canvas's services\n- Video model: H3-multimode-fast at 768p. A video generation card makes one clip of 3 to 15 seconds.\n- Picture model: gpt-image-2. An image generation card makes 1 to 4 pictures per request.\n\n"+playbookHeading)
	has("H3", prompt, false, videoPlainHeading, "name: video-h3", "no video service", "no picture service")
	if !strings.HasSuffix(prompt, assistSkillPlaybook+"\n\n"+assistSkillDirecting+"\n\n"+assistSkillVideoH3) {
		t.Error("the skills are not in their order at the end")
	}

	prompt = assistSystem(other)
	has("another model", prompt, true, playbookHeading, directingHeading, sizePlanHeading, videoPlainHeading, "- Video model: seedance-video at 480p.",
		"- Pictures: no picture service is set up, so image generation cards cannot be generated; the person adds one under System, Connections.")
	// Neither the form check nor the comparison of frames runs for such a model.
	has("another model", prompt, false, videoH3Heading, "### Form A", "### Form B", "the form check", "The program compares")
	has("another model", prompt, true, "for a first frame, that the shot begins from it")
	if !strings.HasSuffix(prompt, assistSkillDirecting+"\n\n"+assistSkillVideoPlain) {
		t.Error("the skills are not in their order at the end")
	}

	prompt = assistSystem(none)
	has("no video service", prompt, true, playbookHeading,
		"- Video: no video service is set up, so video generation cards cannot be generated; the person adds one under System, Connections.")
	has("no video service", prompt, false, directingHeading, videoH3Heading, videoPlainHeading)
	if !strings.HasSuffix(prompt, assistSkillPlaybook) {
		t.Error("the playbook is the only skill")
	}

	// The reply language and the program's own words, in each interface language.
	for _, lang := range []string{i18n.ZhCN, i18n.En, i18n.Vi, i18n.Ja, i18n.Ko} {
		c := h3
		c.lang = lang
		has(lang, assistSystem(c), true,
			"- Always reply in "+assistLanguageNames[lang]+", the language of the program",
			"use exactly these: "+i18n.T(lang, "assist.prompt.words")+".\n")
	}
	// What it can see is said once, and in the words that fit the model.
	const (
		seeing = "You can see a picture only by calling look_at_image, and the finished video of a video generation card only as frames from look_at_video; you do not see it move."
		blind  = "This language model cannot see pictures: look_at_image and look_at_video show you nothing. Skip every step of the skills that asks you to look, never describe a picture or a video, and ask the person what it shows when it matters."
	)
	prompt = assistSystem(assistPromptContext{lang: i18n.En})
	has("a model that cannot see", prompt, true, blind)
	has("a model that cannot see", prompt, false, seeing, "you do not see it move")
	has("a model that sees", assistSystem(h3), true, seeing)
	has("a model that sees", assistSystem(h3), false, "cannot see pictures")
}

// What the prompt says about paying, waiting, cut texts and films is what the
// program does (0.9.22): each sentence here stands for a rule of the code.
func TestAssistSystemSaysWhatTheProgramDoes(t *testing.T) {
	prompt := assistSystem(assistPromptContext{lang: i18n.En, sees: true, videoModel: "h3-turbo", videoResolution: "480p"})
	for _, want := range []string{
		"The one exception is the reply that calls request_generation, which carries what the person must know before they pay (see the playbook).",
		"it ends in … and a field ending in Chars gives its full length.",
		"call read_text before you replace it or build on it.",
		"a generation card's own send and retry buttons are theirs alone. A button of a script's steps",
		"(it writes those clip prompts itself) and joins the clips",
		"a new canvas is 9:16.",
		"before anything that costs money the program asks them to confirm (joining the final video costs nothing and starts at once).",
		"If their yes comes as a message instead, the window has closed",
		"Nothing calls you when it is finished",
		"says how that request ended.",
		// The person's words on a video card: typed by them, or put there by her.
		"Words they typed on the card, not in this form, are not checked: call request_generation without a size plan.",
		"Words you put on a card are checked as yours: if they lack the form, only the person can send them, with the card's own send button.",
		"physics that fits the place.",
		// A card's ratio is its own; only a film takes the canvas's.
		"A generation card has a ratio of its own: pass it in add_card, whatever canvas.ratio is, and never ask the person to change the canvas for one card.",
		// The confirmation shows the cost, and a video of hers is offered with
		// words only.
		"Never name a price: the confirmation shows the cost, or that it is unknown.",
		"The reply that calls request_generation must carry your words to them before they pay: the program does not offer a video you wrote without them.",
		// wait answers "not waited" when nothing is being made.
		`wait is only for what is already running (it answers "not waited" otherwise).`,
		// One camera sentence per shot (checkCardVideoPrompt).
		"One camera sentence per shot:",
		"The camera is written as ONE sentence inside the shot (the form check counts them)",
		// The size plan against the prompt: a point is not named, and frames of
		// the plan are frames of the prompt.
		"A point needs object_words, the English nouns that would name it (probe, drone, bird): the prompt must hold none of them and must show a dot, a glint or a streak. The program checks both.",
		"The program compares these lines with frames in the size plan.",
		"A close-up of a thing that is a point in this shot stays unlinked",
		// What she tells before a paid video is what the page asks for when
		// nothing was said (NOT_SAID in world.ts); a silent scene is no mute
		// clip (the first acceptance clip was one, and nobody had been told).
		"what the clip will show and what is heard, the real sizes you assumed, and any picture you left unlinked and why.",
		"A silent picture still gets a quiet score, unless the person wants no sound at all.",
		// (The second one: a doubt was voiced in the reply that asked for the
		// payment, and the thing flew against the first clip.)
		"A doubt about what is drawn (which way it faces, which end leads) is asked with ask_user before that, never voiced while they pay.",
		"Keep a thing's direction of travel on the screen from clip to clip, and move a pictured thing the way it faces in its picture.",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("the system prompt lacks %q", want)
		}
	}
}

// The budget: what every step pays for and reads. A skill that grows past it is
// looked at, not let in unnoticed.
func TestAssistSystemStaysInItsBudget(t *testing.T) {
	const budget = 29_200
	longest := 0
	for _, lang := range []string{i18n.ZhCN, i18n.En, i18n.Vi, i18n.Ja, i18n.Ko} {
		prompt := assistSystem(assistPromptContext{lang: lang, videoModel: "h3-multimode-fast", videoResolution: "768p", pictureModel: "gpt-image-2"})
		n := utf8.RuneCountInString(prompt)
		t.Log(lang, n)
		longest = max(longest, n)
	}
	if longest > budget {
		t.Fatalf("the system prompt has %d characters, the budget is %d", longest, budget)
	}
}

// The step tells the model which models the canvas uses, and nothing else of
// the connections they belong to.
func TestAssistStepSaysTheCanvassModelsAndNoConnection(t *testing.T) {
	fake := newAssistFake(t, func(n int, w http.ResponseWriter, r *http.Request) { sseSaying(w, "好") })
	s, _, canvas := assistService(t, fake.URL)
	system := func() string {
		t.Helper()
		if _, e := s.AssistStep(stepInput(canvas, "hi")); e != nil {
			t.Fatal(e)
		}
		text, _ := fake.call(fake.hits() - 1).body["system"].(string)
		return text
	}
	if got := system(); !strings.Contains(got, "- Video: no video service is set up") || !strings.Contains(got, "- Pictures: no picture service is set up") || strings.Contains(got, directingHeading) {
		t.Fatal(got)
	}
	for _, in := range []ConnectionInput{
		{Kind: "image", Name: "SECRETNAME", BaseURL: "https://relay.example.com/v1", Model: "test-image", Key: assistTestKey},
		{Kind: kindVideo, Name: "SECRETNAME", BaseURL: "https://relay.example.com/v1", Model: "h3-turbo", Resolution: "480p", Key: assistTestKey},
	} {
		if _, e := s.SaveConnection(in); e != nil {
			t.Fatal(e)
		}
	}
	got := system()
	for _, want := range []string{"- Video model: h3-turbo at 480p.", "- Picture model: test-image.", videoH3Heading} {
		if !strings.Contains(got, want) {
			t.Errorf("the system prompt lacks %q", want)
		}
	}
	for _, private := range []string{"SECRETNAME", "relay.example.com", assistTestKey} {
		if strings.Contains(got, private) {
			t.Errorf("the system prompt shows %q", private)
		}
	}
}
