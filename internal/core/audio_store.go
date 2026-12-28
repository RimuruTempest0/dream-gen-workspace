package core

// The recordings of the 音频卡片 (0.9.18): the data folder audio/ and the records
// that say what each file is. A record is written before its request is sent, so
// that a request cut by the program exiting is known after the restart.
// Finished recordings are paid for: the live data folder keeps them, like images
// and clips, also when no card shows them any more. A backup carries only the
// ones a card holds.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"imageworkbench/internal/i18n"
)

const (
	audioDir  = "audio"
	audioKind = "audio"

	// The states of a record. A running one is being asked for now; unknown ones
	// may have been charged.
	audioRunning = "running"
	audioDone    = "done"
	audioFailed  = "failed"
	audioUnknown = "unknown"
)

// CardAudio is one reading an 音频卡片 asked for. ID names the record and the
// file audio/<id>.wav, and is what the card keeps in `audios` once it is done.
type CardAudio struct {
	ID         string  `json:"id"`
	CanvasID   string  `json:"canvasID"`
	CardID     string  `json:"cardID"`
	RequestID  string  `json:"requestID"`
	Status     string  `json:"status"`
	File       string  `json:"file,omitempty"`
	Bytes      int64   `json:"bytes,omitempty"`
	Seconds    float64 `json:"seconds,omitempty"`
	Voice      string  `json:"voice,omitempty"`
	Error      string  `json:"error,omitempty"`
	CreatedAt  string  `json:"createdAt"`
	FinishedAt string  `json:"finishedAt,omitempty"`
	// PlanToken is what the request was confirmed with (0.9.22).
	PlanToken string `json:"planToken,omitempty"`
}

func audioFile(id string) string { return audioDir + "/" + id + ".wav" }

// audioFileOK reports whether a finished record names the file the program
// writes for it: nothing else in the data folder is served or copied out.
func audioFileOK(a CardAudio) bool {
	return a.Status == audioDone && validMediaID(a.ID) && a.File == audioFile(a.ID)
}

// settleAudiosLocked writes the records that could not be written when their
// reading ended.
func (s *Service) settleAudiosLocked() {
	for id, a := range s.readings.unsaved {
		if s.store.Put(audioKind, id, a) == nil {
			delete(s.readings.unsaved, id)
		}
	}
}

// audioRecordLocked is the record of this id as it stands, written or not.
func (s *Service) audioRecordLocked(id string) (CardAudio, error) {
	s.settleAudiosLocked()
	if a, ok := s.readings.unsaved[id]; ok {
		return a, nil
	}
	var a CardAudio
	e := s.store.Get(audioKind, id, &a)
	return a, e
}

// audiosByRequest finds the records of these request ids, written or not. Call
// it with s.mu held.
func (s *Service) audiosByRequest(ids []string) (map[string]CardAudio, error) {
	s.settleAudiosLocked()
	out := map[string]CardAudio{}
	// In pieces: a statement takes a limited number of values.
	for rest := ids; len(rest) > 0; {
		part := rest[:min(len(rest), 500)]
		rest = rest[len(part):]
		args := make([]any, len(part))
		for i, id := range part {
			args[i] = id
		}
		if e := s.scanAudios(out, args); e != nil {
			return nil, e
		}
	}
	for _, a := range s.readings.unsaved {
		if slices.Contains(ids, a.RequestID) {
			out[a.RequestID] = a
		}
	}
	return out, nil
}

// scanAudios adds the records of these request ids to out.
func (s *Service) scanAudios(out map[string]CardAudio, ids []any) error {
	marks := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	rows, e := s.store.db.Query(`SELECT body FROM objects WHERE kind='audio' AND json_extract(body,'$.requestID') IN (`+marks+`)`, ids...)
	if e != nil {
		return e
	}
	defer rows.Close()
	for rows.Next() {
		var body []byte
		var a CardAudio
		if e = rows.Scan(&body); e == nil {
			e = json.Unmarshal(body, &a)
		}
		if e != nil {
			return e
		}
		out[a.RequestID] = a
	}
	return rows.Err()
}

// recordingOnDisk is the running record a finished with its file, when the file
// is there. It is put in place whole (atomicWrite), so the reading was done and
// only the record was not written.
func recordingOnDisk(root string, a CardAudio) (CardAudio, bool) {
	if !validMediaID(a.ID) {
		return a, false
	}
	path, e := owned(root, audioFile(a.ID))
	if e != nil {
		return a, false
	}
	sound, e := os.ReadFile(path)
	if e != nil {
		return a, false
	}
	seconds, e := wavSeconds(sound)
	if e != nil {
		return a, false
	}
	a.Status, a.File, a.Bytes, a.Seconds = audioDone, audioFile(a.ID), int64(len(sound)), seconds
	return a, true
}

// recoverAudios runs when the program starts: a reading that was being asked for
// when the program ended is done when its recording is on the disk, and else may
// have been charged and has no result. Half-written files are deleted.
func (s *Service) recoverAudios() error {
	all, e := List[CardAudio](s.store, audioKind)
	if e != nil {
		return e
	}
	for _, a := range all {
		if a.Status != audioRunning {
			continue
		}
		done, ok := recordingOnDisk(s.store.Root, a)
		if ok {
			a = done
		} else {
			a.Status, a.Error = audioUnknown, s.msg("genAudio.err.interrupted")
		}
		a.FinishedAt = Now()
		if e = s.store.Put(audioKind, a.ID, a); e != nil {
			return e
		}
	}
	if entries, err := os.ReadDir(filepath.Join(s.store.Root, audioDir)); err == nil {
		for _, d := range entries {
			if strings.HasPrefix(d.Name(), ".partial-") {
				_ = os.Remove(filepath.Join(s.store.Root, audioDir, d.Name()))
			}
		}
	}
	return nil
}

// ---- what a backup keeps ---------------------------------------------------------------------

// heldAudios are the recordings and the requests the 音频卡片 hold.
func heldAudios(st *Store) (audios, requests map[string]bool, e error) {
	canvases, e := List[Canvas](st, "canvas")
	if e != nil {
		return nil, nil, e
	}
	audios, requests = map[string]bool{}, map[string]bool{}
	for _, c := range canvases {
		for _, card := range c.Cards {
			if card.Kind != cardAudioGen {
				continue
			}
			for _, id := range card.Audios {
				audios[id] = true
			}
			if card.ChosenAudio != "" {
				audios[card.ChosenAudio] = true
			}
			for _, id := range card.AudioRequests {
				requests[id] = true
			}
		}
	}
	return audios, requests, nil
}

// sanitizeAudios keeps in a backup only the records a card uses; a reading that
// was being asked for is an unknown one (it is not continued from a copy).
func sanitizeAudios(st *Store, lang string) error {
	audios, requests, e := heldAudios(st)
	if e != nil {
		return e
	}
	all, e := List[CardAudio](st, audioKind)
	if e != nil {
		return e
	}
	for _, a := range all {
		switch {
		case !audios[a.ID] && !requests[a.RequestID]:
			if e = st.Delete(audioKind, a.ID); e != nil {
				return e
			}
		case a.Status == audioRunning:
			a.Status, a.Error, a.FinishedAt = audioUnknown, i18n.T(lang, "genAudio.err.backupInterrupted"), Now()
			if e = st.Put(audioKind, a.ID, a); e != nil {
				return e
			}
		}
	}
	return nil
}

// keptAudioFiles are the ids (file names without .wav) a backup carries.
func keptAudioFiles(st *Store) (map[string]bool, error) {
	all, e := List[CardAudio](st, audioKind)
	if e != nil {
		return nil, e
	}
	keep := map[string]bool{}
	for _, a := range all {
		if a.Status == audioDone {
			keep[a.ID] = true
		}
	}
	return keep, nil
}

// ---- playing and saving ------------------------------------------------------------------------

// serveAudioMedia answers GET /media/audio/<id> (0.9.18): a finished recording,
// with Range (the player seeks). Only a finished record of the database, and only
// the file audio/<id>.wav.
func (s *Service) serveAudioMedia(w http.ResponseWriter, r *http.Request, id string) {
	if !validMediaID(id) {
		mediaError(w, http.StatusNotFound)
		return
	}
	for attempt := 0; attempt < mediaAttempts; attempt++ {
		if !s.serveAudio(w, r, id) {
			return
		}
	}
	mediaError(w, http.StatusServiceUnavailable)
}

// serveAudio answers one request; it returns true when the data folder was
// swapped while it worked and the request has to start over.
func (s *Service) serveAudio(w http.ResponseWriter, r *http.Request, id string) (retry bool) {
	m := &s.media
	s.mu.Lock()
	a, e := s.audioRecordLocked(id)
	root := s.store.Root
	epoch := m.epoch.Load()
	s.mu.Unlock()
	if e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			mediaError(w, http.StatusNotFound)
		} else {
			mediaError(w, http.StatusInternalServerError)
		}
		return false
	}
	if a.ID != id || !audioFileOK(a) {
		mediaError(w, http.StatusNotFound)
		return false
	}
	path, e := owned(root, a.File)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	m.fs.RLock()
	defer m.fs.RUnlock()
	if m.epoch.Load() != epoch {
		return true
	}
	f, e := os.Open(path)
	if e != nil {
		mediaError(w, http.StatusNotFound)
		return false
	}
	defer f.Close()
	info, e := f.Stat()
	if e != nil || !info.Mode().IsRegular() {
		mediaError(w, http.StatusNotFound)
		return false
	}
	h := w.Header()
	h.Set("Content-Type", "audio/wav")
	h.Set("Cache-Control", mediaCacheControl)
	h.Set("ETag", `"audio-`+id+`"`)
	h.Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", info.ModTime(), f)
	return false
}

// ExportAudioToPath copies a finished recording to the .wav file the customer
// chose.
func (s *Service) ExportAudioToPath(id, dest string) error {
	if strings.TrimSpace(dest) == "" {
		return s.fail("genAudio.err.noPath")
	}
	if !strings.EqualFold(filepath.Ext(dest), ".wav") {
		dest += ".wav"
	}
	s.mu.Lock()
	a, e := s.audioRecordLocked(id)
	root := s.store.Root
	s.mu.Unlock()
	if e != nil || a.ID != id || !audioFileOK(a) {
		return s.fail("genAudio.err.notReady")
	}
	s.media.fs.RLock()
	defer s.media.fs.RUnlock()
	src, e := owned(root, a.File)
	if e != nil {
		return e
	}
	in, e := os.Open(src)
	if e != nil {
		return s.fail("genAudio.err.notReady")
	}
	defer in.Close()
	tmp, e := os.CreateTemp(filepath.Dir(dest), ".audio-*")
	if e != nil {
		return s.fail("genAudio.err.export", "error", e)
	}
	name := tmp.Name()
	defer os.Remove(name)
	if _, e = io.Copy(tmp, in); e == nil {
		e = tmp.Sync()
	}
	if closeErr := tmp.Close(); e == nil {
		e = closeErr
	}
	if e != nil {
		return s.fail("genAudio.err.export", "error", e)
	}
	// An existing file of that name was confirmed by the save dialog.
	if e = os.Rename(name, dest); e != nil {
		return s.fail("genAudio.err.export", "error", e)
	}
	return nil
}
