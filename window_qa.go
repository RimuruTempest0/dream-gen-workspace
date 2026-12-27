//go:build desktopqa

package main

import (
	"errors"
	"os"
	"sync"
	"syscall"
	"unsafe"
)

// The desktop tests are written for a display at 100%. The QA webview draws the
// page at that scale on any display (scripts\desktop-qa.ps1); QAPinWindow gives
// the window the inside it has there, in real pixels. A run then sees the same
// page whatever the display's scale is (frontend\tests\desktop-screen.ts asks
// for it before the first spec).

var (
	qaUser32        = syscall.NewLazyDLL("user32.dll")
	qaEnumWindows   = qaUser32.NewProc("EnumWindows")
	qaWindowProcess = qaUser32.NewProc("GetWindowThreadProcessId")
	qaClassName     = qaUser32.NewProc("GetClassNameW")
	qaWindowRect    = qaUser32.NewProc("GetWindowRect")
	qaClientRect    = qaUser32.NewProc("GetClientRect")
	qaSetWindowPos  = qaUser32.NewProc("SetWindowPos")

	qaFinding sync.Mutex
	qaFinder  uintptr
	qaFound   uintptr
)

type qaRect struct{ left, top, right, bottom int32 }

func (r qaRect) size() (int, int) { return int(r.right - r.left), int(r.bottom - r.top) }

// qaWindow is the program's own window (0 when there is none yet).
func qaWindow() uintptr {
	qaFinding.Lock()
	defer qaFinding.Unlock()
	if qaFinder == 0 {
		qaFinder = syscall.NewCallback(func(window, _ uintptr) uintptr {
			var process uint32
			qaWindowProcess.Call(window, uintptr(unsafe.Pointer(&process)))
			if process != uint32(os.Getpid()) {
				return 1
			}
			name := make([]uint16, 64)
			n, _, _ := qaClassName.Call(window, uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)))
			// The class of a Wails window.
			if syscall.UTF16ToString(name[:n]) != "wailsWindow" {
				return 1
			}
			qaFound = window
			return 0
		})
	}
	qaFound = 0
	qaEnumWindows.Call(qaFinder, 0)
	return qaFound
}

// QAPinWindow makes the inside of the program's window width x height real
// pixels, where it is, and returns the inside it has afterwards. The smallest
// size of the window grows with the display's scale and is not asked here: the
// size of a test window is the test's.
func (a *App) QAPinWindow(width, height int) ([]int, error) {
	window := qaWindow()
	if window == 0 {
		return nil, errors.New("the program's window was not found")
	}
	var outer, inner qaRect
	qaWindowRect.Call(window, uintptr(unsafe.Pointer(&outer)))
	qaClientRect.Call(window, uintptr(unsafe.Pointer(&inner)))
	outerW, outerH := outer.size()
	innerW, innerH := inner.size()
	// Not moved, not raised, not made the active window; and without the
	// question that would keep it at its smallest size (SWP_NOSENDCHANGING).
	const noMove, noZOrder, noActivate, noSendChanging = 0x0002, 0x0004, 0x0010, 0x0400
	qaSetWindowPos.Call(window, 0, 0, 0, uintptr(width+outerW-innerW), uintptr(height+outerH-innerH), noMove|noZOrder|noActivate|noSendChanging)
	qaClientRect.Call(window, uintptr(unsafe.Pointer(&inner)))
	innerW, innerH = inner.size()
	return []int{innerW, innerH}, nil
}
