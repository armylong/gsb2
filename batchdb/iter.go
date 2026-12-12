package batchdb

import (
	"bytes"
	"container/heap"
)

// iterator is the ordered internal-key iterator shared by memtables, tables
// and merges.
type iterator interface {
	First()
	SeekGE(key []byte)
	Valid() bool
	Next()
	Key() []byte
	Value() []byte
}

type heapItem struct {
	it  iterator
	key []byte
}

type iterHeap []heapItem

func (h iterHeap) Len() int           { return len(h) }
func (h iterHeap) Less(i, j int) bool { return bytes.Compare(h[i].key, h[j].key) < 0 }
func (h iterHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *iterHeap) Push(x any)        { *h = append(*h, x.(heapItem)) }
func (h *iterHeap) Pop() any {
	old := *h
	n := len(old)
	it := old[n-1]
	*h = old[:n-1]
	return it
}

// mergeIter merges several internal-key iterators in global key order.
type mergeIter struct {
	iters []iterator
	h     iterHeap
}

func newMergeIter(iters []iterator) *mergeIter {
	m := &mergeIter{iters: iters}
	for _, it := range iters {
		if it.Valid() {
			m.h = append(m.h, heapItem{it: it, key: it.Key()})
		}
	}
	heap.Init(&m.h)
	return m
}

func (m *mergeIter) First() {
	m.h = m.h[:0]
	for _, it := range m.iters {
		it.First()
		if it.Valid() {
			m.h = append(m.h, heapItem{it: it, key: it.Key()})
		}
	}
	heap.Init(&m.h)
}

func (m *mergeIter) SeekGE(key []byte) {
	m.h = m.h[:0]
	for _, it := range m.iters {
		it.SeekGE(key)
		if it.Valid() {
			m.h = append(m.h, heapItem{it: it, key: it.Key()})
		}
	}
	heap.Init(&m.h)
}

func (m *mergeIter) Valid() bool   { return len(m.h) > 0 }
func (m *mergeIter) Key() []byte   { return m.h[0].key }
func (m *mergeIter) Value() []byte { return m.h[0].it.Value() }

func (m *mergeIter) Next() {
	if len(m.h) == 0 {
		return
	}
	top := m.h[0]
	top.it.Next()
	if top.it.Valid() {
		m.h[0] = heapItem{it: top.it, key: top.it.Key()}
		heap.Fix(&m.h, 0)
	} else {
		heap.Pop(&m.h)
	}
}

// seqOf decodes the sequence number from an internal key ([user key][^seq]).
func seqOf(k []byte) uint64 { return ^uint64FromBytes(k[len(k)-8:]) }

func uint64FromBytes(b []byte) uint64 {
	var v uint64
	for _, c := range b {
		v = v<<8 | uint64(c)
	}
	return v
}

// visibleIter yields at most one version per user key: the newest one whose
// sequence is <= snap. Sources are merged in internal-key order, so all
// versions of a user key arrive newest first.
type visibleIter struct {
	src  iterator
	snap uint64
	key  []byte
	val  []byte
	seq  uint64
	ok   bool
}

func newVisibleIter(src iterator, snap uint64) *visibleIter {
	return &visibleIter{src: src, snap: snap}
}

func (v *visibleIter) First() {
	v.src.First()
	v.advance()
}

func (v *visibleIter) SeekGE(userKey []byte) {
	v.src.SeekGE(internalKey(userKey, v.snap))
	v.advance()
}

// SeekPrefix positions the iterator at the first entry whose user key starts
// with prefix. A prefix is shorter than a full user key, so it must be sought
// raw: padding it with a sequence would sort after keys that share the prefix.
func (v *visibleIter) SeekPrefix(prefix []byte) {
	v.src.SeekGE(prefix)
	v.advance()
}

func (v *visibleIter) advance() {
	v.ok = false
	for v.src.Valid() {
		uk, seq := splitInternalKey(v.src.Key())
		if seq > v.snap {
			v.src.Next()
			continue
		}
		v.key = uk
		v.val = v.src.Value()
		v.seq = seq
		v.ok = true
		return
	}
}

func (v *visibleIter) Valid() bool { return v.ok }

func (v *visibleIter) Next() {
	if !v.ok {
		return
	}
	cur := v.key
	v.src.Next()
	for v.src.Valid() {
		uk, seq := splitInternalKey(v.src.Key())
		if bytes.Equal(uk, cur) || seq > v.snap {
			v.src.Next()
			continue
		}
		v.key = uk
		v.val = v.src.Value()
		v.seq = seq
		v.ok = true
		return
	}
	v.ok = false
}

func (v *visibleIter) Key() []byte   { return v.key }
func (v *visibleIter) Value() []byte { return v.val }
func (v *visibleIter) Seq() uint64   { return v.seq }
