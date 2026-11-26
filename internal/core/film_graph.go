package core

// The picture of a 成片 as ffmpeg is told to make it (0.9.3). Everything here is
// text: the filter graph and the arguments are made from a description of the
// film, so they can be checked without running anything.
//
//	every clip:   scaled into the film's size (black bars, never stretched), 30
//	              frames a second, cut to a whole number of frames, and with a
//	              sound track of exactly the same length (silence when the clip has
//	              none); with the fade transition it fades in and out of black
//	all clips:    joined with concat (no overlap, so the length is the sum)
//	picture:      字幕 laid over it (ASS, libass), the 片头标题 (drawtext), nv12
//	sound:        the clips' sound; with 背景音乐 the music, looped, lowered and
//	              made lower still while the narration speaks (sidechain), mixed
//	              in; one loudness pass at the end

import (
	"fmt"
	"math"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"
)

const (
	filmFPS = 30
	// fadeSeconds is how long a clip takes to fade in or out of black.
	fadeSeconds = 0.3
	// titleSeconds is how long the 片头标题 stays; titleFade of it is fading in and out.
	titleSeconds = 2.0
	titleFade    = 0.3
	// titleSizeRatio and titleBox: the title is this much of the picture's height
	// and takes at most this much of its width.
	titleSizeRatio = 0.07
	titleBox       = 0.9
	musicFadeIn    = 1.0
	musicFadeOut   = 2.0
	filmAudioRate  = 48000
	// bitsPerPixel gives the video's bit rate: 768 x 1376 at 30 frames is about 6 Mbps.
	bitsPerPixel = 0.19
	minBitrate   = 1_500_000
	maxBitrate   = 20_000_000
)

// filmClip is what the graph needs to know about one clip.
type filmClip struct {
	// Frames is the clip's length in frames at 30 a second.
	Frames   int
	HasAudio bool
}

// filmSpec describes a film.
type filmSpec struct {
	Width, Height int
	Clips         []filmClip
	Fade          bool
	// Captions: the working folder holds sub.ass. Title: it holds title.txt, drawn
	// at TitleSize pixels in the font file (or by font name when FontFile is "").
	Captions  bool
	Title     bool
	TitleSize int
	FontFile  string
	// Music: input number MusicInput is the music, played at MusicVolume (0 to 1).
	Music       bool
	MusicInput  int
	MusicVolume float64
}

func (f filmSpec) seconds() float64 {
	frames := 0
	for _, c := range f.Clips {
		frames += c.Frames
	}
	return float64(frames) / filmFPS
}

// sec writes a time for a filter argument.
func sec(v float64) string {
	return strings.TrimRight(strings.TrimRight(strconv.FormatFloat(v, 'f', 5, 64), "0"), ".")
}

// escapeFilterPath writes a Windows path for the argument of a filter: slashes
// forward, the colon of the drive escaped.
func escapeFilterPath(p string) string {
	p = strings.ReplaceAll(filepath.ToSlash(p), ":", `\:`)
	return strings.ReplaceAll(p, "'", `'\''`)
}

// graph is the filter graph of the film: its text and the labels of its two
// outputs, [vout] and [aout].
func (f filmSpec) graph() string {
	var g []string
	var join strings.Builder
	for i, c := range f.Clips {
		dur := float64(c.Frames) / filmFPS
		fade := math.Min(fadeSeconds, dur/3)
		v := fmt.Sprintf("[%d:v:0]scale=%d:%d:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=%d,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=%d,setpts=PTS-STARTPTS",
			i, f.Width, f.Height, f.Width, f.Height, filmFPS, c.Frames)
		if f.Fade {
			v += fmt.Sprintf(",fade=t=in:st=0:d=%s,fade=t=out:st=%s:d=%s", sec(fade), sec(dur-fade), sec(fade))
		}
		g = append(g, v+fmt.Sprintf("[v%d]", i))
		var a string
		if c.HasAudio {
			a = fmt.Sprintf("[%d:a:0]aresample=%d,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=%s,atrim=end=%s,asetpts=PTS-STARTPTS", i, filmAudioRate, sec(dur), sec(dur))
		} else {
			a = fmt.Sprintf("anullsrc=r=%d:cl=stereo:d=%s,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS", filmAudioRate, sec(dur))
		}
		if f.Fade {
			a += fmt.Sprintf(",afade=t=in:st=0:d=%s,afade=t=out:st=%s:d=%s", sec(fade), sec(dur-fade), sec(fade))
		}
		g = append(g, a+fmt.Sprintf("[a%d]", i))
		fmt.Fprintf(&join, "[v%d][a%d]", i, i)
	}
	g = append(g, fmt.Sprintf("%sconcat=n=%d:v=1:a=1[vc][ac]", join.String(), len(f.Clips)))
	chain := []string{}
	if f.Captions {
		chain = append(chain, "subtitles=sub.ass")
	}
	if f.Title {
		font := "font='Microsoft YaHei'"
		if f.FontFile != "" {
			font = "fontfile='" + escapeFilterPath(f.FontFile) + "'"
		}
		alpha := fmt.Sprintf("if(lt(t,%s),t/%s,if(lt(t,%s),1,max(0,(%s-t)/%s)))",
			sec(titleFade), sec(titleFade), sec(titleSeconds-titleFade), sec(titleSeconds), sec(titleFade))
		chain = append(chain, fmt.Sprintf("drawtext=textfile=title.txt:expansion=none:%s:fontsize=%d:fontcolor=white:borderw=%d:bordercolor=black:x=(w-text_w)/2:y=(h/3-text_h)/2:alpha='%s':enable='lt(t,%s)'",
			font, f.TitleSize, max(2, f.TitleSize/14), alpha, sec(titleSeconds)))
	}
	chain = append(chain, "format=nv12")
	g = append(g, "[vc]"+strings.Join(chain, ",")+"[vout]")
	total := f.seconds()
	if f.Music {
		g = append(g,
			"[ac]asplit=2[nar][sc]",
			fmt.Sprintf("[%d:a:0]aresample=%d,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=%s,asetpts=PTS-STARTPTS,volume=%s,afade=t=in:st=0:d=%s,afade=t=out:st=%s:d=%s[mus]",
				f.MusicInput, filmAudioRate, sec(total), sec(f.MusicVolume), sec(musicFadeIn), sec(math.Max(0, total-musicFadeOut)), sec(musicFadeOut)),
			"[mus][sc]sidechaincompress=threshold=0.02:ratio=6:attack=20:release=400[duck]",
			fmt.Sprintf("[nar][duck]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=%d[aout]", filmAudioRate),
		)
	} else {
		g = append(g, fmt.Sprintf("[ac]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=%d[aout]", filmAudioRate))
	}
	return strings.Join(g, ";\n") + "\n"
}

// bitrate is the video bit rate for a picture of this size.
func bitrate(w, h int) int {
	b := int(math.Round(float64(w*h)*filmFPS*bitsPerPixel/100000)) * 100000
	return min(maxBitrate, max(minBitrate, b))
}

// titleFontSize is the size of the 片头标题: 7% of the height, smaller when the
// title would be wider than 90% of the picture.
func titleFontSize(title string, width, height int) int {
	size := int(math.Round(float64(height) * titleSizeRatio))
	em := 0.0
	for _, r := range title {
		switch {
		case isWide(r):
			em++
		case unicode.IsSpace(r):
			em += 0.35
		default:
			em += 0.62
		}
	}
	if em > 0 {
		if fit := int(math.Floor(float64(width) * titleBox / em)); fit < size {
			size = fit
		}
	}
	return max(12, size)
}

// args are the arguments of the run that makes the film: the input files in
// order (the music last, looped), the graph in a file of the working folder, and
// the encoder settings. output is where the video is written.
func (f filmSpec) args(inputs []string, music string, output string) []string {
	a := []string{"-hide_banner", "-nostdin", "-y", "-nostats", "-progress", "pipe:1"}
	for _, in := range inputs {
		a = append(a, "-i", in)
	}
	if f.Music {
		a = append(a, "-stream_loop", "-1", "-i", music)
	}
	a = append(a,
		"-/filter_complex", "graph.txt",
		"-map", "[vout]", "-map", "[aout]", "-map_metadata", "-1",
		"-r", strconv.Itoa(filmFPS),
		"-c:v", "h264_mf", "-b:v", strconv.Itoa(bitrate(f.Width, f.Height)), "-g", strconv.Itoa(filmFPS*2),
		"-c:a", "aac", "-b:a", "192k", "-ar", strconv.Itoa(filmAudioRate), "-ac", "2",
		"-movflags", "+faststart",
		"-t", sec(f.seconds()),
		"-f", "mp4", output)
	return a
}
