package core

// Canvases (0.9.0): a canvas is one document in the objects store (kind
// "canvas") that holds the cards a customer has laid out and the links between
// them. The page saves the whole document; the revision keeps a stale page from
// overwriting a newer save.

import (
	"database/sql"
	"errors"
	"math"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"
)

const (
	maxCanvasNameRunes = 80
	maxCanvasCards     = 2000
	maxCanvasLinks     = 4000
	maxCanvasIDLen     = 64
	// Positions and sizes are in canvas units (about one screen pixel at zoom 1).
	maxCanvasCoord = 1_000_000
	maxCardSize    = 100_000
	minZoom        = 0.01
	maxZoom        = 100
	defaultRatio   = "9:16"
	// The only link roles so far: a reference image of the target, or a character
	// image that goes into every shot.
	canvasRoleReference = "reference"
	canvasRoleCharacter = "character"
	// CanvasConflictMarker starts the text of the error SaveCanvas returns when the
	// page saved from an older revision. The text after it is in the interface
	// language; the marker never changes, so the page can recognise the error
	// (a rejected binding call carries only text) and then fetch the latest
	// document with GetCanvas.
	CanvasConflictMarker = "[canvas-conflict] "
	// CanvasMissingMarker starts the text of the error a canvas call returns when
	// the canvas no longer exists (it was deleted). The page recognises it for the
	// same reason as the conflict marker: a canvas that is gone can never be saved,
	// so its unsaved changes are given up instead of retried and asked about.
	CanvasMissingMarker = "[canvas-missing] "
)

// ErrCanvasConflict is what errors.Is finds in the error SaveCanvas returns for a
// stale revision.
var ErrCanvasConflict = errors.New("canvas revision conflict")

// ErrCanvasMissing is what errors.Is finds in the error for a canvas that does
// not exist.
var ErrCanvasMissing = errors.New("canvas missing")

type CanvasViewport struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	K float64 `json:"k"`
}

// CanvasCard is one thing on the canvas. Only image cards exist so far.
type CanvasCard struct {
	ID      string  `json:"id"`
	Kind    string  `json:"kind"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	W       float64 `json:"w"`
	H       float64 `json:"h"`
	AssetID string  `json:"assetID"`
}

// CanvasLink says that card From is used as a reference of card To; Role names
// how: canvasRoleReference or canvasRoleCharacter.
type CanvasLink struct {
	ID   string `json:"id"`
	From string `json:"from"`
	To   string `json:"to"`
	Role string `json:"role"`
}

type Canvas struct {
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	ProjectID string         `json:"projectID"`
	Ratio     string         `json:"ratio"`
	Viewport  CanvasViewport `json:"viewport"`
	Cards     []CanvasCard   `json:"cards"`
	Links     []CanvasLink   `json:"links"`
	Revision  int            `json:"revision"`
	CreatedAt string         `json:"createdAt"`
	UpdatedAt string         `json:"updatedAt"`
}

// CanvasSummary is a row of the canvas list: no cards, so the list stays light.
type CanvasSummary struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ProjectID string `json:"projectID"`
	Ratio     string `json:"ratio"`
	CardCount int    `json:"cardCount"`
	// CoverAssetID is the image of the first card, for a list thumbnail ("" when empty).
	CoverAssetID string `json:"coverAssetID"`
	Revision     int    `json:"revision"`
	CreatedAt    string `json:"createdAt"`
	UpdatedAt    string `json:"updatedAt"`
}

func cleanCanvasName(s *Service, name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", s.fail("canvas.name.empty")
	}
	if utf8.RuneCountInString(name) > maxCanvasNameRunes {
		return "", s.fail("canvas.name.long", "max", maxCanvasNameRunes)
	}
	return name, nil
}

// validCanvasID accepts the ids the page makes for cards and links.
func validCanvasID(id string) bool { return validMediaID(id) && len(id) <= maxCanvasIDLen }

func finite(v ...float64) bool {
	for _, f := range v {
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return false
		}
	}
	return true
}

func validRatio(r string) bool {
	a, b, ok := strings.Cut(r, ":")
	if !ok || len(a) == 0 || len(a) > 2 || len(b) == 0 || len(b) > 2 || a[0] == '0' || b[0] == '0' {
		return false
	}
	for _, part := range []string{a, b} {
		for _, c := range part {
			if c < '0' || c > '9' {
				return false
			}
		}
	}
	return true
}

// checkCanvas validates what a page sends: ranges, ids, counts and that every
// link joins two cards of the canvas. It also makes empty lists empty arrays.
func (s *Service) checkCanvas(c *Canvas) error {
	if !validRatio(c.Ratio) {
		return s.fail("canvas.ratio.invalid")
	}
	v := c.Viewport
	if !finite(v.X, v.Y, v.K) || math.Abs(v.X) > maxCanvasCoord*10 || math.Abs(v.Y) > maxCanvasCoord*10 || v.K < minZoom || v.K > maxZoom {
		return s.fail("canvas.viewport.range")
	}
	if len(c.Cards) > maxCanvasCards {
		return s.fail("canvas.cards.max", "max", maxCanvasCards)
	}
	if len(c.Links) > maxCanvasLinks {
		return s.fail("canvas.links.max", "max", maxCanvasLinks)
	}
	if c.Cards == nil {
		c.Cards = []CanvasCard{}
	}
	if c.Links == nil {
		c.Links = []CanvasLink{}
	}
	ids := make(map[string]bool, len(c.Cards)+len(c.Links))
	cards := make(map[string]bool, len(c.Cards))
	for _, card := range c.Cards {
		if !validCanvasID(card.ID) || ids[card.ID] {
			return s.fail("canvas.card.id")
		}
		ids[card.ID] = true
		cards[card.ID] = true
		if card.Kind != "image" {
			return s.fail("canvas.card.kind")
		}
		if !validMediaID(card.AssetID) {
			return s.fail("canvas.card.asset")
		}
		if !finite(card.X, card.Y, card.W, card.H) || math.Abs(card.X) > maxCanvasCoord || math.Abs(card.Y) > maxCanvasCoord || card.W <= 0 || card.H <= 0 || card.W > maxCardSize || card.H > maxCardSize {
			return s.fail("canvas.card.range")
		}
	}
	for _, link := range c.Links {
		if !validCanvasID(link.ID) || ids[link.ID] {
			return s.fail("canvas.link.invalid")
		}
		ids[link.ID] = true
		if !cards[link.From] || !cards[link.To] || link.From == link.To {
			return s.fail("canvas.link.invalid")
		}
		if link.Role != canvasRoleReference && link.Role != canvasRoleCharacter {
			return s.fail("canvas.link.role")
		}
	}
	return nil
}

func (s *Service) loadCanvas(id string) (Canvas, error) {
	var c Canvas
	if e := s.store.Get("canvas", id, &c); e != nil {
		if errors.Is(e, sql.ErrNoRows) {
			return c, localizedError{CanvasMissingMarker + s.msg("canvas.missing"), ErrCanvasMissing}
		}
		return c, e
	}
	return c, nil
}

// ListCanvases lists the canvases, the most recently changed first.
func (s *Service) ListCanvases() ([]CanvasSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, e := List[Canvas](s.store, "canvas")
	if e != nil {
		return nil, e
	}
	out := make([]CanvasSummary, 0, len(all))
	for _, c := range all {
		sum := CanvasSummary{ID: c.ID, Name: c.Name, ProjectID: c.ProjectID, Ratio: c.Ratio, CardCount: len(c.Cards), Revision: c.Revision, CreatedAt: c.CreatedAt, UpdatedAt: c.UpdatedAt}
		if len(c.Cards) > 0 {
			sum.CoverAssetID = c.Cards[0].AssetID
		}
		out = append(out, sum)
	}
	// Newest change first; canvases changed or made at the same moment keep a fixed
	// order (newest made first, then by id) whatever the clock resolution.
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if earlier(b.UpdatedAt, a.UpdatedAt) {
			return true
		}
		if earlier(a.UpdatedAt, b.UpdatedAt) {
			return false
		}
		if earlier(b.CreatedAt, a.CreatedAt) {
			return true
		}
		if earlier(a.CreatedAt, b.CreatedAt) {
			return false
		}
		return a.ID < b.ID
	})
	return out, nil
}

// canvasNow is the time stamped on canvas changes; tests replace the clock.
func (s *Service) canvasNow() string {
	if s.canvasClock != nil {
		return s.canvasClock()
	}
	return Now()
}

func (s *Service) GetCanvas(id string) (Canvas, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadCanvas(id)
}

// CreateCanvas makes an empty canvas and a project of the same name; images made
// on the canvas go into that project.
func (s *Service) CreateCanvas(name string) (Canvas, error) {
	name, e := cleanCanvasName(s, name)
	if e != nil {
		return Canvas{}, e
	}
	project, e := s.SaveProject(Project{Name: name})
	if e != nil {
		return Canvas{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.canvasNow()
	c := Canvas{ID: NewID(), Name: name, ProjectID: project.ID, Ratio: defaultRatio, Viewport: CanvasViewport{K: 1}, Cards: []CanvasCard{}, Links: []CanvasLink{}, Revision: 1, CreatedAt: now, UpdatedAt: now}
	if e = s.store.Put("canvas", c.ID, c); e != nil {
		// Do not leave a project behind that no canvas owns.
		s.store.Delete("project", project.ID)
		return Canvas{}, e
	}
	return c, nil
}

// RenameCanvas renames the canvas, and its project while the project still
// carries the canvas's old name (a project the customer renamed keeps its name).
// The revision stays as it is: a page with unsaved changes can still save them.
func (s *Service) RenameCanvas(id, name string) (Canvas, error) {
	name, e := cleanCanvasName(s, name)
	if e != nil {
		return Canvas{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, e := s.loadCanvas(id)
	if e != nil {
		return c, e
	}
	var p Project
	if s.store.Get("project", c.ProjectID, &p) == nil && p.Name == c.Name && p.Name != name {
		p.Name = name
		if e = s.store.Put("project", p.ID, p); e != nil {
			return Canvas{}, e
		}
	}
	c.Name, c.UpdatedAt = name, s.canvasNow()
	if e = s.store.Put("canvas", id, c); e != nil {
		return Canvas{}, e
	}
	return c, nil
}

// SaveCanvas stores the whole document. It is refused when c.Revision is not the
// stored revision (the canvas was saved from somewhere else meanwhile); the
// error then starts with CanvasConflictMarker and the page fetches the latest
// with GetCanvas. A save bumps the revision and returns the stored document.
// The name, project and creation time belong to the canvas, not to the page.
func (s *Service) SaveCanvas(c Canvas) (Canvas, error) {
	if e := s.checkCanvas(&c); e != nil {
		return Canvas{}, e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	stored, e := s.loadCanvas(c.ID)
	if e != nil {
		return Canvas{}, e
	}
	if c.Revision != stored.Revision {
		return Canvas{}, localizedError{CanvasConflictMarker + s.msg("canvas.conflict"), ErrCanvasConflict}
	}
	// Looking around (pan, zoom) is saved but is not a change of the canvas: it
	// must not move the canvas to the top of the list.
	layoutSame := stored.Ratio == c.Ratio && slices.Equal(stored.Cards, c.Cards) && slices.Equal(stored.Links, c.Links)
	stored.Ratio, stored.Viewport, stored.Cards, stored.Links = c.Ratio, c.Viewport, c.Cards, c.Links
	stored.Revision++
	if !layoutSame {
		stored.UpdatedAt = s.canvasNow()
	}
	if e = s.store.Put("canvas", stored.ID, stored); e != nil {
		return Canvas{}, e
	}
	return stored, nil
}

// DeleteCanvas removes the canvas only; its project and the images stay.
func (s *Service) DeleteCanvas(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, e := s.loadCanvas(id); e != nil {
		return e
	}
	return s.store.Delete("canvas", id)
}
