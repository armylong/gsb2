package lsm

import "container/heap"

// mergeIter is a k-way merge of sorted rawSource streams. Identical internal
// keys (same user key + seq trailer, which can appear after WAL replay
// duplicates) are emitted exactly once.
type mergeNode struct {
	src rawSource
	key []byte
	idx int
}

type mergeHeap []*mergeNode

func (h mergeHeap) Len() int { return len(h) }
func (h mergeHeap) Less(i, j int) bool {
	return compareInternal(h[i].key, h[j].key) < 0
}
func (h mergeHeap) Swap(i, j int) {
	h[i], h[j] = h[j], h[i]
	h[i].idx, h[j].idx = i, j
}
func (h *mergeHeap) Push(x any) {
	n := x.(*mergeNode)
	n.idx = len(*h)
	*h = append(*h, n)
}
func (h *mergeHeap) Pop() any {
	old := *h
	n := len(old)
	x := old[n-1]
	old[n-1] = nil
	x.idx = -1
	*h = old[:n-1]
	return x
}

type mergeIter struct {
	srcs   []rawSource
	h      mergeHeap
	lastIK []byte
	curIK  []byte
	curVal []byte
	ok     bool
	errV   error
}

func newMergeIter(srcs []rawSource) *mergeIter {
	m := &mergeIter{srcs: srcs}
	for _, s := range srcs {
		s.seekFirst()
		if s.err() != nil {
			m.errV = s.err()
			return m
		}
		if s.valid() {
			m.h = append(m.h, &mergeNode{src: s, key: s.key()})
		}
	}
	heap.Init(&m.h)
	m.advance()
	return m
}

func (m *mergeIter) rebuild(target []byte, useSeek bool) {
	m.h = m.h[:0]
	m.lastIK = nil
	m.errV = nil
	for _, s := range m.srcs {
		if useSeek {
			s.seekIK(target)
		} else {
			s.seekFirst()
		}
		if s.err() != nil {
			m.errV = s.err()
			m.ok = false
			return
		}
		if s.valid() {
			m.h = append(m.h, &mergeNode{src: s, key: s.key()})
		}
	}
	heap.Init(&m.h)
	m.advance()
}

func (m *mergeIter) seekFirst()           { m.rebuild(nil, false) }
func (m *mergeIter) seekIK(target []byte) { m.rebuild(target, true) }

// advance pops the smallest key, suppresses duplicate internal keys and
// positions cur* at the next emitted record.
func (m *mergeIter) advance() {
	m.ok = false
	m.curIK, m.curVal = nil, nil
	for m.h.Len() > 0 {
		n := heap.Pop(&m.h).(*mergeNode)
		if m.lastIK != nil && compareInternal(n.key, m.lastIK) == 0 {
			n.src.next()
			if n.src.err() != nil {
				m.errV = n.src.err()
				return
			}
			if n.src.valid() {
				n.key = n.src.key()
				heap.Push(&m.h, n)
			}
			continue
		}
		m.lastIK = append(m.lastIK[:0], n.key...)
		m.curIK = n.key
		m.curVal = n.src.value()
		m.ok = true
		n.src.next()
		if n.src.err() != nil {
			m.errV = n.src.err()
			return
		}
		if n.src.valid() {
			n.key = n.src.key()
			heap.Push(&m.h, n)
		}
		return
	}
}

func (m *mergeIter) next()         { m.advance() }
func (m *mergeIter) valid() bool   { return m.ok && m.errV == nil }
func (m *mergeIter) key() []byte   { return m.curIK }
func (m *mergeIter) value() []byte { return m.curVal }
func (m *mergeIter) err() error    { return m.errV }
