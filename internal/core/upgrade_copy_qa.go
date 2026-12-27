//go:build desktopqa

package core

import (
	"os"
	"path/filepath"
)

// WriteTestBlockedDataFolder makes root a data folder as an older program left
// it, with a file where the copies before an update go, so the next start of the
// service cannot copy it and has that to say.
func WriteTestBlockedDataFolder(root string) error {
	st, e := Open(root)
	if e != nil {
		return e
	}
	e = st.Put("preferences", programVersionPrefKey, "0.8.3")
	if closeError := st.Close(); e == nil {
		e = closeError
	}
	if e != nil {
		return e
	}
	return os.WriteFile(filepath.Join(root, upgradeCopyDir), []byte("desktop QA"), 0o600)
}
