package batchdb

import (
	"bytes"
	"encoding/binary"
	"math/rand/v2"
	"sync/atomic"
)

const (
	maxHeight = 20
	// branch is 1/4: the classic LevelDB skip-list probability.
	branch = 4
)

// internalKey builds [user key][8-byte ^seq]. Sorting these byte strings
// ascending yields user keys ascending and, within one user key, sequence
// numbers descending (newest first).
func internalKey(userKey []byte, seq uint64) []byte {
	k := make([]byte, len(userKey)+8)
	copy(k, userKey)
	binary.BigEndian.PutUint64(k[len(userKey):], ^seq)
	return k
}

func splitInternalKey(k []byte) ([]byte, uint64) {
	n := len(k) - 8
	return k[:n], ^binary.BigEndian.Uint64(k[n:])
}

// skipNode owns one internal key/value pair in a single allocation, keeping
// per-entry overhead small.
type skipNode struct {
	data []byte // [user key][8-byte ^seq][value]
	next []atomic.Pointer[skipNode]
}

func (n *skipNode) key() []byte   { return n.data[:len(n.data)-valueLen] }
func (n *skipNode) value() []byte { return n.data[len(n.data)-valueLen:] }

// skiplist is single-writer, many-reader. Readers only follow forward
// pointers published with atomic stores, so they never observe a partially
// linked node and never block the writer.
type skiplist struct {
	head   *skipNode
	height atomic.Int32
	rng    *rand.Rand
	bytes  atomic.Int64
	count  atomic.Int64
}

func newSkiplist() *skiplist {
	return &skiplist{
		head: &skipNode{next: make([]atomic.Pointer[skipNode], maxHeight)},
		rng:  rand.New(rand.NewPCG(0x9e3779b97f4a7c15, 0x2545f4914f6cdd1d)),
	}
}

func (s *skiplist) randomHeight() int {
	h := 1
	for h < maxHeight && s.rng.IntN(branch) == 0 {
		h++
	}
	return h
}

// insert must only be called by the single writer.
func (s *skiplist) insert(userKey []byte, seq uint64, value []byte) {
	data := make([]byte, len(userKey)+8+len(value))
	copy(data, userKey)
	binary.BigEndian.PutUint64(data[len(userKey):], ^seq)
	copy(data[len(userKey)+8:], value)

	h := s.randomHeight()
	n := &skipNode{data: data, next: make([]atomic.Pointer[skipNode], h)}

	var prev [maxHeight]*skipNode
	cur := s.height.Load()
	x := s.head
	for i := cur - 1; i >= 0; i-- {
		for {
			next := x.next[i].Load()
			if next == nil || bytes.Compare(next.key(), n.key()) >= 0 {
				break
			}
			x = next
		}
		prev[i] = x
	}
	for i := cur; i < int32(h); i++ {
		prev[i] = s.head
	}
	// Link from the bottom up so a reader that reaches the node through any
	// level finds all of its forward pointers already published.
	for i := 0; i < h; i++ {
		n.next[i].Store(prev[i].next[i].Load())
	}
	for i := 0; i < h; i++ {
		prev[i].next[i].Store(n)
	}
	if int32(h) > cur {
		s.height.Store(int32(h))
	}
	s.bytes.Add(int64(len(data) + 24 + 8*h))
	s.count.Add(1)
}

// seekGE returns the first node whose internal key is >= target.
func (s *skiplist) seekGE(target []byte) *skipNode {
	x := s.head
	for i := s.height.Load() - 1; i >= 0; i-- {
		for {
			next := x.next[i].Load()
			if next == nil || bytes.Compare(next.key(), target) >= 0 {
				break
			}
			x = next
		}
	}
	return x.next[0].Load()
}

func (s *skiplist) first() *skipNode { return s.head.next[0].Load() }

func (s *skiplist) approxBytes() int64 { return s.bytes.Load() }

// memTable is an append-only in-memory sorted run.
type memTable struct {
	list *skiplist
	ops  int64
	// walNames are the WAL segments backing this memtable. They are removed
	// after the memtable is durably stored in a table.
	walNames []string
}

func newMemTable() *memTable { return &memTable{list: newSkiplist()} }

func (m *memTable) insert(key []byte, seq uint64, value []byte) {
	m.list.insert(key, seq, value)
	m.ops++
}

func (m *memTable) approxBytes() int64 { return m.list.approxBytes() }

// iter returns a fresh, unpositioned iterator over the memtable.
func (m *memTable) iter() *memTableIter {
	return &memTableIter{list: m.list}
}

type memTableIter struct {
	list *skiplist
	node *skipNode
}

func (it *memTableIter) First() { it.node = it.list.first() }
func (it *memTableIter) SeekGE(key []byte) {
	it.node = it.list.seekGE(key)
}
func (it *memTableIter) Valid() bool { return it.node != nil }
func (it *memTableIter) Next() {
	if it.node != nil {
		it.node = it.node.next[0].Load()
	}
}
func (it *memTableIter) Key() []byte   { return it.node.key() }
func (it *memTableIter) Value() []byte { return it.node.value() }
