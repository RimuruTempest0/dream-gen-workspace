//go:build desktopqa

package core

import "time"

// SetTestVideoTimes shortens the waits of the video queue for the desktop QA
// (the real ones are 30 seconds before the first look and 15 between looks).
func SetTestVideoTimes(first, every time.Duration) {
	videoFirstPoll, videoPollEvery = first, every
}
