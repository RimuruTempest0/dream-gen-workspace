package core

import (
	"fmt"
	"strings"
	"testing"
)

// skillExample is the example under the line that starts with intro in the
// embedded video-h3.md: from the first field name to the next heading.
func skillExample(t *testing.T, intro, first string) string {
	t.Helper()
	_, rest, ok := strings.Cut(assistSkillVideoH3, "\n"+intro)
	if ok {
		_, rest, ok = strings.Cut(rest, "\n"+first+":")
	}
	if !ok {
		t.Fatalf("the skill has no example after %q", intro)
	}
	example, _, ok := strings.Cut(rest, "\n###")
	if !ok {
		t.Fatalf("no heading after the example after %q", intro)
	}
	return first + ":" + strings.TrimRight(example, "\n")
}

func skillExamples(t *testing.T) (a, b string) {
	t.Helper()
	return skillExample(t, "An example of form A", cardMainFieldA), skillExample(t, "An example of form B", clipSections[0])
}

// The skill and the check cannot drift apart: what the skill shows passes.
func TestCardVideoPromptTheExamplesOfTheSkillPass(t *testing.T) {
	a, b := skillExamples(t)
	if got := checkCardVideoPrompt(a, 0, 8); got != "" {
		t.Error("form A:", got)
	}
	if got := checkCardVideoPrompt(b, 2, 8); got != "" {
		t.Error("form B:", got)
	}
	// A card that says no seconds has the usual ones, and Windows line ends are
	// read as they are meant.
	if got := checkCardVideoPrompt(strings.ReplaceAll(a, "\n", "\r\n"), 0, 0); got != "" {
		t.Error(got)
	}
}

// One failing prompt for every rule, each made from an example of the skill by
// one change, with the sentence it gets.
func TestCardVideoPromptSaysWhatIsWrong(t *testing.T) {
	a, b := skillExamples(t)
	change := func(prompt, old, new string) string {
		t.Helper()
		if !strings.Contains(prompt, old) {
			t.Fatalf("the example lacks %q", old)
		}
		return strings.Replace(prompt, old, new, 1)
	}
	inA := func(old, new string) string { return change(a, old, new) }
	inB := func(old, new string) string { return change(b, old, new) }
	// A sentence of the main field of each example, to put something into.
	const rain = "Rain taps on the paper and the water gurgles."
	const exhaust = "Thin exhaust drifts from the funnel toward the right."
	sound := "\n\noverall_soundscape:"

	mainA := a[:strings.Index(a, sound)]
	mainB := b[strings.Index(b, "detailed_description:"):strings.Index(b, sound)]
	// secondShot adds a shot to the main field of form A.
	secondShot := func(text string) string { return inA(rain, rain+" "+text) }

	const fieldsA = "three fields of form A (integrated_multimodal_description, overall_soundscape, non_diegetic_music)"
	const fieldsB = "six sections of form B (subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music)"
	const named = ", each on a line that starts with its name and a colon."

	unseen := func(label string) string {
		return label + " is defined in `subject_definitions` but never appears in `detailed_description`: name it at the place where it is seen (for a first frame write \"The shot begins from " + label + "\"), or remove its lines, and unlink the picture if nothing else uses it."
	}

	for _, c := range []struct {
		name     string
		prompt   string
		pictures int
		want     string
	}{
		// 1: nothing but the fields.
		{"empty", " \n ", 0, "The prompt is empty: write the " + fieldsA + named},
		{"code fence", "```\n" + a + "\n```", 0, "The prompt holds a code fence: remove the fence lines and write the " + fieldsA + named},
		{"heading", "## Video prompt\n" + a, 0, `Line 1 is a Markdown heading ("## Video prompt"): write no headings, only the fields` + named},
		{"words before", "Here is the prompt:\n\n" + a, 0, `There is text before the first field name ("Here is the prompt:"): the prompt must start with ` + "`integrated_multimodal_description:`."},
		{"words after", a + "\n\nI hope you like it.", 0, "There is text after the text of `non_diegetic_music` (\"I hope you like it.\"): remove it, nothing may follow the last field."},
		{"words after music", inB("non_diegetic_music:\nN/A", "non_diegetic_music:\nSoft strings, slow.\n\nThat is all."), 2, "There is text after the text of `non_diegetic_music` (\"That is all.\"): remove it, nothing may follow the last field."},
		// 2: the fields of the form.
		{"prose", "A paper boat floats down a gutter in the rain.", 0, "The prompt has none of the field names of form A: write the " + fieldsA + named},
		{"prose with pictures", "A tugboat enters the harbour.", 2, "The prompt has none of the field names of form B: write the " + fieldsB + named},
		{"form A with pictures", a, 2, "2 pictures are linked into this card, so the prompt needs the six sections of form B; this one is form A, which is for a card without pictures. If the shot does not need them, unlink them and keep this prompt."},
		{"form A with one picture", a, 1, "1 picture is linked into this card, so the prompt needs the six sections of form B; this one is form A, which is for a card without pictures. If the shot does not need them, unlink them and keep this prompt."},
		{"form B without pictures", b, 0, "No picture is linked into this card, so the prompt needs the three fields of form A; this one is form B, which is for a card with pictures linked in. If pictures are meant to be linked, link them now and keep this prompt."},
		{"a field of the other form", inA(sound, "\n\nsummary: a boat."+sound), 0, "`summary` is not a field of form A: remove it and write only the " + fieldsA + ", in that order."},
		{"missing", inA("overall_soundscape:", "Sounds:"), 0, "The field `overall_soundscape` is missing: start a line with `overall_soundscape:`, with nothing before it on that line."},
		{"marked", inB("summary:", "**summary:**"), 2, "The field `summary` is missing: start a line with `summary:`, with nothing before it on that line."},
		{"twice", inA(sound, sound+" Wind."+sound), 0, "The field `overall_soundscape` appears 2 times: write it exactly once."},
		{"order", mainA + "\n\nnon_diegetic_music: N/A\n\noverall_soundscape: Rain.", 0, "The fields are out of order: write them as integrated_multimodal_description, overall_soundscape, non_diegetic_music."},
		// 3: every field has text.
		{"no text", inA("overall_soundscape: Steady rain on asphalt, water running in a stone gutter, one distant car passing.", "overall_soundscape:"), 0, "`overall_soundscape` has no text: write it after the colon."},
		{"N/A where words are needed", inB(b[strings.Index(b, "summary:"):strings.Index(b, "retention_analysis:")], "summary:\nN/A\n\n"), 2, "`summary` needs real text: N/A is allowed only in overall_soundscape and non_diegetic_music."},
		// 4: the shots.
		{"no shot", inA("[Shot 1] ", ""), 0, "`integrated_multimodal_description` has no [Shot 1]: write the shot after the marker [Shot 1]."},
		{"numbers", secondShot("[Shot 3] At 00:04.000, the camera cuts to the drain."), 0, "`integrated_multimodal_description` has [Shot 3] where [Shot 2] is expected: number the shots 1, 2, 3 in order and write each marker once."},
		{"first shot timed", inA("[Shot 1] ", "[Shot 1] At 00:00.000, "), 0, "[Shot 1] in `integrated_multimodal_description` has a time: the first shot has none, so remove it."},
		{"no time", secondShot("[Shot 2] The camera cuts to the drain."), 0, "[Shot 2] in `integrated_multimodal_description` must be followed by ` At MM:SS.mmm,`, as in `[Shot 2] At 00:03.000, the camera cuts to ...`."},
		{"time outside", secondShot("[Shot 2] At 00:08.000, the camera cuts to the drain."), 0, "[Shot 2] in `integrated_multimodal_description` starts at 00:08.000, but the clip is 8 seconds long: give it a time inside the clip."},
		{"times not growing", secondShot("[Shot 2] At 00:05.000, the camera cuts to the drain. [Shot 3] At 00:04.000, the camera cuts to the sky."), 0, "[Shot 3] in `integrated_multimodal_description` starts at 00:04.000, which is not later than the shot before it: the times must grow."},
		{"words before the shot in A", inA("[Shot 1] ", "A quiet scene. [Shot 1] "), 0, "`integrated_multimodal_description` must start with [Shot 1]: move the text before it (\"A quiet scene.\") into the shot."},
		{"no style in B", inB("The target video is live-action and naturalistic, with low golden dawn light from the left and a palette of slate blue, rust red, pale gold and wet grey stone.\n", ""), 2, "`detailed_description` needs one or two sentences on the visual style before [Shot 1]."},
		// 5: no @1.
		{"mention", inA(rain, rain+" The boat of @1."), 0, "`integrated_multimodal_description` writes @1, which this video model does not know: describe what you mean in words."},
		{"mention with pictures", inB(exhaust, "@2 turns. "+exhaust), 2, "`detailed_description` writes @2, which this video model does not know: name the picture by its label, <Picture N> or <Subject N>."},
		// 6: English, and speech in <d>.
		{"not English", inA(rain, rain+" 天色很暗。"), 0, "`integrated_multimodal_description` has Chinese, Japanese or Korean text outside <d>...</d> and double quotes (\"gurgles. 天色很暗。 No te\"): write it in English; only spoken words go inside <d> and only words seen on screen inside straight double quotes."},
		{"speech not closed", inA(rain, rain+" A girl (S1) says: <d>[Chinese] 走吧。"), 0, "A <d> in `integrated_multimodal_description` is not closed (\"<d>[Chinese] 走吧。 No text, subtitles, tit\"...): end the spoken words with </d>."},
		{"speech not opened", inA(rain, rain+" Go.</d>"), 0, "`integrated_multimodal_description` has a </d> with no <d> before it: put <d> and the language tag before the spoken words."},
		{"speech without a language", inA(rain, rain+" A girl (S1) says: <d>走吧。</d>"), 0, "A <d> in `integrated_multimodal_description` has no language tag (\"走吧。\"): start the words with one, such as <d>[English] or <d>[Chinese]."},
		// 7: long enough, not too long.
		{"short A", inA(mainA, "integrated_multimodal_description: [Shot 1] A paper boat floats."), 0, "`integrated_multimodal_description` has only 6 words and needs at least 40: describe the composition, the subjects, the action as beats, the camera, the light and the sounds."},
		{"short B", inB(mainB, "detailed_description:\nLive-action.\n[Shot 1] <Subject 1> enters the harbour."), 2, "`detailed_description` has only 8 words and needs at least 100: describe the composition, the subjects, the action as beats, the camera, the light and the sounds."},
		// Form A only: no labels.
		{"label in A", inA(rain, rain+" <Subject 1> waits."), 0, "`integrated_multimodal_description` uses <Subject 1>, but no picture is linked into this card: describe what is there in words instead."},
		{"media label in A", inA(rain, rain+" <Audio 1> plays."), 0, "`integrated_multimodal_description` uses <Audio 1>, but no picture is linked into this card: describe what is there in words instead."},
		// Form B only.
		{"a picture that is not linked", inB(exhaust, "<Picture 3> passes. "+exhaust), 2, "`detailed_description` uses <Picture 3>, but 2 pictures are linked into this card, so use only <Picture 1> to <Picture 2>."},
		{"a picture without a job", b, 3, "<Picture 3> is linked into this card but has no job in `subject_definitions`: give it a line of its own that starts with <Picture 3>, or name it in a subject's line, or unlink the picture."},
		{"a subject without a line", inB(exhaust, "<Subject 2> waits. "+exhaust), 2, "`detailed_description` uses <Subject 2>, but `subject_definitions` has no line that starts with <Subject 2>: add that line."},
		{"a video label", inB(exhaust, "<Video 1> plays. "+exhaust), 2, "`detailed_description` uses <Video 1>, but only pictures can be linked into this card: use only <Picture N> and <Subject N>."},
		{"no task", inB("[keyframe completion + reference generation] ", ""), 2, "`summary` must start with the task in square brackets: [reference generation], [keyframe completion] or [keyframe completion + reference generation]."},
		{"the same task twice", inB("[keyframe completion + reference generation]", "[reference generation + reference generation]"), 2, "`summary` must start with the task in square brackets: [reference generation], [keyframe completion] or [keyframe completion + reference generation]."},
		{"a label not judged", inB("\n<Subject 1> (appears in [Shot 1]): fully_preserved", "\nThe tugboat: fully_preserved"), 2, "`retention_analysis` has no line that starts with <Subject 1>: add one with fully_preserved, partially_preserved or weak_reference."},
		{"no marker", inB("(appears in [Shot 1]): fully_preserved", "(appears in [Shot 1]): kept"), 2, "The `retention_analysis` line of <Subject 1> has no marker: write fully_preserved, partially_preserved or weak_reference in it."},
		{"a speaker id", inB("the opening frame.", "the opening frame (S1)."), 2, "`retention_analysis` holds the speaker id (S1): speaker ids belong where the words are spoken, so remove it there."},
		// A label that is defined has a place in the shot.
		{"a first frame the shot never names", inB("The shot begins from <Picture 1>: a", "A"), 2, unseen("<Picture 1>")},
		{"a subject the shot never names", inB("<Subject 1>, the red tugboat", "The red tugboat"), 2, unseen("<Subject 1>")},
	} {
		if got := checkCardVideoPrompt(c.prompt, c.pictures, 8); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}

	// One camera sentence per shot: the pair the model wrote into one shot.
	const still, pulls = "The camera is static, and the ships hold their formation.", "The camera pulls out at slow speed."
	const heldA = "The camera holds a static shot for the whole clip."
	// Spoken words and words on screen are the person's: none of them is a
	// sentence about the camera.
	const spoken = `A man (S1) says: <d>[English] Stand still. The camera is running.</d> He nods.`
	const sign = `A sign on the wall reads "Smile. The camera is on."`
	two := func(shot int, field, first, second string) string {
		return fmt.Sprintf("[Shot %d] in `%s` gives the camera 2 instructions (%s; %s): write one camera sentence per shot, one move or a static shot.", shot, field, first, second)
	}
	const stillSaid = `"The camera is static, and the ships hold"...`
	pullsSaid, heldSaid := `"The camera pulls out at slow speed."`, `"The camera holds a static shot for the w"...`
	for name, c := range map[string]struct {
		prompt   string
		pictures int
		want     string
	}{
		"two sentences":           {inA(heldA, still+" The rain thins. "+pulls), 0, two(1, cardMainFieldA, stillSaid, pullsSaid)},
		"two sentences in B":      {inB(heldA, still+" "+pulls), 2, two(1, cardMainFieldB, stillSaid, pullsSaid)},
		"at the shot's start":     {inA("[Shot 1] ", "[Shot 1] "+pulls+" "), 0, two(1, cardMainFieldA, pullsSaid, heldSaid)},
		"after ! and ?":           {inA(heldA, "Rain! "+pulls+" Why? "+heldA), 0, two(1, cardMainFieldA, pullsSaid, heldSaid)},
		"on a line of its own":    {inA(heldA, heldA+"\n"+pulls), 0, two(1, cardMainFieldA, heldSaid, pullsSaid)},
		"in the second shot":      {secondShot("[Shot 2] At 00:05.000, the camera cuts to the drain. " + pulls + " " + heldA), 0, two(2, cardMainFieldA, pullsSaid, heldSaid)},
		"one sentence":            {inA(heldA, pulls), 0, ""},
		"spoken words":            {inA(heldA, spoken+" "+heldA), 0, ""},
		"words on screen":         {inA(heldA, sign+" He nods. "+heldA), 0, ""},
		"two beside what is said": {inA(heldA, heldA+" "+spoken+" "+sign+" He waits. "+pulls), 0, two(1, cardMainFieldA, heldSaid, pullsSaid)},
		"none":                    {inA(heldA, ""), 0, ""},
		"one in each shot":        {secondShot("[Shot 2] At 00:05.000, the camera cuts to the drain. " + pulls), 0, ""},
		"mid-sentence":            {inA(heldA, heldA+" A girl waves at the camera and the camera keeps her. Then The camera stays."), 0, ""},
		"another case":            {inA(heldA, heldA+" the camera stays. THE CAMERA STAYS."), 0, ""},
		"the style before a shot": {inB("\n[Shot 1] ", " "+pulls+" "+pulls+"\n[Shot 1] "), 2, ""},
	} {
		if got := checkCardVideoPrompt(c.prompt, c.pictures, 8); got != c.want {
			t.Errorf("camera, %s:\n got %s\nwant %s", name, got, c.want)
		}
	}

	// A time on the first shot, however it is written.
	const timed = "[Shot 1] in `integrated_multimodal_description` has a time: the first shot has none, so remove it."
	for _, time := range []string{"(00:00.000) ", "[00:00] ", "(At 00:00.000) ", "At (00:00) ", "00:00, ", "00:00 - ", "00:00- ", "- 00:00 "} {
		want := timed
		if strings.HasPrefix(time, "-") {
			want = "" // a dash before it is no time form
		}
		if got := checkCardVideoPrompt(inA("[Shot 1] ", "[Shot 1] "+time), 0, 8); got != want {
			t.Errorf("first shot %q:\n got %s\nwant %s", time, got, want)
		}
	}

	// A quote with no partner: the sentence says so, not that the words are
	// outside quotes.
	lone := inA(rain, rain+` a " pipe beside a sign reading "营业中".`)
	const odd = "`integrated_multimodal_description` has a line where a straight double quote is opened and not closed, so \"rgles. a 营业中\\\". No te\" there counts as outside the quotes: close that quote or remove it, and write an inch mark as the word inch."
	if got := checkCardVideoPrompt(lone, 0, 8); got != odd {
		t.Errorf("a lone quote:\n got %s\nwant %s", got, odd)
	}
	// Beside an inch mark the line has two quotes, and one is still not closed.
	inch := inA(rain, rain+` A 6" pipe beside a sign reading "营业中`)
	if got := checkCardVideoPrompt(inch, 0, 8); !strings.HasPrefix(got, "`integrated_multimodal_description` has a line where a straight double quote is opened and not closed, so ") {
		t.Errorf("an inch mark and an open quote:\n got %s", got)
	}

	// A linked picture that only a loose line speaks of has no job.
	loose := inB("\n\nsummary:", "\nThe colours follow <Picture 3>.\n\nsummary:")
	const jobless = "<Picture 3> is linked into this card but has no job in `subject_definitions`: give it a line of its own that starts with <Picture 3>, or name it in a subject's line, or unlink the picture."
	if got := checkCardVideoPrompt(loose, 3, 8); got != jobless {
		t.Errorf("a picture in a loose line:\n got %s\nwant %s", got, jobless)
	}

	// A subject that no picture shows gets no label.
	invented := inB("\n\nsummary:", "\n<Subject 2> is a grey gull on the quay.\n\nsummary:")
	const unsourced = "The `subject_definitions` line of <Subject 2> names no linked picture: name the picture it comes from, such as <Picture 1>, in that line, or drop the label and describe it in plain words inside the shot."
	if got := checkCardVideoPrompt(invented, 2, 8); got != unsourced {
		t.Errorf("a subject of no picture:\n got %s\nwant %s", got, unsourced)
	}

	// The last field is one line: a further one right under it would be sent to
	// the video model.
	const after = "There is text after the text of `non_diegetic_music` (%s): remove it, nothing may follow the last field."
	for _, c := range []struct {
		prompt   string
		pictures int
		extra    string
	}{
		{a + "\nLet me know if you want changes.", 0, `"Let me know if you want changes."`},
		{inB("non_diegetic_music:\nN/A", "non_diegetic_music:\nSoft strings, slow.\nThat is all."), 2, `"That is all."`},
		{inB("non_diegetic_music:\nN/A", "non_diegetic_music: Soft strings, slow.\nThat is all."), 2, `"That is all."`},
	} {
		if got, want := checkCardVideoPrompt(c.prompt, c.pictures, 8), fmt.Sprintf(after, c.extra); got != want {
			t.Errorf("a second line of the last field:\n got %s\nwant %s", got, want)
		}
	}

	long := inA(rain, rain+strings.Repeat(" Rain falls.", 600))
	if got := checkCardVideoPrompt(long, 0, 8); !strings.HasPrefix(got, "The prompt has ") || !strings.HasSuffix(got, " characters and may have at most 6000: shorten it, starting with `integrated_multimodal_description`.") {
		t.Error(got)
	}
}

// What the form allows is not refused.
func TestCardVideoPromptAllowsWhatTheFormAllows(t *testing.T) {
	a, b := skillExamples(t)
	const rain = "Rain taps on the paper and the water gurgles."
	for name, c := range map[string]struct {
		prompt   string
		pictures int
	}{
		"speech in its own language": {strings.Replace(a, rain, rain+" A young woman with a soft voice (S1) says: <d>[Chinese] 走吧。</d>", 1), 0},
		"words on screen":            {strings.Replace(a, rain, rain+` A sign reads "营业中".`, 1), 0},
		"later shots":                {strings.Replace(a, rain, rain+" [Shot 2] At 00:03.000, the camera cuts to the drain. [Shot 3] At 00:05.500, the camera cuts to the sky.", 1), 0},
		"N/A for both sounds":        {a[:strings.Index(a, "overall_soundscape:")] + "overall_soundscape: N/A\n\nnon_diegetic_music: N/A\n", 0},
		"one task":                   {strings.Replace(b, "[keyframe completion + reference generation]", "[keyframe completion]", 1), 2},
		// The skill no longer explains this marker; a line that uses it passes.
		"the fourth marker":       {strings.Replace(b, "(appears in [Shot 1]): fully_preserved", "(appears in [Shot 1]): attribute_transfer", 1), 2},
		"the tasks the other way": {strings.Replace(b, "[keyframe completion + reference generation]", "[reference generation + keyframe completion]", 1), 2},
		// An aspect ratio is no time.
		"a wide ratio first":     {strings.Replace(a, "[Shot 1] ", "[Shot 1] 2.35:1 widescreen, ", 1), 0},
		"16:9 first":             {strings.Replace(a, "[Shot 1] ", "[Shot 1] 16:9 ", 1), 0},
		"21:9 first":             {strings.Replace(a, "[Shot 1] ", "[Shot 1] 21:9, ", 1), 0},
		"a ratio in brackets":    {strings.Replace(a, "[Shot 1] ", "[Shot 1] (16:9) ", 1), 0},
		"an inch mark":           {strings.Replace(a, rain, rain+` A 6" pipe beside a sign reading "营业中".`, 1), 0},
		"a digit before closing": {strings.Replace(a, rain, rain+` A door plate reads "第5".`, 1), 0},
		"two inch marks":         {strings.Replace(a, rain, rain+` A 6" pipe and a 4" pipe.`, 1), 0},
		"music on its own line":  {strings.Replace(b, "non_diegetic_music:\nN/A", "non_diegetic_music:\nSoft strings, slow. Quiet at the end.", 1), 2},
	} {
		if got := checkCardVideoPrompt(c.prompt, c.pictures, 8); got != "" {
			t.Errorf("%s: %s", name, got)
		}
	}
}

func TestAssistCheckVideoPrompt(t *testing.T) {
	s := testService(t)
	canvas, e := s.CreateCanvas("画布")
	if e != nil {
		t.Fatal(e)
	}
	const prose = "A paper boat floats down a gutter."
	check := func() string {
		t.Helper()
		got, e := s.AssistCheckVideoPrompt(canvas.ID, prose, 0, 5)
		if e != nil {
			t.Fatal(e)
		}
		return got
	}
	if got := check(); got != "" {
		t.Fatal("no video service, so nothing to check:", got)
	}
	save := func(model string) {
		t.Helper()
		existing, _ := List[Connection](s.store, "connection")
		for _, c := range existing {
			if e := s.DeleteConnection(c.ID); e != nil {
				t.Fatal(e)
			}
		}
		if _, e := s.SaveConnection(ConnectionInput{Kind: kindVideo, Name: "视频", BaseURL: "https://relay.example.com/v1", Model: model, Key: assistTestKey}); e != nil {
			t.Fatal(e)
		}
	}
	// The page asks with an empty prompt whether the model needs a form at all.
	empty := func() string {
		t.Helper()
		got, e := s.AssistCheckVideoPrompt(canvas.ID, "", 1, 5)
		if e != nil {
			t.Fatal(e)
		}
		return got
	}
	save("seedance-video")
	if got := check() + empty(); got != "" {
		t.Fatal("another video model:", got)
	}
	save("H3-Turbo")
	if got := empty(); !strings.HasPrefix(got, "The prompt is empty") {
		t.Fatal(got)
	}
	if got := check(); !strings.HasPrefix(got, "The prompt has none of the field names of form A") {
		t.Fatal(got)
	}
	a, _ := skillExamples(t)
	if got, e := s.AssistCheckVideoPrompt(canvas.ID, a, 0, 8); e != nil || got != "" {
		t.Fatal(got, e)
	}
	if _, e := s.AssistCheckVideoPrompt("gone", prose, 0, 5); e == nil {
		t.Fatal("a canvas that is not there")
	}
}
