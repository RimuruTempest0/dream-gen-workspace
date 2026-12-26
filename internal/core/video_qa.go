//go:build desktopqa

package core

import "time"

// SetTestVideoTimes shortens the waits of the video queue for the desktop QA
// (the real ones are 30 seconds before the first look, 15 between looks and 60
// before a resend).
func SetTestVideoTimes(first, every, resend time.Duration) {
	videoFirstPoll, videoPollEvery, videoResendWait = first, every, resend
}

// SetTestFilmDelay makes a film wait this long before ffmpeg runs (desktop QA).
func SetTestFilmDelay(d time.Duration) { filmTestDelay = d }

// SetTestNoFFmpeg makes the program behave as if it had no ffmpeg (desktop QA), so the film card's
// "ffmpeg is missing" hint can be checked without removing the real ffmpeg.
func SetTestNoFFmpeg(missing bool) { filmTestNoFFmpeg = missing }
