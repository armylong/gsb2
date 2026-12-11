// Package memtable is an in-memory sorted map of internal keys, backed by a
// mutex-protected skip list. Newest versions sort first because the key
// encoding inverts the commit sequence.
package memtable

import (
	"bytes"
	"math/rand"
	"sync"

	"relib/internal/codes"
)

const (
	maxHeight = 20
	branchP   = 0.25
)

type node struct {
	key     []byte
	value   []byte
	forward []*node
}

func (n *node) height() int { return len(n.forward) }

// Memtable is a sorted, thread-safe set of internal key/value pairs.
type Memtable struct {
	mu     sync.RWMutex
	head   *node
	height int
	bytes  int64
	count  int64
	rng    *rand.Rand
	seqs   map[uint64]struct{} // sequences currently held in this table
}

// New returns an empty memtable.
func New() *Memtable {
	return &Memtable{
		head:   &node{forward: make([]*node, maxHeight)},
		height: 1,
		rng:    rand.New(rand.NewSource(0x5eed)),
		seqs:   make(map[uint64]struct{}),
	}
}

// Put inserts or replaces an internal key.
func (m *Memtable) Put(internalKey, value []byte, seq uint64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.putLocked(internalKey, value, seq)
}

func (m *Memtable) putLocked(k, v []byte, seq uint64) {
	update := make([]*node, maxHeight)
	x := m.head
	for lvl := m.height - 1; lvl >= 0; lvl-- {
		for y := x.forward[lvl]; y != nil && bytes.Compare(y.key, k) < 0; y = x.forward[lvl] {
			x = y
		}
		update[lvl] = x
	}
	x = x.forward[0]
	if x != nil && bytes.Equal(x.key, k) {
		m.bytes += int64(len(v)) - int64(len(x.value))
		x.value = v
		m.seqs[seq] = struct{}{}
		return
	}
	h := m.randomHeight()
	if h > m.height {
		for lvl := m.height; lvl < h; lvl++ {
			update[lvl] = m.head
		}
		m.height = h
	}
	nn := &node{key: append([]byte(nil), k...), value: append([]byte(nil), v...), forward: make([]*node, h)}
	for lvl := 0; lvl < h; lvl++ {
		nn.forward[lvl] = update[lvl].forward[lvl]
		update[lvl].forward[lvl] = nn
	}
	m.bytes += int64(len(k) + len(v))
	m.count++
	m.seqs[seq] = struct{}{}
}

// Get returns the value of the first internal key matching the user prefix
// whose sequence is <= maxSeq. ok is false when no visible version exists.
func (m *Memtable) Get(userKey []byte, maxSeq uint64) (val []byte, seq uint64, ok bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	// The smallest internal key for this user key carries an all-zero inverted
	// sequence suffix, so lowerBound lands on its newest stored version.
	probe := make([]byte, len(userKey)+codes.SeqLen)
	copy(probe, userKey)
	x := m.lowerBoundLocked(probe)
	for x != nil && bytes.HasPrefix(x.key, userKey) {
		_, s, err := codes.DecodeInternalKey(x.key)
		if err == nil && s <= maxSeq {
			return x.value, s, true
		}
		x = x.forward[0]
	}
	return nil, 0, false
}

// Range calls fn for every entry in [lo, hi] visible at maxSeq, in key order,
// stopping if fn returns an error.
func (m *Memtable) Range(lo, hi []byte, maxSeq uint64, fn func(internalKey, value []byte) error) error {
	m.mu.RLock()
	defer m.mu.RUnlock()
	x := m.lowerBoundLocked(lo)
	for x != nil && bytes.Compare(x.key, hi) <= 0 {
		_, s, err := codes.DecodeInternalKey(x.key)
		if err == nil && s <= maxSeq {
			if err := fn(x.key, x.value); err != nil {
				return err
			}
		}
		x = x.forward[0]
	}
	return nil
}

func (m *Memtable) lowerBoundLocked(prefix []byte) *node {
	x := m.head
	for lvl := m.height - 1; lvl >= 0; lvl-- {
		for y := x.forward[lvl]; y != nil && bytes.Compare(y.key, prefix) < 0; y = x.forward[lvl] {
			x = y
		}
	}
	return x.forward[0]
}

// Iterator returns a snapshot-style ordered iterator over the whole table.
// Callers must hold no assumptions about mutation; each Next re-checks under
// the read lock.
type Iterator struct {
	m *Memtable
	x *node
}

// NewIterator starts at the smallest key.
func (m *Memtable) NewIterator() *Iterator {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return &Iterator{m: m, x: m.head.forward[0]}
}

// NewIteratorAt starts at the first key >= lowerBound.
func (m *Memtable) NewIteratorAt(lowerBound []byte) *Iterator {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return &Iterator{m: m, x: m.lowerBoundLocked(lowerBound)}
}

// Next advances and returns the current entry, or false at the end.
func (it *Iterator) Next() (key, value []byte, ok bool) {
	it.m.mu.RLock()
	defer it.m.mu.RUnlock()
	if it.x == nil {
		return nil, nil, false
	}
	key, value = it.x.key, it.x.value
	it.x = it.x.forward[0]
	return key, value, true
}

// Bytes estimates the live payload size for flush thresholds.
func (m *Memtable) Bytes() int64 {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.bytes
}

// Count returns the number of stored internal keys.
func (m *Memtable) Count() int64 {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.count
}

// Sequences returns the set of commit sequences present in this table.
func (m *Memtable) Sequences() []uint64 {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]uint64, 0, len(m.seqs))
	for s := range m.seqs {
		out = append(out, s)
	}
	return out
}

func (m *Memtable) randomHeight() int {
	h := 1
	for h < maxHeight && m.rng.Float64() < branchP {
		h++
	}
	return h
}
