package core

import (
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestCaptionsCutAtSentencesAndDropStops(t *testing.T) {
	cases := []struct {
		name, in string
		want     []string
	}{
		{"chinese", "清晨的海边，一只小狗在沙滩上奔跑。它回头望向远方，尾巴摇得很快。", []string{"清晨的海边，一只小狗在沙滩上奔跑", "它回头望向远方，尾巴摇得很快"}},
		{"question and exclamation stay", "你好吗？我很好！", []string{"你好吗？", "我很好！"}},
		{"ellipsis stays", "他想了很久……然后走了。", []string{"他想了很久……", "然后走了"}},
		{"newline is a break", "第一行\n第二行", []string{"第一行", "第二行"}},
		{"english", "It was a bright morning. The dog ran fast!", []string{"It was a bright morning", "The dog ran fast!"}},
		{"a point inside a number is no end", "Pi is about 3.14 and e is 2.71. Fine.", []string{"Pi is about 3.14 and e is 2.71", "Fine"}},
		{"quote after the end belongs to the sentence", "他说：“走吧。”然后离开了。", []string{"他说：“走吧。”", "然后离开了"}},
		{"japanese", "朝の海辺で、子犬が砂浜を走っています。", []string{"朝の海辺で", "子犬が砂浜を走っています"}},
		{"korean", "아침 바닷가에서 강아지가 모래사장을 달립니다.", []string{"아침 바닷가에서 강아지가", "모래사장을 달립니다"}},
		{"empty", "  \n ", nil},
	}
	for _, c := range cases {
		if got := captionsOf(c.in); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %q gave %q, want %q", c.name, c.in, got, c.want)
		}
	}
}

func TestLongSentencesAreCutAtCommasThenByLength(t *testing.T) {
	// Chinese: commas, packed as full as 16 characters allow.
	zh := "清晨的海边有一只金色的小狗，它在沙滩上欢快地奔跑，浪花在它身后涌起，海风吹动着它蓬松的毛发。"
	got := captionsOf(zh)
	if len(got) < 2 {
		t.Fatal(got)
	}
	for _, line := range got {
		if w := captionWidth(line, true); w > captionWideLimit {
			t.Errorf("%q is %.1f wide", line, w)
		}
	}
	// What is left is the narration's own words: nothing is lost or made up (the stops at the ends aside).
	if strings.ReplaceAll(strings.Join(got, ""), "，", "") != strings.ReplaceAll(strings.TrimSuffix(zh, "。"), "，", "") {
		t.Errorf("words changed: %q", got)
	}
	// No punctuation at all: cut by length.
	plain := strings.Repeat("海", 40)
	cut := captionsOf(plain)
	if len(cut) != 3 || strings.Join(cut, "") != plain {
		t.Fatal(cut)
	}
	for _, line := range cut {
		if utf8.RuneCountInString(line) > 16 {
			t.Errorf("%q is too long", line)
		}
	}
	// English: 42 characters, cut at spaces.
	en := "It was a bright morning by the sea and the small golden dog ran along the sand as fast as it could go"
	lines := captionsOf(en)
	if len(lines) < 3 || strings.Join(lines, " ") != en {
		t.Fatal(lines)
	}
	for _, line := range lines {
		if captionWidth(line, false) > captionNarrowLimit {
			t.Errorf("%q is too long", line)
		}
	}
	// A word longer than a line is cut inside.
	if long := captionsOf(strings.Repeat("a", 100)); len(long) != 3 || strings.Join(long, "") != strings.Repeat("a", 100) {
		t.Fatal(long)
	}
	// A number with a comma is not cut at it.
	if got := captionsOf("It cost 1,000 dollars in total and more"); len(got) != 1 {
		t.Fatal(got)
	}
}

func TestSilenceIsParsedAndSpeechIsWhatIsBetween(t *testing.T) {
	header := `Input #0, mov,mp4, from 'c.mp4':
  Duration: 00:00:05.18, start: 0.000000, bitrate: 3138 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 768x1376, 3008 kb/s, 24 fps, 24 tbr, 12288 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 32000 Hz, stereo, fltp, 125 kb/s (default)
`
	info, e := parseClipInfo(header)
	if e != nil || info.Duration != 5.18 || info.Width != 768 || info.Height != 1376 || !info.HasAudio || info.SpeechOn != -1 || info.SpeechOff != -1 {
		t.Fatal(info, e)
	}
	info.applySilence(`[silencedetect @ 0000017b368c2e00] silence_start: 0
[silencedetect @ 0000017b368c2e00] silence_end: 0.434219 | silence_duration: 0.434219
[silencedetect @ 0000017b368c2e00] silence_start: 2.858031
[silencedetect @ 0000017b368c2e00] silence_end: 3.263 | silence_duration: 0.404969
[silencedetect @ 0000017b368c2e00] silence_start: 4.6`)
	if info.SpeechOn != 0.434219 || info.SpeechOff != 4.6 {
		t.Fatal("speech", info.SpeechOn, info.SpeechOff)
	}
	// A silence in the middle (a pause) is not the end of the speech.
	mid := clipInfo{Duration: 5, SpeechOn: -1, SpeechOff: -1}
	mid.applySilence("silence_start: 2\nsilence_end: 3 | silence_duration: 1\n")
	if mid.SpeechOn != -1 || mid.SpeechOff != -1 {
		t.Fatal(mid)
	}
	// No sound track, no size.
	silent, e := parseClipInfo("  Duration: 00:00:02.00, start: 0\n  Stream #0:0: Video: mpeg4 (Simple Profile), yuv420p, 160x90 [SAR 1:1 DAR 16:9], 25 fps\n")
	if e != nil || silent.HasAudio || silent.Width != 160 || silent.Height != 90 {
		t.Fatal(silent, e)
	}
	if _, e = parseClipInfo("nothing here"); e == nil {
		t.Fatal("no duration, and it said yes")
	}
	// Without silence found the speech is from 0.2 s to 0.6 s before the end.
	if from, to := speechSpan(clipInfo{SpeechOn: -1, SpeechOff: -1}, 6); from != 0.2 || to != 5.4 {
		t.Fatal(from, to)
	}
	if from, to := speechSpan(clipInfo{SpeechOn: 0.5, SpeechOff: 5}, 6); from != 0.5 || to != 5 {
		t.Fatal(from, to)
	}
	// A "speech" shorter than half a second is not believed.
	if from, to := speechSpan(clipInfo{SpeechOn: 3, SpeechOff: 3.2}, 6); from != 0.2 || to != 5.4 {
		t.Fatal(from, to)
	}
}

func TestCaptionTimesFollowTheSpeechAndNoLineIsShorterThanTheLeast(t *testing.T) {
	times := shareTimes([]string{"一二三四五六", "一二", "一二三四"}, 1, 7)
	sum := 0.0
	for _, v := range times {
		if v < captionMin-1e-9 {
			t.Errorf("a line of %.2f s", v)
		}
		sum += v
	}
	if sum < 5.999 || sum > 6.001 {
		t.Fatal("the lines must fill the speech", sum)
	}
	// By length: the longer line has the longer time (the short one is lifted to the least).
	if !(times[0] > times[2] && times[2] > times[1]) {
		t.Fatal(times)
	}
	// Not enough room for the least time: they share what there is.
	tight := shareTimes([]string{"一", "二", "三", "四"}, 0, 2)
	for _, v := range tight {
		if v < 0.499 || v > 0.501 {
			t.Fatal(tight)
		}
	}
	// Whole shots on the timeline: contiguous, inside the clip, in centiseconds.
	caps := captionsOfShot("清晨的海边。小狗在跑。", clipInfo{SpeechOn: 0.4, SpeechOff: 5.5}, 10, 6, false)
	if len(caps) != 2 || caps[0].Start != 10400 || caps[1].End != 15500 || caps[0].End != caps[1].Start {
		t.Fatal(caps)
	}
	// With fade enabled, captions stay outside the 0.3 s fade-in and fade-out windows.
	faded := captionsOfShot("清晨的海边。小狗在跑。", clipInfo{SpeechOn: 0.05, SpeechOff: 5.95}, 0, 6, true)
	if len(faded) != 2 || faded[0].Start < 300 || faded[1].End > 5700 {
		t.Fatal("faded captions overlapped transition:", faded)
	}
	for _, c := range caps {
		if c.Start%10 != 0 || c.End%10 != 0 || c.End <= c.Start || c.End > 16000 {
			t.Fatal(c)
		}
	}
}

func TestASSAndSRTAgreeAndAreSafe(t *testing.T) {
	caps := []Caption{{Start: 500, End: 3000, Text: "清晨的海边"}, {Start: 3000, End: 61230, Text: "A {bold} \\N word"}}
	srt := writeSRT(caps)
	want := "\xef\xbb\xbf1\r\n00:00:00,500 --> 00:00:03,000\r\n清晨的海边\r\n\r\n2\r\n00:00:03,000 --> 00:01:01,230\r\nA {bold} \\N word\r\n\r\n"
	if srt != want {
		t.Fatalf("srt:\n%q\nwant\n%q", srt, want)
	}
	ass := writeASS(caps, "한국어 제목 {v} Tiếng Việt 日本語 中文", 768, 1376)
	for _, part := range []string{
		"PlayResX: 768", "PlayResY: 1376",
		"Style: Default,Microsoft YaHei,62,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,4,0,2,38,38,110,1",
		"Style: Title,Malgun Gothic,",
		",8,38,38,",
		"Dialogue: 1,0:00:00.00,0:00:02.00,Title,,0,0,0,,{\\fad(300,300)}한국어 제목 ｛v｝ Tiếng Việt 日本語 中文",
		"Dialogue: 0,0:00:00.50,0:00:03.00,Default,,0,0,0,,清晨的海边",
		"Dialogue: 0,0:00:03.00,0:01:01.23,Default,,0,0,0,,",
	} {
		if !strings.Contains(ass, part) {
			t.Errorf("the ASS lacks %q:\n%s", part, ass)
		}
	}
	// Title-only ASS (subtitles off) still writes the Title style and Dialogue.
	titleOnly := writeASS(nil, "开场标题", 768, 1376)
	if !strings.Contains(titleOnly, "Style: Title,Microsoft YaHei,96,") || !strings.Contains(titleOnly, "Dialogue: 1,0:00:00.00,0:00:02.00,Title,,0,0,0,,{\\fad(300,300)}开场标题") {
		t.Errorf("title-only ASS missing Title:\n%s", titleOnly)
	}
	// Braces and backslashes of the narration are never read as ASS commands.
	for _, line := range strings.Split(ass, "\r\n") {
		if strings.HasPrefix(line, "Dialogue: 0") && strings.Contains(line, "bold") && (strings.Contains(line, "{") || strings.Contains(line, `\N`)) {
			t.Errorf("unsafe text: %s", line)
		}
	}
}

func TestFontForTextAndKoreanSpaceWrapping(t *testing.T) {
	if g := fontForText("清晨的海边"); g != "Microsoft YaHei" {
		t.Errorf("zh: %q", g)
	}
	if g := fontForText("朝の海辺で走っています"); g != "Yu Gothic" {
		t.Errorf("ja: %q", g)
	}
	if g := fontForText("아침 바닷가에서 강아지가 달립니다"); g != "Malgun Gothic" {
		t.Errorf("ko: %q", g)
	}
	if g := fontForText("Tiếng Việt và lời dẫn"); g != "Segoe UI" {
		t.Errorf("vi: %q", g)
	}
	if g := fontForText("A bright morning"); g != "Segoe UI" {
		t.Errorf("en: %q", g)
	}
	ko := "아침 바닷가에서 강아지가 모래사장을 달립니다"
	broken := captionBreaks(ko, 768, 1376)
	rows := strings.Split(broken, `\N`)
	if len(rows) != 2 || strings.Join(rows, " ") != ko {
		t.Fatalf("Korean wrap did not break cleanly at a space: %q", broken)
	}
}

func TestLongCaptionsAreBrokenIntoRowsThatFit(t *testing.T) {
	// 16 Chinese characters on a 768 wide picture (62 px letters) take two rows.
	text := "清晨的海边一只小狗在沙滩上奔跑"
	if got := captionBreaks(text, 768, 1376); !strings.Contains(got, `\N`) || strings.Count(got, `\N`) != 1 {
		t.Fatal(got)
	}
	// On a wide picture the same line is one row.
	if got := captionBreaks(text, 1376, 768); strings.Contains(got, `\N`) {
		t.Fatal(got)
	}
	// English breaks at a space, near the middle.
	en := "It was a bright morning by the sea and the dog ran fast"
	got := captionBreaks(en, 768, 1376)
	if strings.Count(got, `\N`) != 1 || strings.Replace(got, `\N`, " ", 1) != en {
		t.Fatal(got)
	}
	// A break never leaves a closing mark at the head of a row.
	for _, row := range strings.Split(captionBreaks("清晨的海边一只小狗在沙滩上奔跑，它回头望向远方。", 768, 1376), `\N`) {
		if strings.HasPrefix(row, "，") || strings.HasPrefix(row, "。") {
			t.Fatal("a row starts with a stop:", row)
		}
	}
}

func TestARowBreaksAtACommaWhenOneIsNearTheMiddle(t *testing.T) {
	got := captionBreaks("清晨的海边，一只小狗在沙滩上奔跑", 768, 1376)
	if got != `清晨的海边，\N一只小狗在沙滩上奔跑` {
		t.Fatal(got)
	}
	// Not when the comma is far from the middle: the rows are then balanced by width.
	got = captionBreaks("好，我们现在一起去海边看日出吧朋友", 768, 1376)
	if strings.HasPrefix(got, `好，\N`) {
		t.Fatal(got)
	}
}
