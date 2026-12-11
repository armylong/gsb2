package filterreg

import (
	"bytes"
	"container/heap"
	"encoding/binary"
	"fmt"
	"sync/atomic"
	"time"

	"filterreg/internal/sst"
)

// scanItem is one iterator positioned in the merge heap.
type scanItem struct {
	key []byte
	val []byte
	seq uint64
	it  *sst.Iterator
}

type scanHeap []*scanItem

func (h scanHeap) Len() int           { return len(h) }
func (h scanHeap) Less(i, j int) bool { return bytes.Compare(h[i].key, h[j].key) < 0 }
func (h scanHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *scanHeap) Push(x any)        { *h = append(*h, x.(*scanItem)) }
func (h *scanHeap) Pop() any {
	old := *h
	n := len(old)
	it := old[n-1]
	old[n-1] = nil
	*h = old[:n-1]
	return it
}

// scanner merges all segment iterators over one key range and yields entries
// whose commit sequence is visible at asOf. Entries are emitted in global key
// order; callers stop at their prefix boundary.
type scanner struct {
	h        scanHeap
	asOf     uint64
	prefix   []byte
	curKey   []byte
	curVal   []byte
	curSeq   uint64
	err      error
	finished bool
}

func newScanner(db *DB, prefix, seek []byte, asOf uint64) *scanner {
	s := &scanner{asOf: asOf, prefix: prefix}
	if seek == nil {
		seek = prefix
	}
	// Only tables whose key range overlaps [seek, prefixUpper(prefix)) can
	// contribute; this avoids eager block loads from unrelated families.
	upper := prefixUpper(prefix)
	for _, t := range db.sources() {
		m := t.Meta()
		if bytes.Compare(m.MaxKey, seek) < 0 || bytes.Compare(m.MinKey, upper) >= 0 {
			continue
		}
		it, err := t.SeekGE(seek)
		if err != nil {
			s.err = err
			return s
		}
		if it.Valid() {
			heap.Push(&s.h, &scanItem{key: it.Key(), val: it.Value(), seq: it.Seq(), it: it})
		}
	}
	return s
}

// prefixUpper returns the smallest byte string strictly greater than every
// key having prefix p (the standard prefix range bound).
func prefixUpper(p []byte) []byte {
	u := append([]byte(nil), p...)
	for i := len(u) - 1; i >= 0; i-- {
		if u[i] < 0xff {
			u[i]++
			return u[:i+1]
		}
	}
	return append(u, 0) // p is all 0xff; no finite upper within byte space
}

// Next advances to the next visible entry. It returns false at end or error.
func (s *scanner) Next() bool {
	for s.h.Len() > 0 {
		top := heap.Pop(&s.h).(*scanItem)
		// Advance this source and re-insert.
		if top.it.Next() {
			heap.Push(&s.h, &scanItem{key: top.it.Key(), val: top.it.Value(), seq: top.it.Seq(), it: top.it})
		} else if err := top.it.Err(); err != nil {
			s.err = err
			return false
		}
		if !bytes.HasPrefix(top.key, s.prefix) {
			s.finished = true
			return false
		}
		if top.seq > s.asOf {
			continue // not visible in this read version
		}
		s.curKey = top.key
		s.curVal = top.val
		s.curSeq = top.seq
		return true
	}
	s.finished = true
	return false
}

func (s *scanner) Entry() (key, value []byte, seq uint64) {
	return s.curKey, s.curVal, s.curSeq
}

func (s *scanner) Err() error { return s.err }

// lookupExact returns the newest segment's entry for key. Tables are ordered
// oldest-first, so search in reverse.
func (db *DB) lookupExact(key []byte) (sst.Entry, bool, error) {
	tables := db.sources()
	for i := len(tables) - 1; i >= 0; i-- {
		e, ok, err := tables[i].Get(key)
		if err != nil {
			return sst.Entry{}, false, err
		}
		if ok {
			return e, true, nil
		}
	}
	return sst.Entry{}, false, nil
}

// latestCalForFrame resolves the calibration binding visible at asOfSeq for
// one frame by taking the greatest association key <= assocBound(frame, asOf).
func (db *DB) latestCalForFrame(fid FrameID, asOf uint64) (uint64, bool, error) {
	pfx := assocPrefix(fid)
	bound := assocBound(fid, asOf)
	var bestSeq uint64
	var bestCal uint64
	found := false
	for _, t := range db.sources() {
		// Skip tables whose key range cannot contain any key in [pfx, bound].
		m := t.Meta()
		if bytes.Compare(m.MaxKey, pfx) < 0 || bytes.Compare(m.MinKey, bound) > 0 {
			continue
		}
		it, err := t.SeekForPrev(bound)
		if err != nil {
			return 0, false, err
		}
		if !it.Valid() {
			continue
		}
		k := it.Key()
		if !bytes.HasPrefix(k, pfx) || len(k) < len(pfx)+8 {
			continue
		}
		seq := binary.BigEndian.Uint64(k[len(pfx) : len(pfx)+8])
		if seq > asOf {
			continue
		}
		if len(it.Value()) < 8 {
			continue
		}
		cal := readU64(it.Value())
		if !found || seq > bestSeq {
			found = true
			bestSeq = seq
			bestCal = cal
		}
	}
	return bestCal, found, nil
}

func (db *DB) getCalibrationRecord(id uint64) (Calibration, bool) {
	db.metaMu.RLock()
	defer db.metaMu.RUnlock()
	c, ok := db.cals[id]
	return c, ok
}

// View is a read handle pinned to one signed ReadVersion (or a head snapshot).
// A View keeps its read version's calibration set alive in GC even if the
// version is released while the view is open.
type View struct {
	db     *DB
	rv     ReadVersion
	closed atomic.Bool
}

// RV returns the pinned read version.
func (v *View) RV() ReadVersion { return v.rv }

// Close releases the view's pin.
func (v *View) Close() error {
	if v == nil {
		return nil
	}
	if v.closed.Swap(true) {
		return nil
	}
	if v.rv.ID != 0 {
		v.db.removeView(v.rv.ID)
	}
	return nil
}

func (db *DB) addView(rv ReadVersion) {
	db.viewMu.Lock()
	defer db.viewMu.Unlock()
	db.activeViews[rv.ID]++
	if db.activeViews[rv.ID] == 1 {
		db.activeRV[rv.ID] = rv
	}
}

func (db *DB) removeView(rvID uint64) {
	db.viewMu.Lock()
	defer db.viewMu.Unlock()
	n := db.activeViews[rvID] - 1
	if n <= 0 {
		delete(db.activeViews, rvID)
		delete(db.activeRV, rvID)
	} else {
		db.activeViews[rvID] = n
	}
}

// OpenView opens a read view pinned to a signed, retained read version.
func (db *DB) OpenView(rvID uint64) (*View, error) {
	if err := db.checkOpen(); err != nil {
		return nil, err
	}
	db.metaMu.RLock()
	rv, ok := db.rvs[rvID]
	_, released := db.rvReleased[rvID]
	db.metaMu.RUnlock()
	if !ok {
		if released {
			return nil, fmt.Errorf("%w: read version %d", ErrReadVersionReleased, rvID)
		}
		return nil, fmt.Errorf("%w: read version %d", ErrNotFound, rvID)
	}
	db.addView(rv)
	return &View{db: db, rv: rv}, nil
}

// OpenHeadView opens a snapshot at the current head sequence. It is not a
// durable signed version and is not counted as a GC root beyond current bindings.
func (db *DB) OpenHeadView() *View {
	rv := ReadVersion{ID: 0, Name: "head", AsOfSeq: db.lastSeq.Load(), CreatedAt: time.Now().UTC()}
	return &View{db: db, rv: rv}
}

// Frame fetches one frame and its calibration binding as visible in the view.
func (v *View) Frame(id FrameID) (*FrameResult, error) {
	if v.closed.Load() {
		return nil, ErrClosed
	}
	e, ok, err := v.db.lookupExact(keyFrameByID(id))
	if err != nil {
		return nil, err
	}
	if !ok || e.Seq > v.rv.AsOfSeq {
		return nil, fmt.Errorf("%w: frame %s at read version %d", ErrNotFound, id, v.rv.ID)
	}
	f, err := decodeFrame(e.Value)
	if err != nil {
		return nil, err
	}
	calID, _, _ := v.db.latestCalForFrame(id, v.rv.AsOfSeq)
	res := &FrameResult{Frame: f, CalID: calID}
	if c, ok := v.db.getCalibrationRecord(calID); ok {
		cp := c
		res.Cal = &cp
	}
	return res, nil
}

// Query returns one page of frames for a camera and capture-time interval,
// ordered by (capture time, frame id) ascending. The opaque cursor encodes the
// pinned read version and the last key; it survives process restart as long as
// the same signed read version is still retained.
func (v *View) Query(q Query) (*Page, error) {
	if v.closed.Load() {
		return nil, ErrClosed
	}
	if q.Camera == "" {
		return nil, fmt.Errorf("%w: camera is required", ErrValidation)
	}
	pageSize := q.PageSize
	if pageSize <= 0 {
		pageSize = 100
	}
	if pageSize > 1000 {
		pageSize = 1000
	}

	var afterKey []byte
	if q.Cursor != "" {
		crv, key, err := decodeCursor(q.Cursor)
		if err != nil {
			return nil, err
		}
		if crv != v.rv.ID {
			return nil, fmt.Errorf("%w: cursor belongs to read version %d, view is %d", ErrValidation, crv, v.rv.ID)
		}
		afterKey = key
	}

	pfx := camTimePrefix(q.Camera)
	seek := pfx
	if afterKey != nil {
		seek = afterKey
	}
	sc := newScanner(v.db, pfx, seek, v.rv.AsOfSeq)

	page := &Page{RV: v.rv, Items: []FrameResult{}}
	var keys [][]byte
	skippedCursor := afterKey == nil
	for sc.Next() {
		k, val, _ := sc.Entry()
		if !skippedCursor && bytes.Equal(k, afterKey) {
			skippedCursor = true
			continue
		}
		skippedCursor = true
		f, err := decodeFrame(val)
		if err != nil {
			return nil, err
		}
		if q.Kind != 0 && f.Kind != q.Kind {
			continue
		}
		if q.StartMS != 0 && f.Time < q.StartMS {
			continue
		}
		if q.EndMS != 0 && f.Time > q.EndMS {
			continue
		}
		calID, _, _ := v.db.latestCalForFrame(f.ID, v.rv.AsOfSeq)
		var cal *Calibration
		if c, ok := v.db.getCalibrationRecord(calID); ok {
			cp := c
			cal = &cp
		}
		page.Items = append(page.Items, FrameResult{Frame: f, CalID: calID, Cal: cal})
		keys = append(keys, append([]byte(nil), k...))
		if len(page.Items) == pageSize+1 {
			break
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}

	if len(page.Items) > pageSize {
		extra := page.Items[pageSize]
		_ = extra
		page.Items = page.Items[:pageSize]
		// Cursor is the last returned key (keys[pageSize-1]).
		page.NextCursor = encodeCursor(v.rv.ID, keys[pageSize-1])
	}
	return page, nil
}

// AllFrames is a convenience full scan for tests/review tooling; it pages with
// a large internal size.
func (v *View) AllFrames(q Query) ([]FrameResult, error) {
	q.PageSize = 1000
	var out []FrameResult
	cursor := ""
	for {
		q.Cursor = cursor
		page, err := v.Query(q)
		if err != nil {
			return nil, err
		}
		out = append(out, page.Items...)
		if page.NextCursor == "" {
			return out, nil
		}
		cursor = page.NextCursor
	}
}
