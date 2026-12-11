package archive

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// reader bundles a pinned state and the version being served, ensuring every
// call uses one consistent visibility set.
type reader struct {
	s   *Store
	st  *state
	ver uint64
}

func (s *Store) reader(version uint64) (*reader, func(), error) {
	st, release := s.acquireState()
	if st == nil || !st.hasVersions {
		release()
		return nil, nil, ErrVersionUnknown
	}
	if version == 0 {
		version = st.latest
	}
	if version > st.latest {
		release()
		return nil, nil, fmt.Errorf("%w: version %d", ErrVersionUnknown, version)
	}
	if version < st.minRetained {
		release()
		return nil, nil, fmt.Errorf("%w: version %d, retained from %d", ErrVersionExpired, version, st.minRetained)
	}
	return &reader{s: s, st: st, ver: version}, release, nil
}

func (r *reader) visibleSegments() []stateSeg {
	out := make([]stateSeg, 0, len(r.st.segs))
	for _, ss := range r.st.segs {
		if ss.meta.Version <= r.ver {
			out = append(out, ss)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].meta.MinOrder != out[j].meta.MinOrder {
			return out[i].meta.MinOrder < out[j].meta.MinOrder
		}
		return out[i].meta.SegID < out[j].meta.SegID
	})
	return out
}

func (r *reader) hidden(id int64) bool { return r.st.retracted.has(id) }

// View returns the catalog summary for this version. Total and groups come
// from the same snapshot the pages and exports use.
func (r *reader) View() VersionView {
	var vv stateVersion
	found := false
	for _, v := range r.st.versions {
		if v.Version == r.ver {
			vv, found = v, true
			break
		}
	}
	nSeg := 0
	var maxOrder int64
	for _, ss := range r.visibleSegments() {
		if ss.meta.visibleTotal() > 0 {
			nSeg++
		}
		if ss.meta.MaxOrder > maxOrder {
			maxOrder = ss.meta.MaxOrder
		}
	}
	view := VersionView{Version: r.ver, Segments: nSeg, MaxOrder: maxOrder}
	if found {
		view.Total = vv.Total
		view.CreatedUnix = vv.CreatedUnix
		// Prefer the snapshot's own group totals; they were maintained
		// cumulatively and are the canonical catalog.
		view.Groups = make([]GroupCount, 0, len(vv.Groups))
		for _, g := range vv.Groups {
			if g.Count > 0 {
				view.Groups = append(view.Groups, g)
			}
		}
		sort.Slice(view.Groups, func(i, j int) bool { return view.Groups[i].Group < view.Groups[j].Group })
	}
	return view
}

// ListVersions returns the retained version numbers, newest first.
func (s *Store) ListVersions() []VersionView {
	st, release := s.acquireState()
	if st == nil {
		return nil
	}
	defer release()
	out := make([]VersionView, 0, len(st.versions))
	for i := len(st.versions) - 1; i >= 0; i-- {
		v := st.versions[i]
		vv := VersionView{Version: v.Version, Total: v.Total, CreatedUnix: v.CreatedUnix}
		for _, ss := range st.segs {
			if ss.meta.Version > v.Version {
				continue
			}
			if ss.meta.visibleTotal() > 0 {
				vv.Segments++
			}
			if ss.meta.MaxOrder > vv.MaxOrder {
				vv.MaxOrder = ss.meta.MaxOrder
			}
		}
		for _, g := range v.Groups {
			if g.Count > 0 {
				vv.Groups = append(vv.Groups, g)
			}
		}
		sort.Slice(vv.Groups, func(a, b int) bool { return vv.Groups[a].Group < vv.Groups[b].Group })
		out = append(out, vv)
	}
	return out
}

// Get returns one excerpt by id as seen for version. Returns ErrNotFound when
// the excerpt does not exist or its interviewee has been withdrawn.
func (s *Store) Get(version uint64, id int64) (Excerpt, error) {
	rd, release, err := s.reader(version)
	if err != nil {
		return Excerpt{}, err
	}
	defer release()
	segs := rd.visibleSegments()
	for i := len(segs) - 1; i >= 0; i-- { // newest publish wins for duplicate ids
		m := segs[i].meta
		if id < m.MinID || id > m.MaxID {
			continue
		}
		seg, rel, err := s.poolFor(m)
		if err != nil {
			return Excerpt{}, err
		}
		e, err := seg.lookupByID(id)
		if err != nil {
			rel()
			return Excerpt{}, err
		}
		rel()
		if e == nil {
			continue
		}
		if rd.hidden(e.IntervieweeID) {
			return Excerpt{}, ErrNotFound
		}
		return *e, nil
	}
	return Excerpt{}, ErrNotFound
}

// Page returns up to limit visible excerpts in publish order, after the cursor.
// The cursor stores the last delivered order, so retractions between pages
// never cause an unread visible item to be skipped or a delivered one repeated:
// each page starts strictly after the last order, and filtering only removes
// hidden rows.
func (s *Store) Page(version uint64, cursor string, limit int) (Page, error) {
	if limit <= 0 {
		limit = 20
	}
	rd, release, err := s.reader(version)
	if err != nil {
		return Page{}, err
	}
	defer release()
	pg := Page{Version: rd.ver}
	for _, v := range rd.st.versions {
		if v.Version == rd.ver {
			pg.VisibleTotal = v.Total
		}
	}
	after := int64(0)
	ver := uint64(0)
	if cursor != "" {
		c, err := decodeCursor(cursor)
		if err != nil {
			return Page{}, err
		}
		if c.Version != rd.ver {
			return Page{}, fmt.Errorf("%w: cursor version %d", ErrBadCursor, c.Version)
		}
		after = c.Order
		ver = c.Version
	}
	_ = ver
	collected := 0
	var lastOrder int64
	remain := limit
	segs := rd.visibleSegments()
	for _, ss := range segs {
		if remain == 0 {
			break
		}
		if ss.meta.MaxOrder <= after {
			continue
		}
		seg, rel, err := s.poolFor(ss.meta)
		if err != nil {
			return Page{}, err
		}
		stop := false
		err = seg.scanFrom(seg.seekOffset(after), after, func(order int64, e *Excerpt, gi int, off int64) bool {
			if rd.hidden(e.IntervieweeID) {
				return true
			}
			pg.Items = append(pg.Items, *e)
			lastOrder = order
			collected++
			if collected >= limit {
				stop = true
				return false
			}
			return true
		})
		rel()
		if err != nil {
			return Page{}, err
		}
		if stop {
			break
		}
	}
	pg.HasMore = rd.hasVisibleAfter(lastOrder)
	if pg.HasMore {
		pg.NextCursor = encodeCursor(Cursor{Version: rd.ver, Order: lastOrder})
	}
	if ver == 0 && cursor != "" {
		return Page{}, ErrBadCursor
	}
	return pg, nil
}

func (rd *reader) hasVisibleAfter(order int64) bool {
	if order == 0 && len(rd.visibleSegments()) == 0 {
		return false
	}
	for _, ss := range rd.visibleSegments() {
		if ss.meta.MaxOrder <= order {
			continue
		}
		m := ss.meta
		// If every record past the cursor belongs to withdrawn interviewees,
		// the segment's live count can still show zero new visible rows.
		if m.visibleTotal() == 0 {
			continue
		}
		if m.MinOrder > order {
			if m.visibleTotal() > 0 {
				return true
			}
			continue
		}
		found := false
		seg, rel, err := rd.s.poolFor(m)
		if err != nil {
			return true
		}
		_ = seg.scanFrom(seg.seekOffset(order), order, func(o int64, e *Excerpt, gi int, off int64) bool {
			if !rd.hidden(e.IntervieweeID) {
				found = true
				return false
			}
			return true
		})
		rel()
		if found {
			return true
		}
	}
	return false
}

func encodeCursor(c Cursor) string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeCursor(s string) (Cursor, error) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return Cursor{}, fmt.Errorf("%w: malformed cursor", ErrBadCursor)
	}
	var c Cursor
	if err := json.Unmarshal(b, &c); err != nil || c.Version == 0 || c.Order < 0 {
		return Cursor{}, fmt.Errorf("%w: malformed cursor", ErrBadCursor)
	}
	return c, nil
}

// ExportAll streams every visible excerpt for version to fn, in publish order.
// It is the same visibility set as Page and View: hidden interviewees are
// filtered out; everything else keeps the version's order and grouping.
func (s *Store) ExportAll(version uint64, fn func(e *Excerpt, group string) error) (int64, error) {
	rd, release, err := s.reader(version)
	if err != nil {
		return 0, err
	}
	defer release()
	var n int64
	for _, ss := range rd.visibleSegments() {
		if ss.meta.visibleTotal() == 0 {
			continue
		}
		seg, rel, err := s.poolFor(ss.meta)
		if err != nil {
			return n, err
		}
		err = seg.scanFrom(seg.meta.DataStart, -1, func(order int64, e *Excerpt, gi int, off int64) bool {
			if rd.hidden(e.IntervieweeID) {
				return true
			}
			n++
			if err := fn(e, e.Group); err != nil {
				return false
			}
			return true
		})
		rel()
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

// VisibleTotal returns just the catalog total for a version.
func (s *Store) VisibleTotal(version uint64) (int64, error) {
	rd, release, err := s.reader(version)
	if err != nil {
		return 0, err
	}
	defer release()
	for _, v := range rd.st.versions {
		if v.Version == rd.ver {
			return v.Total, nil
		}
	}
	return 0, ErrVersionUnknown
}

var _ = strings.TrimSpace
