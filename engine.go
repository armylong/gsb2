package relib

import (
	"bytes"
	"container/heap"
	"errors"

	"relib/internal/codes"
	"relib/internal/memtable"
	"relib/internal/sstable"
)

// latestSeqLocked returns the newest committed sequence for a key, regardless
// of view, for conflict detection.
func (s *Store) latestSeqLocked(uk codes.UserKey) (seq uint64, val []byte, found bool, err error) {
	userPrefix := codes.EncodeUserKey(uk, nil)
	if v, sq, ok := s.mem.Get(userPrefix, codes.MaxSeq); ok {
		return sq, v, true, nil
	}
	for _, t := range s.tables {
		if v, sq, ok, gerr := t.Get(uk, codes.MaxSeq); gerr != nil {
			return 0, nil, false, gerr
		} else if ok {
			return sq, v, true, nil
		}
	}
	return 0, nil, false, nil
}

// CurrentSeq returns the newest committed sequence visible to new readers.
func (s *Store) CurrentSeq() uint64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.man.NextSeq - 1
}

// Get reads one location at the current committed view. Pending (uncommitted)
// revisions are never visible.
func (s *Store) Get(loc Location) (Entry, error) {
	return s.GetAt(s.CurrentSeq(), loc)
}

// GetAt reads one location as visible at the given snapshot sequence.
func (s *Store) GetAt(seq uint64, loc Location) (Entry, error) {
	uk, err := locToKey(loc)
	if err != nil {
		return Entry{}, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	userPrefix := codes.EncodeUserKey(uk, nil)

	if raw, sq, ok := s.mem.Get(userPrefix, seq); ok {
		return decodeEntry(loc, sq, raw)
	}
	for _, t := range s.tables {
		raw, sq, ok, gerr := t.Get(uk, seq)
		if gerr != nil {
			return Entry{}, gerr
		}
		if ok {
			return decodeEntry(loc, sq, raw)
		}
	}
	return Entry{}, ErrNoSuchEntry
}

// IsLive reports whether an entry exists and has not been revoked at the view
// where it was read.
func (e Entry) IsLive() bool { return !e.Deleted }

func decodeEntry(loc Location, seq uint64, raw []byte) (Entry, error) {
	v, err := codes.DecodeValue(raw)
	if err != nil {
		return Entry{}, err
	}
	return Entry{
		Loc:       loc,
		AuthorID:  v.AuthorID,
		Seq:       seq,
		Revision:  v.Revision,
		Text:      v.Text,
		Note:      v.Note,
		Deleted:   v.Flags&codes.FlagTombstone != 0,
		CreatedAt: v.CreatedAt,
	}, nil
}

// Range reads all live (non-deleted) entries within [start, end] at the
// current committed view.
func (s *Store) Range(start, end Location) ([]Entry, error) {
	return s.RangeAt(s.CurrentSeq(), start, end)
}

// RangeAt is the snapshot-scoped variant of Range.
func (s *Store) RangeAt(seq uint64, start, end Location) ([]Entry, error) {
	ukStart, err := locToKey(start)
	if err != nil {
		return nil, err
	}
	ukEnd, err := locToKey(end)
	if err != nil {
		return nil, err
	}
	lo, hi := codes.EncodeRangeBounds(ukStart, ukEnd)

	s.mu.RLock()
	iters, err := s.buildIterators(lo, hi)
	tables := s.tables
	mem := s.mem
	s.mu.RUnlock()
	if err != nil {
		return nil, err
	}
	defer closeIterators(iters)
	_ = tables
	_ = mem

	mi := newMergeIter(iters)
	out := make([]Entry, 0)
	var lastUser []byte
	for mi.next() {
		ik, val := mi.key, mi.value
		_, vseq, derr := codes.DecodeInternalKey(ik)
		if derr != nil || vseq > seq {
			continue
		}
		up := codes.UserPrefix(ik)
		if bytes.Equal(up, lastUser) {
			continue // older version of an entry already emitted
		}
		lastUser = append(lastUser[:0], up...)
		v, verr := codes.DecodeValue(val)
		if verr != nil {
			return nil, verr
		}
		if v.Flags&codes.FlagTombstone != 0 {
			continue // revoked at or before this view
		}
		uk, _ := codes.DecodeUserKey(ik)
		out = append(out, Entry{
			Loc:       keyToLoc(uk),
			AuthorID:  v.AuthorID,
			Seq:       vseq,
			Revision:  v.Revision,
			Text:      v.Text,
			Note:      v.Note,
			CreatedAt: v.CreatedAt,
		})
	}
	return out, mi.err
}

// ---------- merged iterator ----------

type sourceIter interface {
	next() (internalKey, value []byte, ok bool, err error)
	close()
}

type memSource struct{ it *memtable.Iterator }

func (m *memSource) next() ([]byte, []byte, bool, error) {
	k, v, ok := m.it.Next()
	return k, v, ok, nil
}
func (m *memSource) close() {}

type tableSource struct {
	it *sstable.TableIterator
}

func (t *tableSource) next() ([]byte, []byte, bool, error) { return t.it.Next() }
func (t *tableSource) close()                              {}

type mergeItem struct {
	key, val []byte
	src      int
}

type mergeHeap struct {
	items []mergeItem
}

func (h mergeHeap) Len() int { return len(h.items) }
func (h mergeHeap) Less(i, j int) bool {
	c := bytes.Compare(h.items[i].key, h.items[j].key)
	if c != 0 {
		return c < 0
	}
	return h.items[i].src < h.items[j].src
}
func (h mergeHeap) Swap(i, j int) { h.items[i], h.items[j] = h.items[j], h.items[i] }
func (h *mergeHeap) Push(x any)   { h.items = append(h.items, x.(mergeItem)) }
func (h *mergeHeap) Pop() any {
	old := h.items
	n := len(old)
	it := old[n-1]
	h.items = old[:n-1]
	return it
}

type mergeIter struct {
	sources []sourceIter
	h       mergeHeap
	key     []byte
	value   []byte
	err     error
}

func newMergeIter(sources []sourceIter) *mergeIter {
	mi := &mergeIter{sources: sources}
	heap.Init(&mi.h)
	for i, src := range sources {
		if k, v, ok, err := src.next(); err != nil {
			mi.err = err
			return mi
		} else if ok {
			heap.Push(&mi.h, mergeItem{key: k, val: v, src: i})
		}
	}
	return mi
}

func (mi *mergeIter) next() bool {
	if mi.err != nil || mi.h.Len() == 0 {
		return false
	}
	top := heap.Pop(&mi.h).(mergeItem)
	mi.key, mi.value = top.key, top.val
	// Drain every other version with the same internal key and advance the
	// source that produced this item.
	if k, v, ok, err := mi.sources[top.src].next(); err != nil {
		mi.err = err
	} else if ok {
		heap.Push(&mi.h, mergeItem{key: k, val: v, src: top.src})
	}
	// Internal keys are unique per source but equal user keys produce adjacent
	// heap entries; skip older internal duplicates of the exact same key.
	for mi.h.Len() > 0 && bytes.Equal(mi.h.items[0].key, mi.key) {
		dup := heap.Pop(&mi.h).(mergeItem)
		if k, v, ok, err := mi.sources[dup.src].next(); err != nil {
			mi.err = err
		} else if ok {
			heap.Push(&mi.h, mergeItem{key: k, val: v, src: dup.src})
		}
	}
	return true
}

func (s *Store) buildIterators(lo, hi []byte) ([]sourceIter, error) {
	var out []sourceIter
	out = append(out, &memSource{it: s.mem.NewIteratorAt(lo)})
	for _, t := range s.tables {
		it, err := t.RangeIterator(lo, hi)
		if err != nil {
			closeIterators(out)
			return nil, err
		}
		out = append(out, &tableSource{it: it})
	}
	return out, nil
}

func closeIterators(iters []sourceIter) {
	for _, it := range iters {
		it.close()
	}
}

var _ = errors.New
