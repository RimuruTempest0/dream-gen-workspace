package core

// The skills of the 协作助手 (0.9.22): the files of assist_skills/, embedded in
// the program and put into its system prompt (assist_prompt.go) by what the
// canvas uses. playbook.md says how this program makes a film, directing.md what
// one clip can hold, video-h3.md and video-plain.md how a video prompt is
// written for the video model the canvas uses. They are not the builtin_skills
// of the image agent (skills.go): they are not records, and the person never
// sees or edits them.
//
// The video form notes (video-h3.md) are our own wording of the rules of
// MiniMax's H3 prompt guide: github.com/MiniMax-AI/MiniMax-H3, directory
// skills/h3-prompt-writing, files SKILL.md, references/base-en.txt and
// references/ref-en.txt, commit a107547fa669c509b8e6363fe18378d46ab3066c, read
// 2026-12-28 (not copied, not shipped as a file; see
// docs/adr/0009-clip-prompt-rewrite.md for why). The directing notes
// (directing.md) rest on the prompting guides of the makers of video models and
// on public director skills, read 2026-12-28, in our own wording.

import (
	"embed"
	"fmt"
	"io/fs"
	"strings"
)

//go:embed assist_skills/*.md
var assistSkillFiles embed.FS

// The bodies are read when the program starts, so that a broken file stops it
// there and not at a person's first message.
var (
	assistSkillPlaybook   = assistSkill(assistSkillFiles, "playbook")
	assistSkillDirecting  = assistSkill(assistSkillFiles, "directing")
	assistSkillVideoH3    = assistSkill(assistSkillFiles, "video-h3")
	assistSkillVideoPlain = assistSkill(assistSkillFiles, "video-plain")
)

// assistSkill is the body of the skill file assist_skills/<name>.md of files:
// the text after the front matter, CR LF made LF, trimmed. It panics for a file
// that is missing or has no front matter with name and when.
func assistSkill(files fs.FS, name string) string {
	path := "assist_skills/" + name + ".md"
	raw, e := fs.ReadFile(files, path)
	if e != nil {
		panic(fmt.Sprintf("assist skill %s: %v", path, e))
	}
	text := strings.ReplaceAll(string(raw), "\r\n", "\n")
	rest, opened := strings.CutPrefix(text, "---\n")
	front, body, closed := strings.Cut(rest, "\n---\n")
	if !opened || !closed {
		panic("assist skill " + path + ": no front matter")
	}
	fields := map[string]string{}
	for _, line := range strings.Split(front, "\n") {
		if key, value, ok := strings.Cut(line, ":"); ok {
			fields[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
	}
	if fields["name"] == "" || fields["when"] == "" {
		panic("assist skill " + path + ": the front matter needs name and when")
	}
	return strings.TrimSpace(body)
}
