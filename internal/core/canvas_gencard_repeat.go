package core

// A card that was not changed is told apart (0.9.22): a request keeps the plan
// token it was confirmed with on its record, and a plan says repeat when the
// card's newest request was made with the same one. The 协作助手 does not ask the
// person to pay for that again unless they asked for another try; the person's
// own 生成 is not affected.

import (
	"database/sql"
	"errors"
)

// The records of the three generating cards, a request's first attempt only (an
// attempt the program made on its own is the same request), and of the images not
// one that was stopped before it was sent. One cancelled in flight went out and
// may be billed (mcpWasSent's rule), so it counts.
const (
	cardImageRecords = `kind='task' AND COALESCE(json_extract(body,'$.autoRetryOf'),'')='' AND COALESCE(json_extract(body,'$.policyRetryOf'),'')='' AND (COALESCE(json_extract(body,'$.status'),'')<>'canceled' OR COALESCE(json_extract(body,'$.diagnostic.startedAt'),'')<>'' OR COALESCE(json_extract(body,'$.diagnostic.upstreamJobID'),'')<>'')`
	cardClipRecords  = `kind='video_task' AND COALESCE(json_extract(body,'$.resendOf'),'')=''`
	cardAudioRecords = `kind='audio'`
)

// repeatLocked reports whether the newest request of the card was made with this
// plan token, whatever became of it. A request of an earlier version has none.
func (s *Service) repeatLocked(records, canvasID, cardID, token string) (bool, error) {
	var last string
	e := s.store.db.QueryRow(`SELECT COALESCE(json_extract(body,'$.planToken'),'') FROM objects WHERE `+records+
		` AND json_extract(body,'$.canvasID')=? AND json_extract(body,'$.cardID')=? ORDER BY created DESC,rowid DESC LIMIT 1`,
		canvasID, cardID).Scan(&last)
	if errors.Is(e, sql.ErrNoRows) {
		return false, nil
	}
	return e == nil && token != "" && last == token, e
}
