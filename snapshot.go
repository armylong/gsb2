package lsm

import (
	"sync/atomic"
)

// cfView is the pinned physical read state of one CF at a snapshot. The
// Version pin keeps every SST file alive (and unlinked only after release);
// memtable pointers keep immutable memtables reachable.
type cfView struct {
	cf   *CF
	mems []*memTable
	ver  *Version
}

// Snapshot is a point-in-time consistent view across ALL column families at
// one global sequence number. It pins the files and memtables it reads until
// Close.
type Snapshot struct {
	db     *DB
	seq    uint64
	views  map[string]*cfView
	closed atomic.Bool
}

// Seq returns the global sequence number this snapshot reads at.
func (s *Snapshot) Seq() uint64 { return s.seq }

// Close releases all pinned files. It is idempotent.
func (s *Snapshot) Close() error {
	if !s.closed.CompareAndSwap(false, true) {
		return nil
	}
	for _, v := range s.views {
		v.ver.unpin()
	}
	return nil
}

func (s *Snapshot) view(cfName string) (*cfView, error) {
	if s.closed.Load() {
		return nil, ErrSnapshotClosed
	}
	v := s.views[cfName]
	if v == nil {
		return nil, ErrCFNotFound
	}
	return v, nil
}

// Get returns the visible value for key in cf at the snapshot sequence. A
// missing key (including one hidden by a tombstone) returns nil,false,nil.
func (s *Snapshot) Get(cfName string, key []byte) ([]byte, bool, error) {
	it, err := s.NewIterator(cfName)
	if err != nil {
		return nil, false, err
	}
	defer it.Close()
	it.Seek(key)
	if !it.Valid() {
		return nil, false, it.Err()
	}
	if compareBytes(it.Key(), key) != 0 {
		return nil, false, nil
	}
	if it.Deleted() {
		return nil, false, nil
	}
	return append([]byte(nil), it.Value()...), true, nil
}

// IterOption configures a snapshot iterator.
type IterOption func(*iterConfig)

type iterConfig struct {
	lower []byte
	upper []byte
}

// WithLowerBound restricts iteration to user keys >= lower.
func WithLowerBound(k []byte) IterOption {
	return func(c *iterConfig) { c.lower = append([]byte(nil), k...) }
}

// WithUpperBound restricts iteration to user keys <= upper.
func WithUpperBound(k []byte) IterOption {
	return func(c *iterConfig) { c.upper = append([]byte(nil), k...) }
}

// Iterator yields the newest visible version of each user key at the
// snapshot sequence. Deleted() reports tombstones (callers usually skip
// them). Keys/values are valid until the next Next/Seek call.
type Iterator struct {
	snap     *Snapshot
	merge    *mergeIter
	cfg      iterConfig
	curKey   []byte
	curVal   []byte
	curSeq   uint64
	curKind  uint8
	ok       bool
	err      error
	lastUser string
}

// NewIterator creates a consistent iterator over one column family.
func (s *Snapshot) NewIterator(cfName string, opts ...IterOption) (*Iterator, error) {
	view, err := s.view(cfName)
	if err != nil {
		return nil, err
	}
	cfg := iterConfig{}
	for _, o := range opts {
		o(&cfg)
	}
	var srcs []rawSource
	for _, m := range view.mems {
		srcs = append(srcs, m.newIter())
	}
	for _, lvl := range view.ver.levels {
		for _, f := range lvl {
			srcs = append(srcs, newSSTIter(f.r))
		}
	}
	it := &Iterator{snap: s, merge: newMergeIter(srcs), cfg: cfg}
	if it.merge.err() != nil {
		it.err = it.merge.err()
		it.ok = false
		return it, it.err
	}
	it.advanceVisible()
	return it, nil
}

// Close is a no-op: lifetime is bound to the parent Snapshot.
func (it *Iterator) Close() error { return nil }

func (it *Iterator) advanceVisible() {
	it.ok = false
	for it.merge.valid() {
		ik := it.merge.key()
		seq := seqOf(ik)
		if seq > it.snap.seq {
			it.merge.next()
			continue
		}
		uk := userKeyOf(ik)
		ukStr := string(uk)
		if ukStr == it.lastUser {
			it.merge.next()
			continue
		}
		if it.cfg.upper != nil && compareBytes(uk, it.cfg.upper) > 0 {
			return
		}
		if it.cfg.lower != nil && compareBytes(uk, it.cfg.lower) < 0 {
			it.merge.next()
			continue
		}
		it.lastUser = ukStr
		it.curKey = uk
		it.curVal = it.merge.value()
		it.curSeq = seq
		it.curKind = kindOf(ik)
		it.ok = true
		it.merge.next()
		return
	}
	if it.merge.err() != nil {
		it.err = it.merge.err()
	}
}

// Seek positions at the first visible user key >= key.
func (it *Iterator) Seek(key []byte) {
	it.lastUser = ""
	it.merge.seekIK(seekUserKey(key))
	if it.merge.err() != nil {
		it.err = it.merge.err()
		it.ok = false
		return
	}
	it.advanceVisible()
}

// SeekFirst positions at the first visible key.
func (it *Iterator) SeekFirst() {
	it.lastUser = ""
	it.merge.seekFirst()
	if it.merge.err() != nil {
		it.err = it.merge.err()
		it.ok = false
		return
	}
	it.advanceVisible()
}

// Next advances to the next visible user key.
func (it *Iterator) Next() { it.advanceVisible() }

// Valid reports whether the current entry is usable.
func (it *Iterator) Valid() bool { return it.ok && it.err == nil }

// Key returns the current user key.
func (it *Iterator) Key() []byte { return it.curKey }

// Value returns the current value (nil for tombstones).
func (it *Iterator) Value() []byte { return it.curVal }

// Seq returns the global sequence of the current visible version.
func (it *Iterator) Seq() uint64 { return it.curSeq }

// Deleted reports whether the current entry is a deletion tombstone.
func (it *Iterator) Deleted() bool { return it.curKind == kindDelete }

// Err returns any iteration error.
func (it *Iterator) Err() error { return it.err }
