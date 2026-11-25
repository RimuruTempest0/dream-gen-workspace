//go:build desktopqa

package core

import "time"

// SetTestVideoTimes shortens the waits of the video queue for the desktop QA
// (the real ones are 30 seconds before the first look, 15 between looks and 60
// before a resend).
func SetTestVideoTimes(first, every, resend time.Duration) {
	videoFirstPoll, videoPollEvery, videoResendWait = first, every, resend
}
