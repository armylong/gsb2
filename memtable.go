package lsm

import (
	"sort"
	"sync"
)

// rawRec is one internal-key/value pair owned by an iterator snapshot.
type rawRec struct {
	ik    []byte
	value []byte
}

// rawSource is the common sorted stream implemented by memtable and SST
// iterators. Streams are ordered by compareInternal.
type rawSource interface {
	seekFirst()
	seekIK(target []byte)
	next()
	valid() bool
	key() []byte
	value() []byte
	err() error
}

type memEntry struct {
	seq   uint64
	kind  uint8
	value []byte
}

// memTable is a map of user key -> version list. Commit serialization makes
// versions per key arrive in nondecreasing seq order. Reads iterate a
// materialized sorted snapshot, so no lock is held during scans.
type memTable struct {
	mu   sync.RWMutex
	data map[string][]memEntry
	size int64
}

func newMemTable() *memTable {
	return &memTable{data: make(map[string][]memEntry)}
}

func (m *memTable) add(key []byte, seq uint64, kind uint8, value []byte) {
	m.mu.Lock()
	defer m.mu.Unlock()
	k := string(key)
	m.data[k] = append(m.data[k], memEntry{seq: seq, kind: kind, value: value})
	m.size += int64(len(key) + len(value) + 24)
}

func (m *memTable) approximateSize() int64 {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.size
}

func (m *memTable) empty() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return len(m.data) == 0
}

// newIter materializes the whole table in engine order (user key asc,
// versions newest first).
func (m *memTable) newIter() *memIter {
	m.mu.RLock()
	keys := make([]string, 0, len(m.data))
	for k := range m.data {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	recs := make([]rawRec, 0, m.size/64+1)
	for _, uk := range keys {
		es := m.data[uk]
		for i := len(es) - 1; i >= 0; i-- {
			e := es[i]
			recs = append(recs, rawRec{
				ik:    makeInternalKey([]byte(uk), e.seq, e.kind),
				value: e.value,
			})
		}
	}
	m.mu.RUnlock()
	return &memIter{recs: recs, i: -1}
}

type memIter struct {
	recs []rawRec
	i    int
}

func (it *memIter) seekFirst() { it.i = 0 }

func (it *memIter) seekIK(target []byte) {
	it.i = sort.Search(len(it.recs), func(i int) bool {
		return compareInternal(it.recs[i].ik, target) >= 0
	})
}

func (it *memIter) next()       { it.i++ }
func (it *memIter) valid() bool { return it.i >= 0 && it.i < len(it.recs) }
func (it *memIter) key() []byte { return it.recs[it.i].ik }
func (it *memIter) value() []byte {
	if kindOf(it.recs[it.i].ik) == kindDelete {
		return nil
	}
	return it.recs[it.i].value
}
func (it *memIter) err() error { return nil }
